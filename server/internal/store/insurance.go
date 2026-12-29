package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const insurancePolicyColumns = `id, company, policy_number, kind, start_date, end_date, premium_kopecks, notes, created_at, updated_at`

func scanInsurancePolicy(rows scanner) (domain.InsurancePolicy, error) {
	var p domain.InsurancePolicy
	err := rows.Scan(&p.ID, &p.Company, &p.PolicyNumber, &p.Kind, &p.StartDate, &p.EndDate,
		&p.PremiumKopecks, &p.Notes, &p.CreatedAt, &p.UpdatedAt)
	return p, err
}

func queryInsurancePolicies(ctx context.Context, db rowsQuerier, carID domain.CarID) ([]domain.InsurancePolicy, error) {
	return queryItems(ctx, db, scanInsurancePolicy, `
		SELECT `+insurancePolicyColumns+` FROM insurance_policies
		WHERE car_id = ? ORDER BY end_date DESC, id DESC`, carID)
}

func (s *MaintenanceRepo) InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error) {
	return queryInsurancePolicies(ctx, s.DB, s.scope.CarID)
}

func insertInsurancePolicyTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error) {
	now := domain.Timestamp()
	policy := domain.InsurancePolicy{InsurancePolicyInput: input, CreatedAt: now, UpdatedAt: now}
	err := tx.QueryRowContext(ctx, `
		INSERT INTO insurance_policies (car_id, company, policy_number, kind, start_date, end_date, premium_kopecks, notes, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
		carID, input.Company, input.PolicyNumber, input.Kind, input.StartDate, input.EndDate,
		input.PremiumKopecks, input.Notes, now, now).Scan(&policy.ID)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	return policy, nil
}

func updateInsurancePolicyTx(ctx context.Context, tx *sql.Tx, carID domain.CarID, id int64, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error) {
	now := domain.Timestamp()
	policy := domain.InsurancePolicy{InsurancePolicyInput: input, ID: id, UpdatedAt: now}
	err := tx.QueryRowContext(ctx, `
		UPDATE insurance_policies
		SET company = ?, policy_number = ?, kind = ?, start_date = ?, end_date = ?,
		    premium_kopecks = ?, notes = ?, updated_at = ?
		WHERE car_id = ? AND id = ? RETURNING created_at`,
		input.Company, input.PolicyNumber, input.Kind, input.StartDate, input.EndDate,
		input.PremiumKopecks, input.Notes, now, carID, id).Scan(&policy.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InsurancePolicy{}, ErrNotFound
	}
	return policy, err
}

func (s *MaintenanceRepo) CreateInsurancePolicy(ctx context.Context, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.InsurancePolicy{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	policy, err := insertInsurancePolicyTx(ctx, tx, s.scope.CarID, input)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	return policy, tx.Commit()
}

func (s *MaintenanceRepo) UpdateInsurancePolicy(ctx context.Context, id int64, input domain.InsurancePolicyInput) (domain.InsurancePolicy, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.InsurancePolicy{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	policy, err := updateInsurancePolicyTx(ctx, tx, s.scope.CarID, id, input)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	return policy, tx.Commit()
}

// RenewInsurancePolicy moves the end date forward one year when the caller
// still sees the same expiry. Only the car owner of an active car can do this.
func (s *MaintenanceRepo) RenewInsurancePolicy(ctx context.Context, id int64, expectedEnd string) (domain.InsurancePolicy, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	if id <= 0 {
		return domain.InsurancePolicy{}, &domain.ValidationError{Field: "policyId", Message: "Укажите полис."}
	}
	if err := domain.ValidateDate("endDate", expectedEnd); err != nil {
		return domain.InsurancePolicy{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveOwnerTx(ctx, tx); err != nil {
		return domain.InsurancePolicy{}, err
	}
	var current domain.InsurancePolicyInput
	err = tx.QueryRowContext(ctx, `
		SELECT company, policy_number, kind, start_date, end_date, premium_kopecks, notes
		FROM insurance_policies WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(
		&current.Company, &current.PolicyNumber, &current.Kind, &current.StartDate,
		&current.EndDate, &current.PremiumKopecks, &current.Notes)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.InsurancePolicy{}, ErrNotFound
	}
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	if current.EndDate != expectedEnd {
		return domain.InsurancePolicy{InsurancePolicyInput: current, ID: id}, ErrStaleReminder
	}
	current.EndDate = domain.AddCalendarMonths(current.EndDate, 12)
	if err := current.Normalize(); err != nil {
		return domain.InsurancePolicy{}, err
	}
	policy, err := updateInsurancePolicyTx(ctx, tx, s.scope.CarID, id, current)
	if err != nil {
		return domain.InsurancePolicy{}, err
	}
	return policy, tx.Commit()
}

func (s *MaintenanceRepo) MCPSetOwnershipDetails(ctx context.Context, ownership domain.CarOwnership, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if err := domain.NormalizeCarOwnership(&ownership); err != nil {
		return 0, false, err
	}
	carID := int64(s.scope.CarID)
	return s.mcpAction(ctx, key, carID, ownership, func(tx *sql.Tx) (int64, error) {
		return carID, s.updateOwnershipDetailsTx(ctx, tx, ownership)
	})
}

func (s *MaintenanceRepo) SaveOwnershipDetails(ctx context.Context, ownership domain.CarOwnership) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	if err := domain.NormalizeCarOwnership(&ownership); err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if err := s.updateOwnershipDetailsTx(ctx, tx, ownership); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) updateOwnershipDetailsTx(ctx context.Context, tx *sql.Tx, ownership domain.CarOwnership) error {
	_, err := tx.ExecContext(ctx, `
			UPDATE cars
			SET ownership_purchase_date = ?, ownership_purchase_price_kopecks = ?,
			    ownership_initial_odometer_km = ?, ownership_received_date = ?, updated_at = ?
			WHERE id = ?`,
		ownership.PurchaseDate, ownership.PurchasePriceKopecks, ownership.InitialOdometerKm,
		ownership.ReceivedDate, domain.Timestamp(), s.scope.CarID)
	return err
}

func (s *MaintenanceRepo) MCPAddInsurancePolicy(ctx context.Context, input domain.InsurancePolicyInput, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if err := input.Normalize(); err != nil {
		return 0, false, err
	}
	carID := int64(s.scope.CarID)
	return s.mcpAction(ctx, key, carID, input, func(tx *sql.Tx) (int64, error) {
		policy, err := insertInsurancePolicyTx(ctx, tx, s.scope.CarID, input)
		return policy.ID, err
	})
}

func (s *MaintenanceRepo) MCPUpdateInsurancePolicy(ctx context.Context, id int64, patch domain.InsurancePolicyChanges, key string) (int64, bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return 0, false, err
	}
	if patch.Empty() {
		return 0, false, &domain.ValidationError{Field: "policy", Message: "Укажите поля полиса для изменения."}
	}
	if id <= 0 {
		return 0, false, &domain.ValidationError{Field: "policyId", Message: "Укажите положительный идентификатор полиса."}
	}
	return s.mcpAction(ctx, key, id, patch, func(tx *sql.Tx) (int64, error) {
		var current domain.InsurancePolicyInput
		err := tx.QueryRowContext(ctx, `
			SELECT company, policy_number, kind, start_date, end_date, premium_kopecks, notes
			FROM insurance_policies WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(
			&current.Company, &current.PolicyNumber, &current.Kind, &current.StartDate,
			&current.EndDate, &current.PremiumKopecks, &current.Notes)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if err := patch.Apply(&current); err != nil {
			return 0, err
		}
		if _, err := updateInsurancePolicyTx(ctx, tx, s.scope.CarID, id, current); err != nil {
			return 0, err
		}
		return id, nil
	})
}
