package store

import (
	"context"
	"database/sql"
	"strings"

	"checkin/server/internal/domain"
)

func (s *CarRepo) CarPassport(ctx context.Context) (domain.CarPassport, error) {
	return queryCarPassport(ctx, s.DB, s.isPG(), s.scope.CarID)
}

func queryCarPassport(ctx context.Context, db carQuerier, pg bool, id domain.CarID) (domain.CarPassport, error) {
	var passport domain.CarPassport
	err := db.QueryRowContext(ctx, `
		SELECT vin, plate, passport_engine, passport_engine_number, passport_trim,
		       passport_color, passport_production_date, passport_country,
		       ownership_purchase_date, ownership_purchase_price_kopecks,
		       ownership_initial_odometer_km, ownership_received_date
		FROM cars WHERE id = ?`, id).Scan(
		&passport.VIN, &passport.Plate, &passport.Engine, &passport.EngineNumber,
		&passport.Trim, &passport.Color, &passport.ProductionDate, &passport.Country,
		&passport.Ownership.PurchaseDate, &passport.Ownership.PurchasePriceKopecks,
		&passport.Ownership.InitialOdometerKm, &passport.Ownership.ReceivedDate,
	)
	if err == sql.ErrNoRows {
		return domain.CarPassport{}, ErrNotFound
	}
	if err != nil {
		return domain.CarPassport{}, err
	}
	items, err := queryItems(ctx, db, func(rows scanner) (domain.CarPassportItem, error) {
		var item domain.CarPassportItem
		err := rows.Scan(&item.Key, &item.Value)
		return item, err
	}, `SELECT key, value FROM car_passport_items WHERE car_id = ? ORDER BY position`, id)
	if err != nil {
		return domain.CarPassport{}, err
	}
	policies, err := queryInsurancePolicies(ctx, db, id)
	if err != nil {
		return domain.CarPassport{}, err
	}
	passport.Items = items
	if policies == nil {
		policies = []domain.InsurancePolicy{}
	}
	passport.InsurancePolicies = policies
	transparency, err := historyTransparency(ctx, db, pg, id)
	if err != nil {
		return domain.CarPassport{}, err
	}
	passport.TransparencyIndex = transparency
	return passport, nil
}

func (s *CarRepo) SaveCarPassport(ctx context.Context, passport domain.CarPassport) error {
	return s.SaveCarPassportWithProfile(ctx, passport, nil)
}

func (s *CarRepo) SaveCarPassportWithProfile(ctx context.Context, passport domain.CarPassport, profile *domain.CarProfileInput) error {
	return s.SaveCarPassportDocument(ctx, passport, domain.CarPassportDetailsChanges{}, nil, profile)
}

func (s *CarRepo) SaveCarPassportDocument(ctx context.Context, passport domain.CarPassport, patch domain.CarPassportDetailsChanges, ownership *domain.CarOwnership, profile *domain.CarProfileInput) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	if err := domain.NormalizeCarPassport(&passport); err != nil {
		return err
	}
	if !patch.Empty() {
		if err := domain.NormalizeCarPassportDetails(&patch); err != nil {
			return err
		}
	}
	if ownership != nil {
		if err := domain.NormalizeCarOwnership(ownership); err != nil {
			return err
		}
	}
	if profile != nil {
		if profile.Spec == nil {
			return &domain.ValidationError{Field: "profile.spec", Message: "Укажите версию машины."}
		}
		profile.Trim()
		if err := profile.Validate(); err != nil {
			if validation, ok := err.(*domain.ValidationError); ok {
				validation.Field = "profile." + validation.Field
			}
			return err
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}

	carID := s.scope.CarID
	patch.VIN = &passport.VIN
	if err := updatePassportTx(ctx, tx, carID, patch, ownership, profile); err != nil {
		return err
	}
	if err := savePassportItems(ctx, tx, carID, passport.Items); err != nil {
		return err
	}
	if err := syncCover(ctx, tx, s.covers, carID, nil); err != nil {
		return err
	}
	return tx.Commit()
}

func updatePassportTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, patch domain.CarPassportDetailsChanges, ownership *domain.CarOwnership, profile *domain.CarProfileInput) error {
	var sets []string
	var args []any
	add := func(column string, value any) {
		sets = append(sets, column+" = ?")
		args = append(args, value)
	}
	if profile != nil {
		add("name", profile.Name)
		add("spec", profile.Spec)
	}
	if patch.VIN != nil {
		add("vin", *patch.VIN)
	}
	if patch.Plate != nil {
		add("plate", *patch.Plate)
	}
	if patch.Engine != nil {
		add("passport_engine", *patch.Engine)
	}
	if patch.EngineNumber != nil {
		add("passport_engine_number", *patch.EngineNumber)
	}
	if patch.Trim != nil {
		add("passport_trim", *patch.Trim)
	}
	if patch.Color != nil {
		add("passport_color", *patch.Color)
	}
	if patch.ProductionDate != nil {
		add("passport_production_date", *patch.ProductionDate)
	}
	if patch.Country != nil {
		add("passport_country", *patch.Country)
	}
	if ownership != nil {
		add("ownership_purchase_date", ownership.PurchaseDate)
		add("ownership_purchase_price_kopecks", ownership.PurchasePriceKopecks)
		add("ownership_initial_odometer_km", ownership.InitialOdometerKm)
		add("ownership_received_date", ownership.ReceivedDate)
	}
	add("updated_at", domain.Timestamp())
	args = append(args, carID)
	res, err := tx.ExecContext(ctx, `UPDATE cars SET `+strings.Join(sets, ", ")+` WHERE id = ?`, args...)
	if err != nil {
		return err
	}
	if n, err := res.RowsAffected(); err != nil {
		return err
	} else if n == 0 {
		return ErrNotFound
	}
	return nil
}

func (s *CarRepo) MCPUpdateCarPassport(ctx context.Context, patch domain.CarPassportDetailsChanges, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if patch.Empty() {
		return 0, false, &domain.ValidationError{Field: "passport", Message: "Укажите поля паспорта для изменения."}
	}
	if err := domain.NormalizeCarPassportDetails(&patch); err != nil {
		return 0, false, err
	}
	carID := int64(s.scope.CarID)
	return s.mcpAction(ctx, key, carID, patch, func(tx *sql.Tx) (int64, error) {
		if err := updatePassportTx(ctx, tx, s.scope.CarID, patch, nil, nil); err != nil {
			return 0, err
		}
		if err := syncCover(ctx, tx, s.covers, s.scope.CarID, nil); err != nil {
			return 0, err
		}
		return carID, nil
	})
}

func savePassportItems(ctx context.Context, tx *sql.Tx, carID domain.CarID, items []domain.CarPassportItem) error {
	if _, err := tx.ExecContext(ctx, `DELETE FROM car_passport_items WHERE car_id = ?`, carID); err != nil {
		return err
	}
	for i, item := range items {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO car_passport_items (car_id, position, key, value)
			VALUES (?, ?, ?, ?)`, carID, i, item.Key, item.Value); err != nil {
			return err
		}
	}
	return nil
}
