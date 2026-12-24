package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const maintenanceLastAmount = `(SELECT sl.amount_kopecks FROM service_logs sl WHERE sl.car_id = maintenance_items.car_id AND sl.maintenance_item_id = maintenance_items.id ORDER BY sl.done_date DESC, sl.id DESC LIMIT 1)`

const maintenanceColumns = `id, kind, title, notes, interval_months, interval_km, last_done_date,
	last_done_odometer_km, due_date, due_odometer_km, remind_days_before, remind_km_before,
	created_at, updated_at, expected_amount_kopecks, ` + maintenanceLastAmount + authorColumn

func scanMaintenance(row scanner) (domain.MaintenanceItem, error) {
	var item domain.MaintenanceItem
	var author sql.NullString
	err := row.Scan(&item.ID, &item.Kind, &item.Title, &item.Notes, &item.IntervalMonths, &item.IntervalKm,
		&item.LastDoneDate, &item.LastDoneOdometerKm, &item.DueDate, &item.DueOdometerKm,
		&item.RemindDaysBefore, &item.RemindKmBefore, &item.CreatedAt, &item.UpdatedAt,
		&item.ExpectedAmountKopecks, &item.LastAmountKopecks, &author)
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
	if err := validateNewMaintenance(item, zones); err != nil {
		return item, err
	}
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

func validateNewMaintenance(item domain.MaintenanceItem, zones []domain.ServiceZone) error {
	if item.Kind != domain.MaintenanceService && len(zones) > 0 {
		return &domain.ValidationError{Field: "zones", Message: "Узлы можно указывать только для обслуживания."}
	}
	return domain.ValidateMaintenance(item)
}

func (s *carCore) createMaintenanceTx(ctx context.Context, tx *sql.Tx, item domain.MaintenanceItem, today string, zones []domain.ServiceZone) (domain.MaintenanceItem, error) {
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return item, err
	}
	if item.DueDate == nil && item.IntervalMonths != nil {
		base := today
		if item.LastDoneDate != nil {
			base = *item.LastDoneDate
		}
		date := domain.AddCalendarMonths(base, *item.IntervalMonths)
		item.DueDate = &date
	}
	if item.DueOdometerKm == nil && item.IntervalKm != nil {
		base := car.OdometerKm
		if item.LastDoneOdometerKm != nil {
			base = *item.LastDoneOdometerKm
		}
		if base <= 0 {
			return item, &domain.ValidationError{Field: "dueOdometerKm", Message: "Запишите пробег или укажите пробег следующего обслуживания."}
		}
		next := base + *item.IntervalKm
		item.DueOdometerKm = &next
	}
	if err = domain.ValidateSchedule(item.DueDate, item.DueOdometerKm); err != nil {
		return item, err
	}
	if err = insertMaintenance(ctx, tx, s.scope.CarID, &item); err != nil {
		return item, err
	}
	if len(zones) > 0 {
		if err = s.setServiceZones(ctx, tx, "maintenance", item.ID, zones); err != nil {
			return item, err
		}
	}
	return domain.EvaluateMaintenance(item, car.OdometerKm, today), nil
}

func insertMaintenance(ctx context.Context, tx *sql.Tx, carID domain.CarID, item *domain.MaintenanceItem) error {
	item.CreatedAt = domain.Timestamp()
	item.UpdatedAt = item.CreatedAt
	err := tx.QueryRowContext(ctx, `
		INSERT INTO maintenance_items (
		    car_id, kind, title, notes, interval_months, interval_km, last_done_date, last_done_odometer_km,
		    due_date, due_odometer_km, remind_days_before, remind_km_before, created_by_user_id, created_at, updated_at,
		    expected_amount_kopecks
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		carID, item.Kind, item.Title, item.Notes, item.IntervalMonths, item.IntervalKm,
		item.LastDoneDate, item.LastDoneOdometerKm, item.DueDate, item.DueOdometerKm,
		item.RemindDaysBefore, item.RemindKmBefore, actorArg(ctx), item.CreatedAt, item.UpdatedAt,
		item.ExpectedAmountKopecks).Scan(&item.ID)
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

func (s *carCore) writeMaintenance(ctx context.Context, tx *sql.Tx, item *domain.MaintenanceItem) error {
	if err := s.requireMaintenanceWrite(ctx, tx, item.ID); err != nil {
		return err
	}
	item.UpdatedAt = domain.Timestamp()
	_, err := tx.ExecContext(ctx, `
		UPDATE maintenance_items SET kind = ?, title = ?, notes = ?, interval_months = ?, interval_km = ?,
		    last_done_date = ?, last_done_odometer_km = ?, due_date = ?, due_odometer_km = ?,
		    remind_days_before = ?, remind_km_before = ?, updated_at = ?, expected_amount_kopecks = ?
		WHERE car_id = ? AND id = ?`,
		item.Kind, item.Title, item.Notes, item.IntervalMonths, item.IntervalKm,
		item.LastDoneDate, item.LastDoneOdometerKm, item.DueDate, item.DueOdometerKm,
		item.RemindDaysBefore, item.RemindKmBefore, item.UpdatedAt, item.ExpectedAmountKopecks, s.scope.CarID, item.ID)
	return err
}

func (s *MaintenanceRepo) UpdateMaintenance(ctx context.Context, id int64, today string, apply func(*domain.MaintenanceItem)) (domain.MaintenanceItem, error) {
	return s.changeMaintenance(ctx, id, today, func(item *domain.MaintenanceItem, _ int64) {
		apply(item)
	})
}

func (s *MaintenanceRepo) PostponeMaintenance(ctx context.Context, id int64, input domain.PostponeMaintenanceInput, today string) (domain.MaintenanceItem, error) {
	if err := domain.ValidatePostponeMaintenance(input); err != nil {
		return domain.MaintenanceItem{}, err
	}
	return s.changeMaintenance(ctx, id, today, postponeSchedule(input, today))
}

func postponeSchedule(input domain.PostponeMaintenanceInput, today string) func(*domain.MaintenanceItem, int64) {
	return func(item *domain.MaintenanceItem, odometerKm int64) {
		switch {
		case input.DueDate != nil:
			item.DueDate = input.DueDate
		case input.PostponeDays != nil:
			base := today
			if item.DueDate != nil {
				base = max(base, *item.DueDate)
			}
			date := domain.AddCalendarDays(base, *input.PostponeDays)
			item.DueDate = &date
		}
		switch {
		case input.DueOdometerKm != nil:
			item.DueOdometerKm = input.DueOdometerKm
		case input.PostponeKm != nil:
			base := odometerKm
			if item.DueOdometerKm != nil {
				base = max(base, *item.DueOdometerKm)
			}
			km := base + *input.PostponeKm
			item.DueOdometerKm = &km
		}
	}
}

func (s *carCore) changeMaintenance(ctx context.Context, id int64, today string, apply func(*domain.MaintenanceItem, int64)) (domain.MaintenanceItem, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.MaintenanceItem{}, err
	}
	defer tx.Rollback()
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
	apply(&item, car.OdometerKm)
	if err = domain.ValidateMaintenance(item); err != nil {
		return item, err
	}
	if err = s.writeMaintenance(ctx, tx, &item); err != nil {
		return item, err
	}
	return domain.EvaluateMaintenance(item, car.OdometerKm, today), nil
}

func (s *MaintenanceRepo) DeleteMaintenance(ctx context.Context, id int64) error {
	return s.deleteLinkedRecord(ctx, "maintenance_items", id)
}

type CompleteMaintenanceResult struct {
	ServiceLogResult
	Item domain.MaintenanceItem `json:"item"`
}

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

func (s *carCore) completeMaintenance(ctx context.Context, id int64, input domain.CompleteMaintenanceInput, key, today string, attachment *domain.Attachment, version string) (CompleteMaintenanceResult, bool, error) {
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
	replay, replayErr := s.replayServiceLog(ctx, tx, scope, key, input.ExpenseID, &result, &result.ServiceLogResult)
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
	var result CompleteMaintenanceResult
	kind := domain.LogService
	defaultCategory := domain.Service
	if item.Kind == domain.MaintenanceDocument {
		kind, defaultCategory = domain.LogDocument, domain.Insurance
	}
	if err := domain.ValidateCompleteMaintenance(input); err != nil {
		return result, err
	}

	log := newServiceLog(kind, item.Title, input.WorkInput)
	log.MaintenanceItemID = &item.ID
	var err error
	result.ServiceLogResult, err = s.insertWork(ctx, tx, log, input.Supplies, expenseCategory(input.ExpenseCategory, defaultCategory), key, logScope("maintenance", item.ID))
	if err != nil {
		return result, err
	}
	if err = reschedule(&item, input, result.Car.OdometerKm); err != nil {
		return result, err
	}
	if err = s.writeMaintenance(ctx, tx, &item); err != nil {
		return result, err
	}
	if attachment != nil {
		att := *attachment
		att.ExpenseID = nil
		att.ServiceLogID = &result.Log.ID
		if _, err = createAttachment(ctx, tx, s.scope.CarID, att); err != nil {
			return result, err
		}
		result.Log.AttachmentCount++
	}
	item, err = maintenanceByID(ctx, tx, s.scope.CarID, item.ID)
	if err != nil {
		return result, err
	}
	result.Item = domain.EvaluateMaintenance(item, result.Car.OdometerKm, today)
	err = s.recordRetentionWrite(ctx, tx, RetentionMaintenanceComplete, result.Log.ID, retentionRecordTarget(item.ID), result.Log.CreatedAt)
	return result, err
}

func reschedule(item *domain.MaintenanceItem, input domain.CompleteMaintenanceInput, carKm int64) error {
	item.LastDoneDate = &input.DoneDate
	base := carKm
	if input.OdometerKm != nil {
		item.LastDoneOdometerKm = input.OdometerKm
		base = *input.OdometerKm
	}
	item.DueDate = input.NextDueDate
	if item.DueDate == nil && item.IntervalMonths != nil {
		date := domain.AddCalendarMonths(input.DoneDate, *item.IntervalMonths)
		item.DueDate = &date
	}
	item.DueOdometerKm = input.NextDueOdometerKm
	if item.DueOdometerKm == nil && item.IntervalKm != nil && base > 0 {
		km := base + *item.IntervalKm
		item.DueOdometerKm = &km
	}
	return domain.ValidateSchedule(item.DueDate, item.DueOdometerKm)
}
