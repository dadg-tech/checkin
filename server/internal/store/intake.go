package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

func (s *TelegramRepo) SaveTelegramIntake(ctx context.Context, chatID int64, messageID int, data domain.IntakeData, attachment *domain.Attachment) (domain.IntakeCommitResult, error) {
	var result domain.IntakeCommitResult
	data.Date = strings.TrimSpace(data.Date)
	if data.Source == "" {
		data.Source = domain.Manual
	}
	if data.Category == "" {
		switch {
		case data.IsWorkOrder || len(data.Works) > 0 || len(data.Parts) > 0:
			data.Category = domain.Service
		case data.LitersML != nil:
			data.Category = domain.Fuel
		default:
			data.Category = domain.Other
		}
	}
	expenses, err := data.Expenses()
	if err != nil {
		return result, err
	}
	for _, expense := range expenses {
		if err := domain.ValidateExpense(expense); err != nil {
			return result, err
		}
	}
	if len(expenses) == 0 && data.OdometerKm == nil && len(data.Works) == 0 && len(data.Parts) == 0 {
		return result, &domain.ValidationError{Field: "intake", Message: "Не удалось найти сумму, работы или пробег."}
	}
	if data.OdometerKm != nil {
		if err := domain.ValidateReading(*data.OdometerKm, data.Date); err != nil {
			return result, err
		}
	}

	err = s.telegramCarWrite(ctx, chatID, messageID, func(tx *sql.Tx) error {
		items, err := maintenanceItemsTx(ctx, tx, s.scope.CarID)
		if err != nil {
			return err
		}
		matched := domain.MatchMaintenanceItems(items, data)

		additionalIDs := []int64{}
		ctx := withImportWebhooks(ctx)
		batch := expenseBatch{tx: tx, car: s.carCore}
		for i, draft := range expenses {
			expense, err := batch.insert(ctx, draft, "")
			if err != nil {
				return err
			}
			if i == 0 {
				result.Expense = &expense
			} else {
				additionalIDs = append(additionalIDs, expense.ID)
			}
			if expense.OdometerKm != nil {
				reading, err := expenseIntakeReading(ctx, tx, s.scope.CarID, expense.ID)
				if err != nil {
					return err
				}
				result.Reading = &reading
			}
		}

		if err := batch.reconcile(ctx); err != nil {
			return err
		}

		usedMaintenance := make(map[int64]domain.ServiceLog)
		seenWorks := make(map[string]bool)
		for _, work := range data.Works {
			work.Title = strings.TrimSpace(work.Title)
			if work.Title == "" || seenWorks[work.Title] {
				continue
			}
			seenWorks[work.Title] = true
			if err := domain.ValidateLength("title", work.Title, 120); err != nil {
				return err
			}
			var item *domain.MaintenanceItem
			for _, candidate := range domain.MatchMaintenanceItems(matched, domain.IntakeData{Works: []domain.IntakeWorkItem{work}}) {
				if _, used := usedMaintenance[candidate.ID]; !used {
					candidate := candidate
					item = &candidate
					break
				}
			}
			log, err := insertIntakeLog(ctx, tx, s.isPG(), s.scope.CarID, data, work.Title, work.Amount, item)
			if err != nil {
				return err
			}
			result.ServiceLogs = append(result.ServiceLogs, log)
			if len(expenses) == 0 {
				if err := recordUsefulAction(ctx, tx, s.scope.CarID, "service", log.ID, log.CreatedAt); err != nil {
					return err
				}
			}
			if item != nil {
				usedMaintenance[item.ID] = log
			}
		}
		for _, item := range matched {
			if _, used := usedMaintenance[item.ID]; used {
				continue
			}
			log, err := insertIntakeLog(ctx, tx, s.isPG(), s.scope.CarID, data, item.Title, nil, &item)
			if err != nil {
				return err
			}
			result.ServiceLogs = append(result.ServiceLogs, log)
			if len(expenses) == 0 {
				if err := recordUsefulAction(ctx, tx, s.scope.CarID, "service", log.ID, log.CreatedAt); err != nil {
					return err
				}
			}
			usedMaintenance[item.ID] = log
		}

		if result.Expense == nil && data.OdometerKm != nil {
			reading, _, err := createReading(ctx, tx, s.scope.CarID, *data.OdometerKm, data.Date)
			if err != nil {
				return err
			}
			result.Reading = &reading
		}

		var attachmentID *int64
		if attachment != nil {
			file := *attachment
			switch {
			case result.Expense != nil:
				file.ExpenseID = &result.Expense.ID
			case len(result.ServiceLogs) > 0:
				file.ServiceLogID = &result.ServiceLogs[0].ID
			default:
				return &domain.ValidationError{Field: "attachment", Message: "Для вложения нужны расход или работа."}
			}
			saved, err := s.createAttachment(ctx, tx, file)
			if err != nil {
				return err
			}
			attachmentID = &saved.ID
			if result.Expense != nil {
				result.Expense.AttachmentCount++
			} else {
				result.ServiceLogs[0].AttachmentCount++
			}
		}

		car, err := queryCar(ctx, tx, s.scope.CarID)
		if err != nil {
			return err
		}
		snapshots := make([]domain.MaintenanceSnapshot, 0, len(usedMaintenance))
		for _, item := range matched {
			log, used := usedMaintenance[item.ID]
			if !used {
				continue
			}
			snapshots = append(snapshots, maintenanceSnapshot(item))
			input := domain.CompleteMaintenanceInput{WorkInput: domain.WorkInput{DoneDate: data.Date, OdometerKm: data.OdometerKm}}
			if err := maintenance.Reschedule(&item, input, car.OdometerKm); err != nil {
				return err
			}
			if err := s.writeMaintenance(ctx, tx, &item); err != nil {
				return err
			}
			if err := recordCarRetentionWrite(ctx, tx, s.scope.CarID, RetentionMaintenanceComplete, log.ID, retentionRecordTarget(item.ID), log.CreatedAt); err != nil {
				return err
			}
			result.UpdatedMaintenance = append(result.UpdatedMaintenance, domain.MaintenanceUpdate{Item: item})
		}

		result.Car = car
		for i := range result.UpdatedMaintenance {
			result.UpdatedMaintenance[i].Item = domain.EvaluateMaintenance(result.UpdatedMaintenance[i].Item, car.OdometerKm, data.Date)
		}

		logIDs := make([]int64, len(result.ServiceLogs))
		for i, log := range result.ServiceLogs {
			logIDs[i] = log.ID
			// Paid intakes count the expense as the legacy useful action.
			if len(expenses) > 0 {
				if err := recordCarRetentionWrite(ctx, tx, s.scope.CarID, "service_saved", log.ID, retentionRecordTarget(log.ID), log.CreatedAt); err != nil {
					return err
				}
			}
		}
		rawLogIDs, err := json.Marshal(logIDs)
		if err != nil {
			return err
		}
		rawAdditionalIDs, err := json.Marshal(additionalIDs)
		if err != nil {
			return err
		}
		rawSnapshots, err := json.Marshal(snapshots)
		if err != nil {
			return err
		}
		var expenseID, readingID *int64
		if result.Expense != nil {
			expenseID = &result.Expense.ID
		}
		if result.Reading != nil {
			readingID = &result.Reading.ID
		}
		var batchID int64
		if err := tx.QueryRowContext(ctx, `
			INSERT INTO telegram_intake_batches (
				car_id, chat_id, expense_id, attachment_id, reading_id, service_log_ids, maintenance_snapshots, created_at, additional_expense_ids
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
			s.scope.CarID, chatID, expenseID, attachmentID, readingID, rawLogIDs, rawSnapshots, domain.Timestamp(), rawAdditionalIDs,
		).Scan(&batchID); err != nil {
			return err
		}
		result.BatchID = batchID
		return rememberTelegramIntake(ctx, tx, s.scope, chatID, expenseID, attachmentID, &batchID)
	})
	return result, err
}

func maintenanceItemsTx(ctx context.Context, tx *sql.Tx, carID domain.CarID) ([]domain.MaintenanceItem, error) {
	rows, err := tx.QueryContext(ctx, "SELECT "+maintenanceColumns+" FROM maintenance_items WHERE car_id = ? ORDER BY id", carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.MaintenanceItem, 0)
	for rows.Next() {
		item, err := scanMaintenance(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func insertIntakeLog(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, data domain.IntakeData, title string, amount *domain.Kopecks, item *domain.MaintenanceItem) (domain.ServiceLog, error) {
	log := domain.ServiceLog{
		Kind: domain.LogService, Title: title, DoneDate: data.Date,
		OdometerKm: data.OdometerKm, Amount: amount, Comment: strings.TrimSpace(data.Comment),
	}
	if item != nil {
		log.MaintenanceItemID = &item.ID
		if item.Kind == domain.MaintenanceDocument {
			log.Kind = domain.LogDocument
		}
	}
	if err := domain.ValidateCreateServiceLog(domain.CreateServiceLogInput{
		WorkInput: domain.WorkInput{DoneDate: log.DoneDate, OdometerKm: log.OdometerKm, Amount: log.Amount, Comment: log.Comment},
		Kind:      log.Kind, Title: log.Title, MaintenanceItemID: log.MaintenanceItemID,
	}); err != nil {
		return log, err
	}
	log.CreatedAt = domain.Timestamp()
	log.UpdatedAt = log.CreatedAt
	err := tx.QueryRowContext(ctx, `
		INSERT INTO service_logs (car_id, kind, title, done_date, odometer_km, amount_kopecks, comment,
			maintenance_item_id, created_by_user_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		carID, log.Kind, log.Title, log.DoneDate, log.OdometerKm, log.Amount, log.Comment,
		log.MaintenanceItemID, actorArg(ctx), log.CreatedAt, log.UpdatedAt,
	).Scan(&log.ID)
	if err != nil {
		return log, err
	}
	if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventServiceCompleted, log.ID); err != nil {
		return log, err
	}
	return log, inheritServiceZones(ctx, tx, pg, carID, log)
}

func expenseIntakeReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, expenseID int64) (domain.Reading, error) {
	var reading domain.Reading
	err := tx.QueryRowContext(ctx, `
		SELECT id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at
		FROM odometer_readings WHERE car_id = ? AND expense_id = ?`, carID, expenseID).Scan(
		&reading.ID, &reading.OdometerKm, &reading.RecordedDate, &reading.Source,
		&reading.ExpenseID, &reading.ServiceLogID, &reading.CreatedAt,
	)
	return reading, err
}

func maintenanceSnapshot(item domain.MaintenanceItem) domain.MaintenanceSnapshot {
	return domain.MaintenanceSnapshot{
		ItemID: item.ID, LastDoneDate: item.LastDoneDate, LastDoneOdometerKm: item.LastDoneOdometerKm,
		DueDate: item.DueDate, DueOdometerKm: item.DueOdometerKm,
	}
}

func rememberTelegramIntake(ctx context.Context, tx *sql.Tx, scope domain.CarScope, chatID int64, expenseID, attachmentID, batchID *int64) error {
	st, err := telegramState(ctx, tx, chatID)
	if err != nil {
		return err
	}
	if st.UserID != 0 && st.UserID != scope.UserID {
		return nil
	}
	if st.ActiveCarID != 0 && st.ActiveCarID != scope.CarID {
		return nil
	}
	return saveTelegramState(ctx, tx, domain.TelegramChatState{
		ChatID: chatID, UserID: scope.UserID, ActiveCarID: scope.CarID,
		LastExpenseID: expenseID, LastAttachmentID: attachmentID, LastIntakeBatchID: batchID,
	})
}

func (s *TelegramRepo) UndoTelegramIntake(ctx context.Context, chatID, batchID int64) (domain.UndoIntakeResult, error) {
	var result domain.UndoIntakeResult
	err := s.telegramCarWrite(ctx, chatID, 0, func(tx *sql.Tx) error {
		undone, err := s.undoTelegramIntakeTx(ctx, tx, chatID, batchID)
		result = undone
		return err
	})
	return result, err
}

func (s *TelegramRepo) undoTelegramIntakeTx(ctx context.Context, tx *sql.Tx, chatID, batchID int64) (domain.UndoIntakeResult, error) {
	carID := s.scope.CarID
	var result domain.UndoIntakeResult
	var expenseID, readingID *int64
	var rawLogIDs, rawSnapshots, rawAdditionalIDs []byte
	var confirmed, linked bool
	err := tx.QueryRowContext(ctx, `
		SELECT expense_id, reading_id, service_log_ids, maintenance_snapshots, additional_expense_ids, confirmed_visit,
			EXISTS (SELECT 1 FROM retrofit_project_expenses p WHERE p.car_id = b.car_id AND p.expense_id IN (
				SELECT b.expense_id UNION ALL `+sqlJSONInInts(s.isPG(), "b.additional_expense_ids")+`
			))
		FROM telegram_intake_batches b WHERE car_id = ? AND chat_id = ? AND id = ?`,
		carID, chatID, batchID).Scan(&expenseID, &readingID, &rawLogIDs, &rawSnapshots, &rawAdditionalIDs, &confirmed, &linked)
	if errors.Is(err, sql.ErrNoRows) {
		return result, ErrNotFound
	}
	if err != nil {
		return result, err
	}
	if confirmed {
		return result, ErrWorkOrderConflict
	}
	if linked {
		return result, ErrTelegramProjectLinked
	}
	var logIDs, expenseIDs []int64
	var snapshots []domain.MaintenanceSnapshot
	if err := json.Unmarshal(rawAdditionalIDs, &expenseIDs); err != nil {
		return result, err
	}
	if err := json.Unmarshal(rawLogIDs, &logIDs); err != nil {
		return result, err
	}
	if err := json.Unmarshal(rawSnapshots, &snapshots); err != nil {
		return result, err
	}
	// Check the whole batch before cascades can remove evidence of a link.
	var lastLogID int64
	for _, id := range logIDs {
		lastLogID = max(lastLogID, id)
		if err := s.checkIntakeRow(ctx, tx, "SELECT car_id FROM service_logs WHERE id = ?", id, s.requireServiceLogDeletion); err != nil {
			return result, err
		}
	}
	if expenseID != nil {
		expenseIDs = append(expenseIDs, *expenseID)
	}
	for _, id := range expenseIDs {
		if err := s.checkIntakeRow(ctx, tx, "SELECT car_id FROM expenses WHERE id = ?", id, s.requireExpenseDeletion); err != nil {
			return result, err
		}
	}
	laterItems, err := laterIntakeSnapshotItems(ctx, tx, carID, chatID, batchID)
	if err != nil {
		return result, err
	}
	for _, snapshot := range snapshots {
		if laterItems[snapshot.ItemID] {
			continue
		}
		if err := s.checkIntakeRow(ctx, tx, "SELECT car_id FROM maintenance_items WHERE id = ?", snapshot.ItemID, s.requireMaintenanceWrite); err != nil {
			return result, err
		}
	}
	if readingID != nil {
		if err := s.requireAuthor(ctx, tx, "odometer_readings", *readingID); err != nil {
			return result, err
		}
	}
	for _, id := range logIDs {
		paths, err := attachmentPathsTx(ctx, tx, carID, "service_log_id", id)
		if err != nil {
			return result, err
		}
		deleted, err := tx.ExecContext(ctx, "DELETE FROM service_logs WHERE car_id = ? AND id = ?", carID, id)
		if err != nil {
			return result, err
		}
		count, err := deleted.RowsAffected()
		if err != nil {
			return result, err
		}
		result.DeletedFiles = append(result.DeletedFiles, paths...)
		result.ServiceLogsDeleted += int(count)
	}
	ctx = withImportWebhooks(ctx)
	for _, id := range expenseIDs {
		paths, err := attachmentPathsTx(ctx, tx, carID, "expense_id", id)
		if err != nil {
			return result, err
		}
		if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventExpenseDeleted, id); err != nil {
			return result, err
		}
		if _, err := tx.ExecContext(ctx, "DELETE FROM expenses WHERE car_id = ? AND id = ?", carID, id); err != nil {
			return result, err
		}
		result.DeletedFiles = append(result.DeletedFiles, paths...)
		result.ExpenseDeleted = true
	}
	if readingID != nil {
		if _, err := tx.ExecContext(ctx, "DELETE FROM odometer_readings WHERE car_id = ? AND id = ?", carID, *readingID); err != nil {
			return result, err
		}
	}
	for _, snapshot := range snapshots {
		if laterItems[snapshot.ItemID] {
			continue
		}
		// A later Mini App visit can reschedule the same item without a Telegram
		// snapshot. Log IDs reflect write order even for backdated visits.
		restored, err := tx.ExecContext(ctx, `
			UPDATE maintenance_items SET last_done_date = ?, last_done_odometer_km = ?,
				due_date = ?, due_odometer_km = ?, updated_at = ? WHERE car_id = ? AND id = ?
			AND NOT EXISTS (
				SELECT 1 FROM service_logs sl
				JOIN service_payment_links p ON p.car_id = sl.car_id AND p.service_log_id = sl.id
				WHERE sl.car_id = maintenance_items.car_id AND sl.maintenance_item_id = maintenance_items.id
					AND sl.id > ?
			)`,
			snapshot.LastDoneDate, snapshot.LastDoneOdometerKm, snapshot.DueDate,
			snapshot.DueOdometerKm, domain.Timestamp(), carID, snapshot.ItemID, lastLogID)
		if err != nil {
			return result, err
		}
		count, err := restored.RowsAffected()
		if err != nil {
			return result, err
		}
		if count == 0 {
			continue
		}
		item, err := maintenanceByID(ctx, tx, carID, snapshot.ItemID)
		if err != nil {
			return result, err
		}
		result.RestoredMaintenance = append(result.RestoredMaintenance, item)
	}
	if err := reconcileOdometer(ctx, tx, carID); err != nil {
		return result, err
	}
	_, err = tx.ExecContext(ctx, "DELETE FROM telegram_intake_batches WHERE car_id = ? AND chat_id = ? AND id = ?", carID, chatID, batchID)
	return result, err
}

func laterIntakeSnapshotItems(ctx context.Context, tx *sql.Tx, carID domain.CarID, chatID, batchID int64) (map[int64]bool, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT maintenance_snapshots FROM telegram_intake_batches
		WHERE car_id = ? AND chat_id = ? AND id > ?`, carID, chatID, batchID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	later := map[int64]bool{}
	for rows.Next() {
		var raw []byte
		if err := rows.Scan(&raw); err != nil {
			return nil, err
		}
		var snapshots []domain.MaintenanceSnapshot
		if err := json.Unmarshal(raw, &snapshots); err != nil {
			return nil, err
		}
		for _, snapshot := range snapshots {
			later[snapshot.ItemID] = true
		}
	}
	return later, rows.Err()
}

// IDs stored in batch JSON can outlive rows deleted individually in the app.
// telegramCarWrite has already verified access to the active car.
func (s *TelegramRepo) checkIntakeRow(ctx context.Context, tx *sql.Tx, query string, id int64, authorize func(context.Context, *sql.Tx, int64) error) error {
	var carID domain.CarID
	err := tx.QueryRowContext(ctx, query, id).Scan(&carID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if carID != s.scope.CarID {
		return ErrNotFound
	}
	if s.scope.Role == string(domain.RoleEditor) {
		return authorize(ctx, tx, id)
	}
	return nil
}
