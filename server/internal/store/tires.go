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

func (s *MaintenanceRepo) Tires(ctx context.Context) (domain.Tires, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Tires{}, err
	}
	defer tx.Rollback()

	tires := domain.Tires{Sets: make([]domain.TireSet, 0, 2)}
	sets, err := tx.QueryContext(ctx, `
		SELECT season, model, size, purchase_date, storage_location, purchase_expense_id, lifespan_km
		FROM tire_sets WHERE car_id = ? ORDER BY season`, s.scope.CarID)
	if err != nil {
		return domain.Tires{}, err
	}
	defer sets.Close()
	for sets.Next() {
		var set domain.TireSet
		if err := sets.Scan(&set.Season, &set.Model, &set.Size, &set.PurchaseDate, &set.StorageLocation,
			&set.PurchaseExpenseID, &set.LifespanKm); err != nil {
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
	return tires, tx.Commit()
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

	if id == 0 {
		err = tx.QueryRowContext(ctx, `
			INSERT INTO tire_changeovers (car_id, season, date, odometer_km)
			VALUES (?, ?, ?, ?) RETURNING id`, s.scope.CarID, change.Season, change.Date, change.OdometerKm).Scan(&id)
		return id, err == nil, err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE tire_changeovers SET season = ?, date = ?, odometer_km = ?
		WHERE car_id = ? AND id = ?`,
		change.Season, change.Date, change.OdometerKm, s.scope.CarID, id)
	return id, false, err
}
