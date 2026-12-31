package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"time"

	"checkin/server/internal/domain"
)

func (s *carCore) summaryDB() *sql.DB {
	if s.summaryReaders != nil {
		return s.summaryReaders
	}
	return s.DB
}

func (s *ExpenseRepo) MonthlyExpenses(ctx context.Context, month time.Time) ([]domain.MonthlyExpensePoint, error) {
	const count = domain.MonthlyExpenseMonths
	first := month.AddDate(0, 1-count, 0)
	lastDay := month.AddDate(0, 1, -1)
	rows, err := s.summaryDB().QueryContext(ctx, `
		SELECT substr(entry_date, 1, 7), amount_kopecks, refund_of_expense_id IS NOT NULL
		FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ?`,
		s.scope.CarID, first.Format(time.DateOnly), lastDay.Format(time.DateOnly))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	points := make([]domain.MonthlyExpensePoint, count)
	byMonth := make(map[string]*domain.MonthlyExpensePoint, count)
	var totals [count]big.Int
	for i := range points {
		label := first.AddDate(0, i, 0).Format("2006-01")
		points[i] = domain.MonthlyExpensePoint{Month: label, TotalKopecks: &totals[i]}
		byMonth[label] = &points[i]
	}

	var amount big.Int
	for rows.Next() {
		var label string
		var kopecks int64
		var refund bool
		if err := rows.Scan(&label, &kopecks, &refund); err != nil {
			return nil, fmt.Errorf("scan monthly expenses: %w", err)
		}
		if refund {
			kopecks = -kopecks
		}
		point := byMonth[label]
		point.TotalKopecks.Add(point.TotalKopecks, amount.SetInt64(kopecks))
		point.EntryCount++
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return points, nil
}

// SummaryForPeriod reads a single snapshot. If later analytics fail, a
// non-nil TotalKopecks still represents the complete cash total. The bot can
// keep it on timeout. API handlers must only publish a successful response.
func (s *ExpenseRepo) SummaryForPeriod(ctx context.Context, month string, period domain.SummaryPeriod) (domain.Summary, error) {
	return s.summary(ctx, month, period, time.Now())
}

type summaryDates struct {
	first, last string
}

func monthSummaryDates(month time.Time) summaryDates {
	return summaryDates{month.Format(time.DateOnly), month.AddDate(0, 1, -1).Format(time.DateOnly)}
}

func (s *ExpenseRepo) summary(ctx context.Context, month string, period domain.SummaryPeriod, now time.Time) (domain.Summary, error) { // Expenses, odometer, tracking start, and the maintenance plan share one snapshot.
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Summary{}, err
	}
	defer tx.Rollback()

	return s.summaryInTx(ctx, tx, month, period, now)
}

// MonthlyOverview keeps the five most recent rows and the total on the same snapshot.
func (s *ExpenseRepo) MonthlyOverview(ctx context.Context, month string) (domain.Summary, []domain.Expense, error) {
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Summary{}, nil, err
	}
	defer tx.Rollback()

	now := time.Now()
	summary, err := s.summaryInTx(ctx, tx, month, domain.SummaryMonth, now)
	if err != nil {
		return domain.Summary{}, nil, err
	}
	recent, err := queryExpenses(ctx, tx, s.isPG(), s.scope.CarID, month, 5)
	return summary, recent, err
}

func (s *ExpenseRepo) summaryInTx(ctx context.Context, tx *sql.Tx, month string, period domain.SummaryPeriod, now time.Time) (domain.Summary, error) {
	start, err := domain.ParseMonth(month)
	if err != nil {
		return domain.Summary{}, err
	}
	today := now.Format(time.DateOnly)
	var dates, baseline summaryDates
	availableThrough := today
	switch period {
	case domain.SummaryAll:
		dates.last = today
	case domain.SummaryYear:
		start = time.Date(start.Year(), time.January, 1, 0, 0, 0, 0, time.UTC)
		dates = summaryDates{start.Format(time.DateOnly), min(start.AddDate(1, 0, -1).Format(time.DateOnly), today)}
		baseline = monthSummaryDates(start.AddDate(0, -1, 0))
	case domain.SummaryMonth:
		dates = monthSummaryDates(start)
		baseline = monthSummaryDates(start.AddDate(0, -1, 0))
		availableThrough = "9999-12-31"
	}

	trackingStart, err := queryTrackingStart(ctx, tx, s.scope.CarID, today)
	if err != nil {
		return domain.Summary{}, err
	}
	days := trackingDays(dates, trackingStart, today)
	summary, err := queryExpenseSummary(ctx, tx, s.scope.CarID, dates, today, days)
	if err != nil {
		return domain.Summary{}, err
	}
	summary.Month = month
	if period == domain.SummaryMonth {
		err := tx.QueryRowContext(ctx, `
			SELECT i.created_at FROM bank_months m
			JOIN bank_imports i ON i.car_id = m.car_id AND i.id = m.batch_id
			WHERE m.car_id = ? AND m.month = ? AND i.undone = 0`, s.scope.CarID, month).Scan(&summary.ReconciledAt)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return domain.Summary{}, err
		}
	}
	summary.TrackingStartedOn = trackingStart
	if period == domain.SummaryMonth {
		forecast, err := queryForecast(ctx, tx, s.scope.CarID, today)
		if err != nil {
			return summary, err
		}
		summary.Forecast = &forecast
		if month == today[:7] {
			summary.MonthlyNorm, err = queryMonthlyNorm(ctx, tx, s.isPG(), s.scope.CarID, start, summary)
			if err != nil {
				return summary, err
			}
		}
	}
	summary.AvailableMonths, err = queryAvailableMonths(ctx, tx, s.scope.CarID, availableThrough)
	if err != nil {
		return summary, err
	}
	summary.ServiceVisitCount, err = queryServiceVisitCount(ctx, tx, s.scope.CarID, dates)
	if err != nil {
		return summary, err
	}
	summary.DistanceKm, summary.DistanceCoverage, err = queryDistanceCoverage(ctx, tx, s.scope.CarID, dates, baseline)
	if err != nil {
		return summary, err
	}
	// For closed periods, prefer the same bracketing pair as the completed
	// report when the ordinary in-period readings cover only part of it.
	if period != domain.SummaryAll && dates.last < today && !summary.DistanceCoverage.Complete {
		distance, coverage, err := queryMonthlyDistanceCoverage(ctx, tx, s.scope.CarID, dates)
		if err != nil {
			return summary, err
		}
		if coverage.Complete {
			summary.DistanceKm, summary.DistanceCoverage = distance, coverage
		}
	}
	if summary.DistanceKm != nil {
		summary.CostPerKmKopecks = domain.CostPerUnit(summary.TotalKopecks, *summary.DistanceKm)
	}
	if days > 0 {
		tracked := summaryDates{max(dates.first, *trackingStart), min(dates.last, today)}
		distance := summary.DistanceKm
		if dates.last > today {
			distance, err = queryDistance(ctx, tx, s.scope.CarID, tracked, baseline)
			if err != nil {
				return summary, err
			}
		}
		summary.OwnershipCost, err = queryOwnershipCost(ctx, tx, s.isPG(), s.scope.CarID, tracked, days, distance)
	}
	return summary, err
}

func queryTrackingStart(ctx context.Context, tx *sql.Tx, carID domain.CarID, today string) (*string, error) {
	var started *string
	err := tx.QueryRowContext(ctx, `
		SELECT MIN(day) FROM (
			SELECT MIN(entry_date) AS day FROM expenses WHERE car_id = ? AND entry_date <= ?
			UNION ALL SELECT MIN(recorded_date) FROM odometer_readings WHERE car_id = ? AND recorded_date <= ?
			UNION ALL SELECT MIN(done_date) FROM service_logs WHERE car_id = ? AND done_date <= ?
		)`, carID, today, carID, today, carID, today).Scan(&started)
	return started, err
}

func trackingDays(dates summaryDates, trackingStart *string, today string) int64 {
	if trackingStart == nil {
		return 0
	}
	first := max(dates.first, *trackingStart)
	last := min(dates.last, today)
	if first > last {
		return 0
	}
	start, _ := time.Parse(time.DateOnly, first)
	end, _ := time.Parse(time.DateOnly, last)
	return (end.Unix()-start.Unix())/86400 + 1
}

func queryAvailableMonths(ctx context.Context, tx *sql.Tx, carID domain.CarID, through string) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `
		-- Seek directly to the previous populated month via expenses_date_idx.
		WITH RECURSIVE months(month) AS (
			SELECT substr(MAX(entry_date), 1, 7) FROM expenses WHERE car_id = ?1 AND entry_date <= ?2
			UNION ALL
			SELECT (SELECT substr(MAX(entry_date), 1, 7) FROM expenses
				WHERE car_id = ?1 AND entry_date < months.month)
			FROM months WHERE month IS NOT NULL
		)
		SELECT month FROM months WHERE month IS NOT NULL ORDER BY month DESC`, carID, through)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	months := make([]string, 0)
	for rows.Next() {
		var month string
		if err := rows.Scan(&month); err != nil {
			return nil, err
		}
		months = append(months, month)
	}
	return months, rows.Err()
}

func queryServiceVisitCount(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates) (int64, error) {
	var count int64
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM (
			SELECT done_date
			FROM service_logs
			WHERE car_id = ? AND kind IN (?, ?) AND done_date BETWEEN ? AND ?
			UNION
			SELECT e.entry_date
			FROM expenses e
			WHERE e.car_id = ? AND e.category = ? AND e.entry_date BETWEEN ? AND ?
				AND e.refund_of_expense_id IS NULL
				AND NOT EXISTS (
					SELECT 1 FROM service_logs sl
					WHERE sl.car_id = e.car_id AND sl.expense_id = e.id
				)
				AND NOT EXISTS (
					SELECT 1 FROM service_payment_links p
					WHERE p.car_id = e.car_id AND p.expense_id = e.id
				)
				AND NOT EXISTS (
					SELECT 1 FROM supplies s
					WHERE s.car_id = e.car_id AND s.expense_id = e.id
				)
				AND NOT EXISTS (
					SELECT 1 FROM tire_sets t
					WHERE t.car_id = e.car_id AND t.purchase_expense_id = e.id
				)
		)`,
		carID, domain.LogService, domain.LogRepair, dates.first, dates.last,
		carID, domain.Service, dates.first, dates.last,
	).Scan(&count)
	if err != nil {
		return 0, fmt.Errorf("query service visit count: %w", err)
	}
	return count, nil
}

func queryDistance(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates, baseline summaryDates) (*int64, error) {
	distance, _, err := queryDistanceCoverage(ctx, tx, carID, dates, baseline)
	return distance, err
}

func queryDistanceCoverage(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates, baseline summaryDates) (*int64, domain.PeriodCoverage, error) {
	var coverage domain.PeriodCoverage
	endKm, endDate, ok, err := querySummaryOdometerReading(ctx, tx, carID, dates, true)
	if err != nil || !ok {
		return nil, coverage, err
	}
	coverage.ToDate = endDate

	var startKm int64
	var startDate string
	var startOK bool
	if baseline.first != "" {
		startKm, startDate, startOK, err = querySummaryOdometerReading(ctx, tx, carID, baseline, true)
		if err != nil {
			return nil, coverage, err
		}
	}
	if baseline.first == "" || !startOK {
		startKm, startDate, startOK, err = querySummaryOdometerReading(ctx, tx, carID, dates, false)
		if err != nil {
			return nil, coverage, err
		}
	}
	if startOK {
		coverage.FromDate = startDate
	}
	if !startOK || endKm <= startKm {
		return nil, coverage, nil
	}
	// Report coverage for the actual pair that produced DistanceKm, including
	// the prior-month baseline. A larger gap cannot stand in for the boundary.
	coverage.Complete = dates.first != "" && startDate >= domain.AddCalendarDays(dates.first, -7) &&
		startDate <= dates.first && endDate >= dates.last && endDate <= domain.AddCalendarDays(dates.last, 7)
	delta := endKm - startKm
	return &delta, coverage, nil
}

func querySummaryOdometer(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates, latest bool) (int64, bool, error) {
	km, _, ok, err := querySummaryOdometerReading(ctx, tx, carID, dates, latest)
	return km, ok, err
}

func querySummaryOdometerReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates, latest bool) (int64, string, bool, error) {
	order := "ASC"
	if latest {
		order = "DESC"
	}
	query := fmt.Sprintf(`
		SELECT odometer_km, recorded_date
		FROM odometer_readings
		WHERE car_id = ? AND recorded_date BETWEEN ? AND ?
		ORDER BY recorded_date %s, odometer_km %s, id %s
		LIMIT 1`, order, order, order)

	var km int64
	var recorded string
	err := tx.QueryRowContext(ctx, query, carID, dates.first, dates.last).Scan(&km, &recorded)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, "", false, nil
	}
	if err != nil {
		return 0, "", false, fmt.Errorf("query summary odometer: %w", err)
	}
	return km, recorded, true, nil
}

func queryExpenseSummary(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates, today string, days int64) (domain.Summary, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT category, amount_kopecks, liters_ml, entry_date > ?, refund_of_expense_id IS NOT NULL
		FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ?`, today, carID, dates.first, dates.last)
	if err != nil {
		return domain.Summary{}, err
	}
	defer rows.Close()
	return summarizeExpenses(rows, days)
}

func summarizeExpenses(rows *sql.Rows, days int64) (domain.Summary, error) {
	summary := domain.Summary{
		TotalKopecks: new(big.Int),
		ByCategory:   make([]domain.CategorySummary, 0),
	}
	categories := make(map[domain.Category]*domain.CategorySummary)

	var amount, totalML, futureKopecks big.Int
	for rows.Next() {
		var category domain.Category
		var kopecks int64
		var ml *int64
		var future, refund bool
		if err := rows.Scan(&category, &kopecks, &ml, &future, &refund); err != nil {
			return domain.Summary{}, fmt.Errorf("scan summary: %w", err)
		}
		if refund {
			kopecks = -kopecks
		}

		bucket := categories[category]
		if bucket == nil {
			bucket = &domain.CategorySummary{Category: category, TotalKopecks: new(big.Int)}
			categories[category] = bucket
		}
		amount.SetInt64(kopecks)
		bucket.TotalKopecks.Add(bucket.TotalKopecks, &amount)
		bucket.Count++
		summary.TotalKopecks.Add(summary.TotalKopecks, &amount)
		if future && days > 0 {
			futureKopecks.Add(&futureKopecks, &amount)
		}
		summary.EntryCount++
		if category == domain.Fuel && !refund {
			summary.FuelCount++
			if ml != nil {
				totalML.Add(&totalML, amount.SetInt64(*ml))
			}
		}
	}
	if err := rows.Err(); err != nil {
		return domain.Summary{}, err
	}
	if days > 0 {
		summary.CostPerDayKopecks = domain.CostPerUnit(futureKopecks.Sub(summary.TotalKopecks, &futureKopecks), days)
	}
	summary.TotalLiters, _ = new(big.Rat).SetFrac(&totalML, big.NewInt(1000)).Float64()
	for _, bucket := range categories {
		bucket.SharePercent = domain.SharePercent(bucket.TotalKopecks, summary.TotalKopecks)
		summary.ByCategory = append(summary.ByCategory, *bucket)
	}
	sort.Slice(summary.ByCategory, func(i, j int) bool {
		a, b := summary.ByCategory[i], summary.ByCategory[j]
		if cmp := a.TotalKopecks.Cmp(b.TotalKopecks); cmp != 0 {
			return cmp > 0
		}
		return a.Category < b.Category
	})
	return summary, nil
}
