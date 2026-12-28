package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/domain"
)

const valuationColumns = `id, valued_on, amount_kopecks, source, note, created_at`

func scanValuation(row scanner) (domain.CarValuation, error) {
	var v domain.CarValuation
	err := row.Scan(&v.ID, &v.ValuedOn, &v.AmountKopecks, &v.Source, &v.Note, &v.CreatedAt)
	return v, err
}

func queryValuations(ctx context.Context, db rowsQuerier, carID domain.CarID) ([]domain.CarValuation, error) {
	return queryItems(ctx, db, scanValuation, `
		SELECT `+valuationColumns+` FROM car_valuations
		WHERE car_id = ? ORDER BY valued_on DESC, id DESC`, carID)
}

func queryOperatingExpensesKopecks(ctx context.Context, tx *sql.Tx, carID domain.CarID) (int64, error) {
	var total int64
	err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(CASE WHEN refund_of_expense_id IS NOT NULL THEN -amount_kopecks ELSE amount_kopecks END), 0)
		FROM expenses WHERE car_id = ?`, carID).Scan(&total)
	return total, err
}

// CarValuations returns the valuation history and the derived depreciation/TCO
// summary for this car. Missing purchase price or valuation leaves the derived
// fields null rather than fabricating zeroes.
func (s *CarRepo) CarValuations(ctx context.Context) (domain.ValuationsResponse, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ValuationsResponse{}, err
	}
	defer tx.Rollback()
	items, err := queryValuations(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.ValuationsResponse{}, err
	}
	if items == nil {
		items = []domain.CarValuation{}
	}
	var purchaseDate string
	var purchasePrice sql.NullInt64
	var initialOdometer sql.NullInt64
	var currentOdometer int64
	err = tx.QueryRowContext(ctx, `
		SELECT ownership_purchase_date, ownership_purchase_price_kopecks,
		       ownership_initial_odometer_km, odometer_km
		FROM cars WHERE id = ?`, s.scope.CarID).
		Scan(&purchaseDate, &purchasePrice, &initialOdometer, &currentOdometer)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.ValuationsResponse{}, ErrNotFound
	}
	if err != nil {
		return domain.ValuationsResponse{}, err
	}
	operating, err := queryOperatingExpensesKopecks(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.ValuationsResponse{}, err
	}
	input := domain.DepreciationInput{
		PurchaseDate:          purchaseDate,
		CurrentOdometerKm:     currentOdometer,
		Valuations:            items,
		OperatingCostsKopecks: operating,
	}
	if purchasePrice.Valid {
		price := purchasePrice.Int64
		input.PurchasePriceKopecks = &price
	}
	if initialOdometer.Valid {
		initial := initialOdometer.Int64
		input.InitialOdometerKm = &initial
	}
	summary := domain.ComputeDepreciation(input)
	if err := tx.Commit(); err != nil {
		return domain.ValuationsResponse{}, err
	}
	return domain.ValuationsResponse{Items: items, Summary: summary}, nil
}

func (s *CarRepo) SaveValuation(ctx context.Context, input domain.ValuationInput) (domain.CarValuation, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.CarValuation{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.CarValuation{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.CarValuation{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.CarValuation{}, err
	}
	createdAt := domain.Timestamp()
	v := domain.CarValuation{
		ValuedOn:      input.ValuedOn,
		AmountKopecks: input.AmountKopecks,
		Source:        input.Source,
		Note:          input.Note,
		CreatedAt:     createdAt,
	}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO car_valuations (car_id, valued_on, amount_kopecks, source, note, created_at)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
		s.scope.CarID, v.ValuedOn, v.AmountKopecks, v.Source, v.Note, v.CreatedAt).Scan(&v.ID)
	if err != nil {
		return domain.CarValuation{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.CarValuation{}, err
	}
	return v, nil
}

func (s *CarRepo) DeleteValuation(ctx context.Context, id int64) error {
	if err := s.requireOwner(ctx); err != nil {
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
	res, err := tx.ExecContext(ctx, `DELETE FROM car_valuations WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return ErrNotFound
	}
	return tx.Commit()
}

const financingColumns = `car_id, kind, principal_kopecks, annual_rate_bps, term_months,
	start_date, schedule_type, extra_payments_json, updated_at`

func (s *CarRepo) Financing(ctx context.Context) (*domain.Financing, error) {
	var kind domain.FinancingKind
	var scheduleType domain.AmortizationScheduleType
	var principal, rate int64
	var term int
	var startDate, extrasRaw, updatedAt string
	var carID int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT `+financingColumns+` FROM car_financing WHERE car_id = ?`, s.scope.CarID).
		Scan(&carID, &kind, &principal, &rate, &term, &startDate, &scheduleType, &extrasRaw, &updatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	extras := []domain.FinancingExtraPayment{}
	if extrasRaw != "" {
		if err := json.Unmarshal([]byte(extrasRaw), &extras); err != nil {
			return nil, err
		}
		if extras == nil {
			extras = []domain.FinancingExtraPayment{}
		}
	}
	return &domain.Financing{
		FinancingInput: domain.FinancingInput{
			Kind:             kind,
			PrincipalKopecks: principal,
			AnnualRateBps:    rate,
			TermMonths:       term,
			StartDate:        startDate,
			ScheduleType:     scheduleType,
			ExtraPayments:    extras,
		},
		UpdatedAt: updatedAt,
	}, nil
}

func (s *CarRepo) SaveFinancing(ctx context.Context, input domain.FinancingInput) (domain.Financing, error) {
	if err := s.requireOwner(ctx); err != nil {
		return domain.Financing{}, err
	}
	if err := input.Normalize(); err != nil {
		return domain.Financing{}, err
	}
	rawExtras, err := json.Marshal(input.ExtraPayments)
	if err != nil {
		return domain.Financing{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Financing{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Financing{}, err
	}
	updatedAt := domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		INSERT INTO car_financing (car_id, kind, principal_kopecks, annual_rate_bps, term_months,
			start_date, schedule_type, extra_payments_json, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(car_id) DO UPDATE SET
			kind = excluded.kind,
			principal_kopecks = excluded.principal_kopecks,
			annual_rate_bps = excluded.annual_rate_bps,
			term_months = excluded.term_months,
			start_date = excluded.start_date,
			schedule_type = excluded.schedule_type,
			extra_payments_json = excluded.extra_payments_json,
			updated_at = excluded.updated_at`,
		s.scope.CarID, input.Kind, input.PrincipalKopecks, input.AnnualRateBps, input.TermMonths,
		input.StartDate, input.ScheduleType, string(rawExtras), updatedAt)
	if err != nil {
		return domain.Financing{}, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Financing{}, err
	}
	return domain.Financing{FinancingInput: input, UpdatedAt: updatedAt}, nil
}

func (s *CarRepo) DeleteFinancing(ctx context.Context) error {
	if err := s.requireOwner(ctx); err != nil {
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
	if _, err := tx.ExecContext(ctx, `DELETE FROM car_financing WHERE car_id = ?`, s.scope.CarID); err != nil {
		return err
	}
	return tx.Commit()
}
