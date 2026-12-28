package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type FleetExportFilter struct {
	From  string
	To    string
	CarID *domain.CarID
}

func (s *GarageRepo) FleetProfile(ctx context.Context, userID domain.UserID) (domain.FleetProfile, error) {
	var profile domain.FleetProfile
	var enabled int
	err := s.DB.QueryRowContext(ctx, `
		SELECT enabled, base_currency, company_name, tax_id, updated_at
		FROM fleet_profiles WHERE user_id = ?`, userID).
		Scan(&enabled, &profile.BaseCurrency, &profile.CompanyName, &profile.TaxID, &profile.UpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.FleetProfile{BaseCurrency: "RUB"}, nil
	}
	if err != nil {
		return domain.FleetProfile{}, err
	}
	profile.Enabled = enabled != 0
	profile.BaseCurrency = domain.LedgerCurrency(profile.BaseCurrency)
	return profile, nil
}

func (s *AccountRepo) SaveFleetProfile(ctx context.Context, userID domain.UserID, input domain.FleetProfileInput) (domain.FleetProfile, error) {
	if err := input.Normalize(); err != nil {
		return domain.FleetProfile{}, err
	}
	var profile domain.FleetProfile
	var enabled int
	enabledValue := 0
	if input.Enabled {
		enabledValue = 1
	}
	err := s.DB.QueryRowContext(ctx, `
		INSERT INTO fleet_profiles (user_id, enabled, base_currency, company_name, tax_id, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (user_id) DO UPDATE SET
			enabled = excluded.enabled,
			base_currency = excluded.base_currency,
			company_name = excluded.company_name,
			tax_id = excluded.tax_id,
			updated_at = excluded.updated_at
		RETURNING enabled, base_currency, company_name, tax_id, updated_at`,
		userID, enabledValue, input.BaseCurrency, input.CompanyName, input.TaxID, domain.Timestamp()).
		Scan(&enabled, &profile.BaseCurrency, &profile.CompanyName, &profile.TaxID, &profile.UpdatedAt)
	if err != nil {
		return domain.FleetProfile{}, err
	}
	profile.Enabled = enabled != 0
	profile.BaseCurrency = domain.LedgerCurrency(profile.BaseCurrency)
	return profile, nil
}

func (s *GarageRepo) FleetOverview(ctx context.Context, userID domain.UserID, now time.Time) (domain.FleetOverview, error) {
	if now.IsZero() {
		now = time.Now()
	}
	today := now.Format(time.DateOnly)
	profile, err := s.FleetProfile(ctx, userID)
	if err != nil {
		return domain.FleetOverview{}, err
	}
	cars, err := s.Cars(ctx, userID)
	if err != nil {
		return domain.FleetOverview{}, err
	}
	readDB := s.DB
	if s.summaryReaders != nil {
		readDB = s.summaryReaders
	}
	tx, err := readDB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.FleetOverview{}, err
	}
	defer tx.Rollback()

	snapshots := make([]domain.FleetCarSnapshot, 0, len(cars))
	for _, car := range cars {
		if car.ArchivedAt != nil {
			continue
		}
		snapshot, err := loadFleetCarSnapshot(ctx, tx, car, today)
		if err != nil {
			return domain.FleetOverview{}, err
		}
		snapshots = append(snapshots, snapshot)
	}
	return domain.BuildFleetOverview(domain.FleetOverviewInput{
		AsOf:    today,
		Profile: profile,
		Cars:    snapshots,
	}), nil
}

func loadFleetCarSnapshot(ctx context.Context, tx *sql.Tx, option domain.CarOption, today string) (domain.FleetCarSnapshot, error) {
	snapshot := domain.FleetCarSnapshot{
		ID:         option.ID,
		Name:       option.Name,
		AccessRole: option.AccessRole,
	}
	if err := tx.QueryRowContext(ctx, `SELECT odometer_km, currency FROM cars WHERE id = ?`, option.ID).
		Scan(&snapshot.OdometerKm, &snapshot.Currency); err != nil {
		return snapshot, err
	}
	snapshot.Currency = domain.LedgerCurrency(snapshot.Currency)

	maintenanceRows, err := tx.QueryContext(ctx, `
		SELECT id, kind, title, due_date, due_odometer_km, interval_months, interval_km,
		       remind_days_before, remind_km_before
		FROM maintenance_items WHERE car_id = ? ORDER BY id`, option.ID)
	if err != nil {
		return snapshot, err
	}
	defer maintenanceRows.Close()
	for maintenanceRows.Next() {
		var item domain.MaintenanceItem
		if err := maintenanceRows.Scan(
			&item.ID, &item.Kind, &item.Title, &item.DueDate, &item.DueOdometerKm,
			&item.IntervalMonths, &item.IntervalKm, &item.RemindDaysBefore, &item.RemindKmBefore,
		); err != nil {
			return snapshot, err
		}
		snapshot.Maintenance = append(snapshot.Maintenance, item)
	}
	if err := maintenanceRows.Err(); err != nil {
		return snapshot, err
	}

	snapshot.Insurance, err = queryInsurancePolicies(ctx, tx, option.ID)
	if err != nil {
		return snapshot, err
	}

	expenseRows, err := tx.QueryContext(ctx, `
		SELECT category, amount_kopecks, refund_of_expense_id IS NOT NULL
		FROM expenses WHERE car_id = ?`, option.ID)
	if err != nil {
		return snapshot, err
	}
	defer expenseRows.Close()
	for expenseRows.Next() {
		var category domain.Category
		var amount int64
		var refund bool
		if err := expenseRows.Scan(&category, &amount, &refund); err != nil {
			return snapshot, err
		}
		if refund {
			amount = -amount
		}
		snapshot.Expenses = append(snapshot.Expenses, domain.FleetExpenseAmount{
			Category: category,
			Amount:   domain.Kopecks(amount),
		})
	}
	if err := expenseRows.Err(); err != nil {
		return snapshot, err
	}

	trackingStart, err := queryTrackingStart(ctx, tx, option.ID, today)
	if err != nil {
		return snapshot, err
	}
	if trackingStart != nil {
		distance, err := queryDistance(ctx, tx, option.ID, summaryDates{*trackingStart, today}, summaryDates{})
		if err != nil {
			return snapshot, err
		}
		if distance != nil && *distance > 0 {
			snapshot.DistanceKm = *distance
		}
	}
	return snapshot, nil
}

func (s *GarageRepo) FleetExpensesForExport(ctx context.Context, userID domain.UserID, filter FleetExportFilter) ([]domain.FleetExportRow, error) {
	cars, err := s.Cars(ctx, userID)
	if err != nil {
		return nil, err
	}
	active := make(map[domain.CarID]domain.CarOption, len(cars))
	ids := make([]domain.CarID, 0, len(cars))
	for _, car := range cars {
		if car.ArchivedAt != nil {
			continue
		}
		active[car.ID] = car
		ids = append(ids, car.ID)
	}
	if filter.CarID != nil {
		if _, ok := active[*filter.CarID]; !ok {
			return nil, ErrNotFound
		}
		ids = []domain.CarID{*filter.CarID}
	}
	rows := make([]domain.FleetExportRow, 0)
	if len(ids) == 0 {
		return rows, nil
	}

	placeholders := make([]string, len(ids))
	args := make([]any, 0, len(ids)+2)
	for i, id := range ids {
		placeholders[i] = "?"
		args = append(args, id)
	}
	where := []string{"e.car_id IN (" + strings.Join(placeholders, ",") + ")"}
	if filter.From != "" {
		where = append(where, "e.entry_date >= ?")
		args = append(args, filter.From)
	}
	if filter.To != "" {
		where = append(where, "e.entry_date <= ?")
		args = append(args, filter.To)
	}
	query := `
		SELECT e.car_id, c.name, c.currency, e.entry_date, e.date_precision, e.category,
		       e.subcategory, e.amount_kopecks, e.liters_ml, e.odometer_km, e.comment,
		       e.source, e.refund_of_expense_id, e.external_transaction_id
		FROM expenses e
		JOIN cars c ON c.id = e.car_id
		WHERE ` + strings.Join(where, " AND ") + `
		ORDER BY e.entry_date, e.car_id, e.id`
	result, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer result.Close()
	for result.Next() {
		var row domain.FleetExportRow
		if err := result.Scan(
			&row.CarID, &row.CarName, &row.Currency, &row.Date, &row.DatePrecision, &row.Category,
			&row.Subcategory, &row.Amount, &row.LitersML, &row.OdometerKm, &row.Comment,
			&row.Source, &row.RefundOfExpenseID, &row.ExternalTransactionID,
		); err != nil {
			return nil, err
		}
		row.Currency = domain.LedgerCurrency(row.Currency)
		rows = append(rows, row)
	}
	return rows, result.Err()
}
