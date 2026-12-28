package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

func scanChangeover(row scanner) (domain.TireChangeover, error) {
	var change domain.TireChangeover
	err := row.Scan(&change.ID, &change.Season, &change.Date, &change.OdometerKm)
	return change, err
}

func nullableInt64(value sql.NullInt64) *int64 {
	if !value.Valid {
		return nil
	}
	v := value.Int64
	return &v
}

func scanTireSet(row scanner) (domain.TireSet, error) {
	var set domain.TireSet
	var lastOdometer, rotationInterval, lastRotation, lastRotationTracked sql.NullInt64
	err := row.Scan(&set.Season, &set.Model, &set.Size, &set.PurchaseDate, &set.StorageLocation,
		&set.PurchaseExpenseID, &set.LifespanKm, &set.AccruedKm, &lastOdometer, &rotationInterval, &lastRotation, &lastRotationTracked)
	set.LastOdometerKm = nullableInt64(lastOdometer)
	set.RotationIntervalKm = nullableInt64(rotationInterval)
	set.LastRotationKm = nullableInt64(lastRotation)
	set.LastRotationTrackedKm = nullableInt64(lastRotationTracked)
	return set, err
}

func scanTreadLog(row scanner) (domain.TireTreadLog, error) {
	var log domain.TireTreadLog
	err := row.Scan(&log.ID, &log.Season, &log.MeasuredOn, &log.FLMmTenths, &log.FRMmTenths,
		&log.RLMmTenths, &log.RRMmTenths, &log.OdometerKm, &log.Note, &log.CreatedAt)
	return log, err
}

func (s *MaintenanceRepo) Tires(ctx context.Context) (domain.Tires, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Tires{}, err
	}
	defer tx.Rollback()

	var odometerKm int64
	if err := tx.QueryRowContext(ctx, `SELECT odometer_km FROM cars WHERE id = ?`, s.scope.CarID).Scan(&odometerKm); err != nil {
		return domain.Tires{}, err
	}

	tires := domain.Tires{
		Sets:      make([]domain.TireSet, 0, 2),
		TreadLogs: make([]domain.TireTreadLog, 0),
	}
	sets, err := tx.QueryContext(ctx, `
		SELECT season, model, size, purchase_date, storage_location, purchase_expense_id, lifespan_km,
		       tracked_km, last_odometer_km, rotation_interval_km, last_rotation_km, last_rotation_tracked_km
		FROM tire_sets WHERE car_id = ? ORDER BY season`, s.scope.CarID)
	if err != nil {
		return domain.Tires{}, err
	}
	defer sets.Close()
	for sets.Next() {
		set, err := scanTireSet(sets)
		if err != nil {
			return domain.Tires{}, err
		}
		tires.Sets = append(tires.Sets, set)
	}
	if err := sets.Err(); err != nil {
		return domain.Tires{}, err
	}

	tires.Changeovers, err = queryItems(ctx, tx, scanChangeover, `
		SELECT id, season, date, odometer_km FROM tire_changeovers
		WHERE car_id = ? ORDER BY date DESC, odometer_km DESC`, s.scope.CarID)
	if err != nil {
		return domain.Tires{}, err
	}
	tires.TreadLogs, err = queryItems(ctx, tx, scanTreadLog, `
		SELECT id, tire_set_id, measured_on, fl_mm_tenths, fr_mm_tenths, rl_mm_tenths, rr_mm_tenths,
		       odometer_km, note, created_at
		FROM tire_tread_logs WHERE car_id = ? ORDER BY measured_on DESC, id DESC`, s.scope.CarID)
	if err != nil {
		return domain.Tires{}, err
	}

	latestTread := make(map[domain.TireSeason]domain.TireTreadLog)
	for _, log := range tires.TreadLogs {
		if _, ok := latestTread[log.Season]; !ok {
			latestTread[log.Season] = log
		}
	}
	activeSeason := domain.TireSeason("")
	if len(tires.Changeovers) > 0 {
		activeSeason = tires.Changeovers[0].Season
	}
	for i := range tires.Sets {
		set := &tires.Sets[i]
		effectiveTrackedKm := set.AccruedKm
		if set.Season == activeSeason {
			tracked, last, _ := domain.AccrueTireMileage(set.AccruedKm, set.LastOdometerKm, odometerKm)
			effectiveTrackedKm = tracked
			set.AccruedKm = tracked
			set.LastOdometerKm = last
		}
		if log, ok := latestTread[set.Season]; ok {
			minTread := domain.TireTreadMin(log)
			set.MinTreadTenths = &minTread
			set.TreadWarning = domain.TireTreadWarning(set.Season, minTread)
		}
		rotation := domain.TireRotationDue(set.RotationIntervalKm, set.LastRotationTrackedKm, effectiveTrackedKm)
		set.RotationDue = rotation.Due
		set.RotationKmRemaining = rotation.KmRemaining
	}
	return tires, tx.Commit()
}

func (s *carCore) accrueActiveTireSetTx(ctx context.Context, tx *sql.Tx, odometerKm int64) error {
	var season domain.TireSeason
	err := tx.QueryRowContext(ctx, `
		SELECT season FROM tire_changeovers WHERE car_id = ?
		ORDER BY date DESC, odometer_km DESC LIMIT 1`, s.scope.CarID).Scan(&season)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	return s.accrueTireSetToTx(ctx, tx, season, odometerKm)
}

func (s *carCore) accrueTireSetToTx(ctx context.Context, tx *sql.Tx, season domain.TireSeason, odometerKm int64) error {
	var tracked int64
	var last sql.NullInt64
	err := tx.QueryRowContext(ctx, `
		SELECT tracked_km, last_odometer_km FROM tire_sets
		WHERE car_id = ? AND season = ?`, s.scope.CarID, season).Scan(&tracked, &last)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	lastPtr := nullableInt64(last)
	newTracked, newLast, gained := domain.AccrueTireMileage(tracked, lastPtr, odometerKm)
	if newLast == nil || (gained == 0 && lastPtr != nil) {
		return nil
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE tire_sets SET tracked_km = ?, last_odometer_km = ?
		WHERE car_id = ? AND season = ?`, newTracked, *newLast, s.scope.CarID, season)
	return err
}

func (s *MaintenanceRepo) UpdateTireSet(ctx context.Context, season domain.TireSeason, details domain.TireSetDetails) error {
	if s.scope.Role == string(domain.RoleEditor) {
		return ErrCarForbidden
	}
	return s.updateTireSet(ctx, s.DB, season, details)
}

func (s *carCore) updateTireSet(ctx context.Context, db rowQuerier, season domain.TireSeason, details domain.TireSetDetails) error { // Validate the purchase in the same statement as the write. Linked work
	// (including shared Telegram receipts) and supplies already have a purpose.
	err := db.QueryRowContext(ctx, `
		UPDATE tire_sets
		SET model = ?1, size = ?2, purchase_date = ?3, storage_location = ?4,
		    purchase_expense_id = ?5, lifespan_km = ?6
		WHERE car_id = ?7 AND season = ?8 AND (CAST(?5 AS BIGINT) IS NULL OR EXISTS (
			SELECT 1 FROM expenses e
			WHERE e.car_id = ?7 AND e.id = ?5 AND e.entry_date = ?3 AND e.category IN ('service', 'other', 'tires') AND e.refund_of_expense_id IS NULL
			  AND (e.created_by_user_id IS NULL OR e.created_by_user_id = ?9)
			  AND NOT EXISTS (SELECT 1 FROM tire_sets WHERE car_id = ?7 AND purchase_expense_id = ?5 AND season <> ?8)
			  AND NOT EXISTS (SELECT 1 FROM supplies WHERE car_id = ?7 AND expense_id = ?5)
			  AND NOT EXISTS (SELECT 1 FROM service_logs WHERE car_id = ?7 AND expense_id = ?5)
			  AND NOT EXISTS (SELECT 1 FROM service_payment_links WHERE car_id = ?7 AND expense_id = ?5)
			  AND NOT EXISTS (SELECT 1 FROM work_orders WHERE car_id = ?7 AND expense_id = ?5)
			  AND NOT EXISTS (SELECT 1 FROM telegram_intake_batches b
			      JOIN `+sqlJSONEachInts(s.isPG(), "b.service_log_ids", "j")+` ON TRUE
			      JOIN service_logs sl ON sl.car_id = b.car_id AND sl.id = j.value
			      WHERE b.car_id = ?7 AND b.expense_id = ?5 AND `+sqlJSONArrayLen(s.isPG(), "b.additional_expense_ids")+` = 0)
		)) RETURNING season`,
		details.Model, details.Size, details.PurchaseDate, details.StorageLocation,
		details.PurchaseExpenseID, details.LifespanKm, s.scope.CarID, season, s.scope.UserID).Scan(&season)
	if errors.Is(err, sql.ErrNoRows) {
		if details.PurchaseExpenseID != nil {
			return &domain.ValidationError{Field: "purchaseExpenseId", Message: "Выберите свой отдельный расход за дату покупки, не связанный с работой, расходниками или другим комплектом шин."}
		}
		return ErrNotFound
	}
	return err
}

func (s *MaintenanceRepo) SaveTireChangeover(ctx context.Context, id int64, change domain.TireChangeoverInput) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, _, err := s.saveTireChangeoverTx(ctx, tx, id, change); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) MCPAddTireChangeover(ctx context.Context, change domain.TireChangeoverInput, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if err := change.Validate(); err != nil {
		return 0, false, err
	}
	var inserted bool
	id, applied, err := s.mcpAction(ctx, key, 0, change, func(tx *sql.Tx) (int64, error) {
		id, created, err := s.saveTireChangeoverTx(ctx, tx, 0, change)
		inserted = created
		return id, err
	})
	return id, applied && inserted, err
}

func (s *carCore) saveTireChangeoverTx(ctx context.Context, tx *sql.Tx, id int64, change domain.TireChangeoverInput) (int64, bool, error) {
	if id != 0 {
		var owned int64
		err := tx.QueryRowContext(ctx, `SELECT id FROM tire_changeovers WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&owned)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, false, ErrNotFound
		}
		if err != nil {
			return 0, false, err
		}
	}

	var existing domain.TireChangeover
	err := tx.QueryRowContext(ctx, `
		SELECT id, season FROM tire_changeovers
		WHERE car_id = ? AND date = ? AND odometer_km = ?`,
		s.scope.CarID, change.Date, change.OdometerKm).Scan(&existing.ID, &existing.Season)
	if err == nil && existing.ID != id {
		if id == 0 && existing.Season == change.Season {
			return existing.ID, false, nil
		}
		return 0, false, &domain.ValidationError{Field: "odometerKm", Message: "На эту дату и пробег уже записана переобувка."}
	}
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}

	var outOfOrder bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM tire_changeovers WHERE car_id = ? AND id <> ? AND
		((date < ? AND odometer_km > ?) OR (date > ? AND odometer_km < ?))
	)`, s.scope.CarID, id, change.Date, change.OdometerKm, change.Date, change.OdometerKm).Scan(&outOfOrder)
	if err != nil {
		return 0, false, err
	}
	if outOfOrder {
		return 0, false, &domain.ValidationError{Field: "odometerKm", Message: "Пробег не согласуется с датами других переобувок."}
	}

	var previousSeason *domain.TireSeason
	var previous domain.TireSeason
	err = tx.QueryRowContext(ctx, `
		SELECT season FROM tire_changeovers WHERE car_id = ?
		ORDER BY date DESC, odometer_km DESC LIMIT 1`, s.scope.CarID).Scan(&previous)
	if err == nil {
		previousSeason = &previous
	} else if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}

	created := false
	if id == 0 {
		err = tx.QueryRowContext(ctx, `
			INSERT INTO tire_changeovers (car_id, season, date, odometer_km)
			VALUES (?, ?, ?, ?) RETURNING id`, s.scope.CarID, change.Season, change.Date, change.OdometerKm).Scan(&id)
		if err != nil {
			return 0, false, err
		}
		created = true
	} else {
		_, err = tx.ExecContext(ctx, `
			UPDATE tire_changeovers SET season = ?, date = ?, odometer_km = ?
			WHERE car_id = ? AND id = ?`,
			change.Season, change.Date, change.OdometerKm, s.scope.CarID, id)
		if err != nil {
			return 0, false, err
		}
	}

	if previousSeason != nil {
		if err := s.accrueTireSetToTx(ctx, tx, *previousSeason, change.OdometerKm); err != nil {
			return 0, false, err
		}
	}
	var latestSeason domain.TireSeason
	var latestOdometer int64
	err = tx.QueryRowContext(ctx, `
		SELECT season, odometer_km FROM tire_changeovers WHERE car_id = ?
		ORDER BY date DESC, odometer_km DESC LIMIT 1`, s.scope.CarID).Scan(&latestSeason, &latestOdometer)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}
	if err == nil && latestSeason == change.Season && latestOdometer == change.OdometerKm {
		if _, err := tx.ExecContext(ctx, `
			UPDATE tire_sets SET last_odometer_km = CASE
				WHEN last_odometer_km IS NULL OR last_odometer_km < ? THEN ? ELSE last_odometer_km END
			WHERE car_id = ? AND season = ?`,
			change.OdometerKm, change.OdometerKm, s.scope.CarID, change.Season); err != nil {
			return 0, false, err
		}
	}
	return id, created, nil
}

func (s *MaintenanceRepo) TreadLogs(ctx context.Context) ([]domain.TireTreadLog, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	logs, err := queryItems(ctx, tx, scanTreadLog, `
		SELECT id, tire_set_id, measured_on, fl_mm_tenths, fr_mm_tenths, rl_mm_tenths, rr_mm_tenths,
		       odometer_km, note, created_at
		FROM tire_tread_logs WHERE car_id = ? ORDER BY measured_on DESC, id DESC`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	if logs == nil {
		logs = []domain.TireTreadLog{}
	}
	return logs, tx.Commit()
}

func (s *MaintenanceRepo) CreateTreadLog(ctx context.Context, input domain.TireTreadLogInput) (domain.TireTreadLog, error) {
	if err := input.Normalize(); err != nil {
		return domain.TireTreadLog{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.TireTreadLog{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.TireTreadLog{}, err
	}
	var exists int
	if err := tx.QueryRowContext(ctx, `
		SELECT 1 FROM tire_sets WHERE car_id = ? AND season = ?`, s.scope.CarID, input.Season).Scan(&exists); errors.Is(err, sql.ErrNoRows) {
		return domain.TireTreadLog{}, ErrNotFound
	} else if err != nil {
		return domain.TireTreadLog{}, err
	}
	stamp := domain.Timestamp()
	log := domain.TireTreadLog{
		Season: input.Season, MeasuredOn: input.MeasuredOn,
		FLMmTenths: *input.FLMmTenths, FRMmTenths: *input.FRMmTenths,
		RLMmTenths: *input.RLMmTenths, RRMmTenths: *input.RRMmTenths,
		OdometerKm: input.OdometerKm, Note: input.Note, CreatedAt: stamp,
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO tire_tread_logs (car_id, tire_set_id, measured_on, fl_mm_tenths, fr_mm_tenths,
		                            rl_mm_tenths, rr_mm_tenths, odometer_km, note, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		s.scope.CarID, input.Season, input.MeasuredOn, log.FLMmTenths, log.FRMmTenths,
		log.RLMmTenths, log.RRMmTenths, input.OdometerKm, input.Note, stamp).Scan(&log.ID)
	if err != nil {
		return domain.TireTreadLog{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TireTreadLog{}, err
	}
	return log, nil
}

func (s *MaintenanceRepo) DeleteTreadLog(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM tire_tread_logs WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) RotateTires(ctx context.Context, season domain.TireSeason) error {
	if season != "" && !season.Valid() {
		return &domain.ValidationError{Field: "season", Message: "Выберите летний или зимний комплект."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	var odometerKm int64
	if err := tx.QueryRowContext(ctx, `SELECT odometer_km FROM cars WHERE id = ?`, s.scope.CarID).Scan(&odometerKm); err != nil {
		return err
	}
	if odometerKm < 1 || odometerKm > 9999999 {
		return &domain.ValidationError{Field: "odometerKm", Message: "Сначала укажите текущий пробег автомобиля."}
	}
	var activeSeason domain.TireSeason
	errActive := tx.QueryRowContext(ctx, `
		SELECT season FROM tire_changeovers WHERE car_id = ?
		ORDER BY date DESC, odometer_km DESC LIMIT 1`, s.scope.CarID).Scan(&activeSeason)
	if errActive != nil && !errors.Is(errActive, sql.ErrNoRows) {
		return errActive
	}
	if season == "" {
		if errors.Is(errActive, sql.ErrNoRows) {
			return &domain.ValidationError{Field: "season", Message: "Сначала запишите переобувку, чтобы определить активный комплект."}
		}
		season = activeSeason
	}
	var trackedKm int64
	if err := tx.QueryRowContext(ctx, `
		SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = ?`,
		s.scope.CarID, season).Scan(&trackedKm); errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	} else if err != nil {
		return err
	}
	if errActive == nil && season == activeSeason {
		if err := s.accrueTireSetToTx(ctx, tx, season, odometerKm); err != nil {
			return err
		}
		if err := tx.QueryRowContext(ctx, `
			SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = ?`,
			s.scope.CarID, season).Scan(&trackedKm); err != nil {
			return err
		}
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE tire_sets SET last_rotation_km = ?, last_rotation_tracked_km = ?
		WHERE car_id = ? AND season = ?`, odometerKm, trackedKm, s.scope.CarID, season)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}
