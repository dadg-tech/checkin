package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

const maintenanceLastAmount = `(SELECT sl.amount_kopecks FROM service_logs sl WHERE sl.car_id = maintenance_items.car_id AND sl.maintenance_item_id = maintenance_items.id ORDER BY sl.done_date DESC, sl.id DESC LIMIT 1)`

const maintenanceColumns = `id, kind, title, notes, interval_months, interval_km, last_done_date,
	last_done_odometer_km, due_date, due_odometer_km, remind_days_before, remind_km_before,
	created_at, updated_at, expected_amount_kopecks, ` + maintenanceLastAmount + authorColumn + `, assigned_user_id,
    (SELECT display_name FROM users WHERE id = maintenance_items.assigned_user_id)`

func scanMaintenance(row scanner) (domain.MaintenanceItem, error) {
	var item domain.MaintenanceItem
	var author sql.NullString
	err := row.Scan(&item.ID, &item.Kind, &item.Title, &item.Notes, &item.IntervalMonths, &item.IntervalKm,
		&item.LastDoneDate, &item.LastDoneOdometerKm, &item.DueDate, &item.DueOdometerKm,
		&item.RemindDaysBefore, &item.RemindKmBefore, &item.CreatedAt, &item.UpdatedAt,
		&item.ExpectedAmountKopecks, &item.LastAmountKopecks, &author, &item.AssignedUserID, &item.AssignedUserName)
	item.CreatedBy = decodeAuthor(author)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return item, err
}

func maintenanceByID(ctx context.Context, db rowQuerier, carID domain.CarID, id int64) (domain.MaintenanceItem, error) {
	return scanMaintenance(db.QueryRowContext(ctx, "SELECT "+maintenanceColumns+" FROM maintenance_items WHERE car_id = ? AND id = ?", carID, id))
}

func (s *MaintenanceRepo) Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error) {
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Car{}, nil, err
	}
	defer tx.Rollback()
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	forecast, err := maintenanceMileageForecast(ctx, tx, s.scope.CarID, car, today)
	if err != nil {
		return domain.Car{}, nil, err
	}
	rows, err := tx.QueryContext(ctx, "SELECT "+maintenanceColumns+" FROM maintenance_items WHERE car_id = ?", s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	defer rows.Close()
	items := make([]domain.MaintenanceItem, 0)
	for rows.Next() {
		item, err := scanMaintenance(rows)
		if err != nil {
			return domain.Car{}, nil, err
		}
		item = domain.EvaluateMaintenance(item, car.OdometerKm, today)
		item.EstimatedDueDate = forecast.Estimate(item)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return domain.Car{}, nil, err
	}
	domain.SortMaintenance(items)
	return car, items, tx.Commit()
}

func (s *MaintenanceRepo) MaintenanceAssignees(ctx context.Context) ([]domain.RecordAuthor, error) {
	return queryItems(ctx, s.summaryDB(), func(row scanner) (domain.RecordAuthor, error) {
		var person domain.RecordAuthor
		err := row.Scan(&person.ID, &person.DisplayName)
		return person, err
	}, `SELECT u.id, u.display_name FROM (
            SELECT user_id AS id, 0 AS sort_order FROM cars WHERE id = ?1 AND user_id = ?2
            UNION ALL
            SELECT member_user_id AS id, 1 AS sort_order FROM car_members
            WHERE car_id = ?1 AND owner_user_id = ?2 AND revoked_at IS NULL
        ) AS assignees JOIN users u ON u.id = assignees.id
        ORDER BY assignees.sort_order, u.display_name, u.id`, s.scope.CarID, s.scope.UserID)
}

func loadMaintenanceAssignee(ctx context.Context, tx *sql.Tx, carID domain.CarID, item *domain.MaintenanceItem) error {
	item.AssignedUserName = nil
	if item.AssignedUserID == nil {
		return nil
	}
	err := tx.QueryRowContext(ctx, `SELECT u.display_name FROM users u JOIN cars c ON c.id = ?
        WHERE u.id = ? AND (u.id = c.user_id OR EXISTS (
            SELECT 1 FROM car_members m WHERE m.owner_user_id = c.user_id AND m.car_id = c.id
            AND m.member_user_id = u.id AND m.revoked_at IS NULL))`, carID, *item.AssignedUserID).Scan(&item.AssignedUserName)
	if errors.Is(err, sql.ErrNoRows) {
		return &domain.ValidationError{Field: "assignedUserId", Message: "Выберите владельца или участника с доступом к автомобилю."}
	}
	return err
}

func (s *MaintenanceRepo) MaintenanceServiceHistory(ctx context.Context, today string) ([]domain.ServiceCompletion, error) {
	rows, err := s.summaryDB().QueryContext(ctx, `
		WITH completion_days AS (
			SELECT sl.maintenance_item_id, sl.done_date, MAX(sl.odometer_km) AS odometer_km,
			       ROW_NUMBER() OVER (PARTITION BY sl.maintenance_item_id ORDER BY sl.done_date DESC) AS day_rank
			FROM maintenance_items mi
			JOIN service_logs sl ON sl.car_id = mi.car_id AND sl.maintenance_item_id = mi.id
			WHERE mi.car_id = ? AND mi.kind = 'service' AND sl.kind = 'service' AND sl.done_date <= ?
			GROUP BY sl.maintenance_item_id, sl.done_date
		)
		SELECT maintenance_item_id, done_date, odometer_km FROM completion_days
		WHERE day_rank <= 7
		ORDER BY maintenance_item_id, day_rank`, s.scope.CarID, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	history := make([]domain.ServiceCompletion, 0)
	for rows.Next() {
		var completion domain.ServiceCompletion
		if err := rows.Scan(&completion.MaintenanceItemID, &completion.DoneDate, &completion.OdometerKm); err != nil {
			return nil, err
		}
		history = append(history, completion)
	}
	return history, rows.Err()
}

func maintenanceMileageForecast(ctx context.Context, tx *sql.Tx, carID domain.CarID, car domain.Car, today string) (domain.MileageForecast, error) {
	if car.OdometerUpdatedAt == nil || *car.OdometerUpdatedAt > today {
		return domain.MileageForecast{}, nil
	}
	latestDate := *car.OdometerUpdatedAt
	cutoff := domain.AddCalendarDays(today, -90)
	if latestDate <= cutoff {
		return domain.MileageForecast{}, nil
	}

	var earliestDate string
	var earliestKm int64
	err := tx.QueryRowContext(ctx, `
		SELECT recorded_date, odometer_km FROM odometer_readings
		WHERE car_id = ? AND recorded_date = (
			SELECT MIN(recorded_date) FROM odometer_readings
			WHERE car_id = ? AND recorded_date >= ? AND recorded_date < ?
		)
		ORDER BY odometer_km DESC LIMIT 1`, carID, carID, cutoff, latestDate).Scan(&earliestDate, &earliestKm)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.MileageForecast{}, nil
	}
	if err != nil {
		return domain.MileageForecast{}, err
	}
	return domain.NewMileageForecast(today, earliestDate, latestDate, car.OdometerKm-earliestKm), nil
}

func (s *MaintenanceRepo) CreateMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones ...domain.ServiceZone) (domain.MaintenanceItem, error) {
	if err := maintenance.ValidateNewMaintenance(item, zones); err != nil {
		return item, err
	}
	return s.createMaintenance(ctx, item, today, zones)
}

func (s *MaintenanceRepo) CreateUnscheduledMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones ...domain.ServiceZone) (domain.MaintenanceItem, error) {
	if err := domain.ValidateUnscheduledMaintenance(item); err != nil {
		return item, err
	}
	return s.createMaintenance(ctx, item, today, zones)
}

func (s *MaintenanceRepo) createMaintenance(ctx context.Context, item domain.MaintenanceItem, today string, zones []domain.ServiceZone) (domain.MaintenanceItem, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return item, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return item, err
	}
	item, err = s.createMaintenanceTx(ctx, tx, item, today, zones)
	if err != nil {
		return item, err
	}
	return item, tx.Commit()
}

func (s *carCore) createMaintenanceTx(ctx context.Context, tx *sql.Tx, item domain.MaintenanceItem, today string, zones []domain.ServiceZone) (domain.MaintenanceItem, error) {
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return item, err
	}
	return maintenance.CreateMaintenance(ctx, item, car.OdometerKm, today, func(ctx context.Context, item *domain.MaintenanceItem) error {
		if err := insertMaintenance(ctx, tx, s.scope.CarID, item); err != nil {
			return err
		}
		if len(zones) > 0 {
			return setServiceZones(ctx, tx, s.isPG(), s.scope.CarID, "maintenance", item.ID, zones)
		}
		return nil
	})
}

func insertMaintenance(ctx context.Context, tx *sql.Tx, carID domain.CarID, item *domain.MaintenanceItem) error {
	if err := loadMaintenanceAssignee(ctx, tx, carID, item); err != nil {
		return err
	}
	item.CreatedAt = domain.Timestamp()
	item.UpdatedAt = item.CreatedAt
	err := tx.QueryRowContext(ctx, `
		INSERT INTO maintenance_items (
		    car_id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
		    due_date, due_odometer_km, remind_days_before, remind_km_before, created_by_user_id, created_at, updated_at,
		    expected_amount_kopecks, assigned_user_id
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		carID, item.Kind, item.Title, item.Notes, item.IntervalMonths, item.IntervalKm,
		item.LastDoneDate, item.LastDoneOdometerKm, item.DueDate, item.DueOdometerKm,
		item.RemindDaysBefore, item.RemindKmBefore, actorArg(ctx), item.CreatedAt, item.UpdatedAt,
		item.ExpectedAmountKopecks, item.AssignedUserID).Scan(&item.ID)
	if err == nil {
		item.CreatedBy = loadActor(ctx, tx)
	}
	return err
}

func (s *carCore) requireMaintenanceWrite(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requireAuthor(ctx, tx, "maintenance_items", id); err != nil {
		return err
	}
	return s.checkSnoozeAuthor(ctx, tx, id)
}

// Editors may complete a task assigned to them even when someone else created it.
func (s *MaintenanceRepo) maintenanceAssignedToEditor(ctx context.Context, tx *sql.Tx, id int64) (bool, error) {
	if s.scope.Role != string(domain.RoleEditor) || s.scope.ActorID == 0 {
		return false, nil
	}
	var assigned bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM maintenance_items WHERE car_id = ? AND id = ? AND assigned_user_id = ?)`,
		s.scope.CarID, id, s.scope.ActorID).Scan(&assigned)
	return assigned, err
}

func (s *MaintenanceRepo) requireMaintenanceCompletion(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	assigned, err := s.maintenanceAssignedToEditor(ctx, tx, id)
	if err != nil || assigned {
		return err
	}
	return s.requireMaintenanceWrite(ctx, tx, id)
}

func (s *carCore) writeMaintenance(ctx context.Context, tx *sql.Tx, item *domain.MaintenanceItem) error {
	if err := s.requireMaintenanceWrite(ctx, tx, item.ID); err != nil {
		return err
	}
	return saveMaintenance(ctx, tx, s.scope.CarID, item)
}

// saveMaintenance expects the caller to have checked write access.
func saveMaintenance(ctx context.Context, tx *sql.Tx, carID domain.CarID, item *domain.MaintenanceItem) error {
	if err := loadMaintenanceAssignee(ctx, tx, carID, item); err != nil {
		return err
	}
	item.UpdatedAt = domain.Timestamp()
	_, err := tx.ExecContext(ctx, `
		UPDATE maintenance_items SET kind = ?, title = ?, notes = ?, interval_months = ?, interval_km = ?,
		    last_done_date = ?, last_done_odometer_km = ?, due_date = ?, due_odometer_km = ?,
		    remind_days_before = ?, remind_km_before = ?, updated_at = ?, expected_amount_kopecks = ?, assigned_user_id = ?
		WHERE car_id = ? AND id = ?`,
		item.Kind, item.Title, item.Notes, item.IntervalMonths, item.IntervalKm,
		item.LastDoneDate, item.LastDoneOdometerKm, item.DueDate, item.DueOdometerKm,
		item.RemindDaysBefore, item.RemindKmBefore, item.UpdatedAt, item.ExpectedAmountKopecks, item.AssignedUserID, carID, item.ID)
	return err
}

func (s *MaintenanceRepo) UpdateMaintenance(ctx context.Context, id int64, today string, apply func(*domain.MaintenanceItem)) (domain.MaintenanceItem, error) {
	return s.changeMaintenance(ctx, id, today, func(item *domain.MaintenanceItem, _ int64) {
		apply(item)
	})
}

func (s *MaintenanceRepo) AssignMaintenance(ctx context.Context, id int64, assignedUserID *domain.UserID, today string) (domain.MaintenanceItem, error) {
	if s.scope.IsFuelOnly() {
		return domain.MaintenanceItem{}, ErrCarForbidden
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.MaintenanceItem{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.MaintenanceItem{}, err
	}
	item, err := maintenanceByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return item, err
	}
	item.AssignedUserID = assignedUserID
	if err := loadMaintenanceAssignee(ctx, tx, s.scope.CarID, &item); err != nil {
		return item, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE maintenance_items SET assigned_user_id = ? WHERE car_id = ? AND id = ?`,
		assignedUserID, s.scope.CarID, id); err != nil {
		return item, err
	}
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return item, err
	}
	forecast, err := maintenanceMileageForecast(ctx, tx, s.scope.CarID, car, today)
	if err != nil {
		return item, err
	}
	item = domain.EvaluateMaintenance(item, car.OdometerKm, today)
	item.EstimatedDueDate = forecast.Estimate(item)
	return item, tx.Commit()
}

func (s *MaintenanceRepo) PostponeMaintenance(ctx context.Context, id int64, input domain.PostponeMaintenanceInput, today string) (domain.MaintenanceItem, error) {
	if err := domain.ValidatePostponeMaintenance(input); err != nil {
		return domain.MaintenanceItem{}, err
	}
	return s.changeMaintenance(ctx, id, today, maintenance.PostponeSchedule(input, today))
}

func (s *MaintenanceRepo) changeMaintenance(ctx context.Context, id int64, today string, apply func(*domain.MaintenanceItem, int64)) (domain.MaintenanceItem, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.MaintenanceItem{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.MaintenanceItem{}, err
	}
	item, err := s.changeMaintenanceTx(ctx, tx, id, today, apply)
	if err != nil {
		return item, err
	}
	return item, tx.Commit()
}

func (s *carCore) changeMaintenanceTx(ctx context.Context, tx *sql.Tx, id int64, today string, apply func(*domain.MaintenanceItem, int64)) (domain.MaintenanceItem, error) {
	item, err := maintenanceByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return item, err
	}
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return item, err
	}
	return maintenance.ChangeMaintenance(ctx, item, car.OdometerKm, today, apply, func(ctx context.Context, item *domain.MaintenanceItem) error {
		return s.writeMaintenance(ctx, tx, item)
	})
}

func (s *MaintenanceRepo) DeleteMaintenance(ctx context.Context, id int64) error {
	return s.deleteLinkedRecord(ctx, "maintenance_items", id)
}

type CompleteMaintenanceResult = maintenance.CompleteMaintenanceResult

func (s *MaintenanceRepo) CompleteMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string, attachment *domain.Attachment) (CompleteMaintenanceResult, bool, error) {
	return s.completeMaintenance(ctx, id, input, key, today, attachment, "")
}

// CompleteMaintenanceVersion only applies a Telegram button to the schedule it was sent for.
func (s *MaintenanceRepo) CompleteMaintenanceVersion(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, version string) (CompleteMaintenanceResult, bool, error) {
	if version == "" {
		return CompleteMaintenanceResult{}, false, ErrStaleReminder
	}
	return s.completeMaintenance(ctx, id, input, key, input.DoneDate, nil, version)
}

func (s *MaintenanceRepo) completeMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string, attachment *domain.Attachment, version string) (CompleteMaintenanceResult, bool, error) {
	var result CompleteMaintenanceResult
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return result, false, err
	}
	if version != "" {
		if err := s.requireActiveCarTx(ctx, tx); err != nil {
			return result, false, err
		}
	}
	scope := logScope("maintenance", id)
	replay, replayErr := s.replayServiceLog(ctx, tx, scope, key, input.WorkInput, &result, &result.ServiceLogResult)
	if replay || (replayErr != nil && !errors.Is(replayErr, ErrIdempotencyConflict)) {
		return result, false, replayErr
	}
	item, err := maintenanceByID(ctx, tx, s.scope.CarID, id)
	if err != nil {
		return result, false, err
	}
	if replayErr != nil {
		return result, false, replayErr
	}
	if version != "" && (domain.MaintenanceVersion(item) != version || item.DueDate == nil && item.DueOdometerKm == nil) {
		return result, false, ErrStaleReminder
	}
	result, err = s.completeMaintenanceTx(ctx, tx, item, input, key, today, attachment)
	if err != nil {
		return result, false, err
	}
	err = commitServiceLog(ctx, tx, s.scope.CarID, key, result.ServiceLogResult, result)
	return result, err == nil, err
}

func (s *carCore) completeMaintenanceTx(ctx context.Context, tx *sql.Tx, item domain.MaintenanceItem, input domain.CompleteMaintenanceInput, key, today string, attachment *domain.Attachment) (CompleteMaintenanceResult, error) {
	store := workTx{&MaintenanceRepo{s}, tx, key, logScope("maintenance", item.ID)}
	return maintenance.CompleteMaintenance(ctx, store, item, input, today, attachment)
}

func (s workTx) WriteMaintenance(ctx context.Context, item *domain.MaintenanceItem) error {
	if err := s.requireMaintenanceCompletion(ctx, s.tx, item.ID); err != nil {
		return err
	}
	return saveMaintenance(ctx, s.tx, s.scope.CarID, item)
}

func (s workTx) Attach(ctx context.Context, att domain.Attachment) error {
	_, err := s.createAttachment(ctx, s.tx, att)
	return err
}

func (s workTx) ReloadMaintenance(ctx context.Context, id int64) (domain.MaintenanceItem, error) {
	return maintenanceByID(ctx, s.tx, s.scope.CarID, id)
}

func (s workTx) RecordCompletion(ctx context.Context, log domain.ServiceLog, itemID int64) error {
	return recordCarRetentionWrite(ctx, s.tx, s.scope.CarID, RetentionMaintenanceComplete, log.ID, retentionRecordTarget(itemID), log.CreatedAt)
}
