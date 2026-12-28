package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const fineColumns = `id, kind, uin, amount_kopecks, discount_amount_kopecks, discount_until, issued_on, status, paid_expense_id, notes, created_at, updated_at`

func scanFine(row scanner, today string) (domain.Fine, error) {
	var fine domain.Fine
	var discount sql.NullInt64
	var discountUntil sql.NullString
	var paidExpense sql.NullInt64
	err := row.Scan(&fine.ID, &fine.Kind, &fine.UIN, &fine.AmountKopecks, &discount, &discountUntil,
		&fine.IssuedOn, &fine.Status, &paidExpense, &fine.Notes, &fine.CreatedAt, &fine.UpdatedAt)
	if err != nil {
		return domain.Fine{}, err
	}
	if discount.Valid {
		value := domain.Kopecks(discount.Int64)
		fine.DiscountAmountKopecks = &value
	}
	if discountUntil.Valid {
		value := discountUntil.String
		fine.DiscountUntil = &value
	}
	if paidExpense.Valid {
		value := paidExpense.Int64
		fine.PaidExpenseID = &value
	}
	fine.Enrich(today)
	return fine, nil
}

func (s *MaintenanceRepo) Fines(ctx context.Context, today string) ([]domain.Fine, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT `+fineColumns+` FROM car_fines WHERE car_id = ? ORDER BY CASE status WHEN 'unpaid' THEN 0 ELSE 1 END, issued_on DESC, id DESC`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	fines := make([]domain.Fine, 0)
	for rows.Next() {
		fine, err := scanFine(rows, today)
		if err != nil {
			return nil, err
		}
		fines = append(fines, fine)
	}
	return fines, rows.Err()
}

func (s *MaintenanceRepo) CreateFine(ctx context.Context, input domain.FineInput, today string) (domain.Fine, error) {
	if err := input.Normalize(); err != nil {
		return domain.Fine{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Fine{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Fine{}, err
	}
	stamp := domain.Timestamp()
	fine, err := scanFine(tx.QueryRowContext(ctx, `INSERT INTO car_fines (car_id, kind, uin, amount_kopecks, discount_amount_kopecks, discount_until, issued_on, status, notes, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?) RETURNING `+fineColumns,
		s.scope.CarID, input.Kind, input.UIN, input.AmountKopecks, input.DiscountAmountKopecks, input.DiscountUntil,
		input.IssuedOn, input.Notes, stamp, stamp), today)
	if err != nil {
		return domain.Fine{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Fine{}, err
	}
	return fine, nil
}

func (s *MaintenanceRepo) UpdateFine(ctx context.Context, id int64, changes domain.FineChanges, today string) (domain.Fine, error) {
	if changes.Empty() {
		return domain.Fine{}, &domain.ValidationError{Field: "changes", Message: "Укажите хотя бы одно поле для изменения."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Fine{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Fine{}, err
	}
	existing, err := scanFine(tx.QueryRowContext(ctx, `SELECT `+fineColumns+` FROM car_fines WHERE car_id = ? AND id = ?`, s.scope.CarID, id), today)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Fine{}, ErrNotFound
	}
	if err != nil {
		return domain.Fine{}, err
	}
	if existing.Status == domain.FinePaid && changes.Status != nil {
		return domain.Fine{}, &domain.ValidationError{Field: "status", Message: "Статус оплаченного штрафа изменить нельзя."}
	}
	input := domain.FineInput{
		Kind: existing.Kind, UIN: existing.UIN, AmountKopecks: existing.AmountKopecks,
		DiscountAmountKopecks: existing.DiscountAmountKopecks, DiscountUntil: existing.DiscountUntil,
		IssuedOn: existing.IssuedOn, Notes: existing.Notes,
	}
	status := existing.Status
	if err := changes.Apply(&input, &status); err != nil {
		return domain.Fine{}, err
	}
	stamp := domain.Timestamp()
	fine, err := scanFine(tx.QueryRowContext(ctx, `UPDATE car_fines
		SET kind = ?, uin = ?, amount_kopecks = ?, discount_amount_kopecks = ?, discount_until = ?, issued_on = ?, status = ?, notes = ?, updated_at = ?,
		    paid_expense_id = CASE WHEN ? = 'paid' THEN paid_expense_id ELSE NULL END
		WHERE car_id = ? AND id = ? RETURNING `+fineColumns,
		input.Kind, input.UIN, input.AmountKopecks, input.DiscountAmountKopecks, input.DiscountUntil, input.IssuedOn,
		status, input.Notes, stamp, status, s.scope.CarID, id), today)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Fine{}, ErrNotFound
	}
	if err != nil {
		return domain.Fine{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Fine{}, err
	}
	return fine, nil
}

func (s *MaintenanceRepo) DeleteFine(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM car_fines WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if count == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

func (s *MaintenanceRepo) PayFine(ctx context.Context, id int64, today string) (domain.Fine, *domain.Expense, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Fine{}, nil, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Fine{}, nil, err
	}
	query := `SELECT ` + fineColumns + ` FROM car_fines WHERE car_id = ? AND id = ?`
	if s.isPG() {
		query += " FOR UPDATE"
	}
	fine, err := scanFine(tx.QueryRowContext(ctx, query, s.scope.CarID, id), today)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Fine{}, nil, ErrNotFound
	}
	if err != nil {
		return domain.Fine{}, nil, err
	}
	if fine.Status == domain.FinePaid {
		var expense *domain.Expense
		if fine.PaidExpenseID != nil {
			existing, findErr := scanExpenseWithCount(tx.QueryRowContext(ctx, `SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e WHERE e.car_id = ? AND e.id = ?`, s.scope.CarID, *fine.PaidExpenseID))
			if findErr == nil {
				expense = &existing
			} else if !errors.Is(findErr, sql.ErrNoRows) {
				return domain.Fine{}, nil, findErr
			}
		}
		if err := tx.Commit(); err != nil {
			return domain.Fine{}, nil, err
		}
		return fine, expense, nil
	}
	if fine.Status == domain.FineDismissed {
		return domain.Fine{}, nil, &domain.ValidationError{Field: "status", Message: "Отменённый штраф нельзя оплатить."}
	}
	discount := domain.FineDiscountFor(fine.AmountKopecks, fine.DiscountAmountKopecks, fine.DiscountUntil, domain.FineUnpaid, today)
	payable := discount.PayableKopecks
	if payable <= 0 {
		payable = fine.AmountKopecks
	}
	currency, err := s.currency(ctx, tx)
	if err != nil {
		return domain.Fine{}, nil, err
	}
	expense := domain.Expense{
		Date: today, Category: domain.Other, Amount: payable, DatePrecision: domain.DateDay,
		Comment: domain.FineExpenseComment(fine, payable), Source: domain.Manual, LedgerCurrency: currency,
	}
	expense, _, err = s.createExpenseWithTemplate(WithActor(ctx, s.parkingActor()), tx, expense, "", nil)
	if err != nil {
		return domain.Fine{}, nil, err
	}
	stamp := domain.Timestamp()
	fine, err = scanFine(tx.QueryRowContext(ctx, `UPDATE car_fines SET status = 'paid', paid_expense_id = ?, updated_at = ?
		WHERE car_id = ? AND id = ? RETURNING `+fineColumns, expense.ID, stamp, s.scope.CarID, id), today)
	if err != nil {
		return domain.Fine{}, nil, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Fine{}, nil, err
	}
	return fine, &expense, nil
}

func (s *MaintenanceRepo) ImportFines(ctx context.Context, inputs []domain.FineInput, today string) (int, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return 0, err
	}
	imported := 0
	for _, input := range inputs {
		if err := input.Normalize(); err != nil {
			return 0, err
		}
		if input.UIN != "" {
			var exists bool
			if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM car_fines WHERE car_id = ? AND uin = ?)`, s.scope.CarID, input.UIN).Scan(&exists); err != nil {
				return 0, err
			}
			if exists {
				continue
			}
		}
		stamp := domain.Timestamp()
		if _, err := tx.ExecContext(ctx, `INSERT INTO car_fines (car_id, kind, uin, amount_kopecks, discount_amount_kopecks, discount_until, issued_on, status, notes, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, 'unpaid', ?, ?, ?)`,
			s.scope.CarID, input.Kind, input.UIN, input.AmountKopecks, input.DiscountAmountKopecks,
			input.DiscountUntil, input.IssuedOn, input.Notes, stamp, stamp); err != nil {
			return 0, err
		}
		imported++
	}
	if err := tx.Commit(); err != nil {
		return 0, err
	}
	return imported, nil
}

func queryTaxProfile(ctx context.Context, db rowQuerier, carID domain.CarID) (domain.TaxProfile, bool, error) {
	var profile domain.TaxProfile
	err := db.QueryRowContext(ctx, `SELECT region_code, horsepower, luxury_coeff, ownership_months, kbm_class, estimated_tax_kopecks, updated_at
		FROM car_tax_profiles WHERE car_id = ?`, carID).
		Scan(&profile.RegionCode, &profile.Horsepower, &profile.LuxuryCoeff, &profile.OwnershipMonths,
			&profile.KBMClass, &profile.EstimatedTaxKopecks, &profile.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.TaxProfile{}, false, nil
	}
	if err != nil {
		return domain.TaxProfile{}, false, err
	}
	profile.Enrich()
	return profile, true, nil
}

func (s *MaintenanceRepo) TaxProfile(ctx context.Context) (domain.TaxProfile, bool, error) {
	return queryTaxProfile(ctx, s.DB, s.scope.CarID)
}

func (s *MaintenanceRepo) SaveTaxProfile(ctx context.Context, input domain.TaxProfileInput) (domain.TaxProfile, error) {
	computed, err := domain.CalculateTaxProfile(input)
	if err != nil {
		return domain.TaxProfile{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.TaxProfile{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.TaxProfile{}, err
	}
	stamp := domain.Timestamp()
	profile, err := scanTaxProfile(tx.QueryRowContext(ctx, `INSERT INTO car_tax_profiles
		(car_id, region_code, horsepower, luxury_coeff, ownership_months, kbm_class, estimated_tax_kopecks, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id) DO UPDATE SET
			region_code = excluded.region_code, horsepower = excluded.horsepower,
			luxury_coeff = excluded.luxury_coeff, ownership_months = excluded.ownership_months,
			kbm_class = excluded.kbm_class, estimated_tax_kopecks = excluded.estimated_tax_kopecks,
			updated_at = excluded.updated_at
		RETURNING region_code, horsepower, luxury_coeff, ownership_months, kbm_class, estimated_tax_kopecks, updated_at`,
		s.scope.CarID, computed.RegionCode, computed.Horsepower, computed.LuxuryCoeff, computed.OwnershipMonths,
		computed.KBMClass, computed.EstimatedTaxKopecks, stamp))
	if err != nil {
		return domain.TaxProfile{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.TaxProfile{}, err
	}
	return profile, nil
}

func scanTaxProfile(row scanner) (domain.TaxProfile, error) {
	var profile domain.TaxProfile
	err := row.Scan(&profile.RegionCode, &profile.Horsepower, &profile.LuxuryCoeff, &profile.OwnershipMonths,
		&profile.KBMClass, &profile.EstimatedTaxKopecks, &profile.UpdatedAt)
	if err != nil {
		return domain.TaxProfile{}, err
	}
	profile.Enrich()
	return profile, nil
}

func queryEstimatedObligations(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string, items []domain.MaintenanceItem, monthlyPlan bool) ([]domain.EstimatedObligation, error) {
	var currency string
	if err := tx.QueryRowContext(ctx, "SELECT currency FROM cars WHERE id = ?", carID).Scan(&currency); err != nil {
		return nil, err
	}
	if domain.LedgerCurrency(currency) != "RUB" {
		return nil, nil
	}
	profile, ok, err := queryTaxProfile(ctx, tx, carID)
	if err != nil || !ok {
		return nil, err
	}
	if monthlyPlan {
		return domain.BuildMonthlyPlanObligations(today, &profile, items), nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT name, recurrence_kind, next_due_date FROM expense_templates WHERE car_id = ?`, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var templates []domain.ExpenseTemplate
	for rows.Next() {
		var template domain.ExpenseTemplate
		if err := rows.Scan(&template.Name, &template.RecurrenceKind, &template.NextDueDate); err != nil {
			return nil, err
		}
		templates = append(templates, template)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return domain.BuildEstimatedObligations(today, &profile, items, templates), nil
}
