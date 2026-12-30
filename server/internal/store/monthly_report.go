package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"math/big"
	"time"

	"checkin/server/internal/domain"
)

type MonthlyReport struct {
	Month            time.Time                   `json:"-"`
	CarName          string                      `json:"carName"`
	TelegramID       int64                       `json:"-"`
	Current          domain.PeriodTotals         `json:"current"`
	Previous         domain.PeriodTotals         `json:"previous"`
	CategoryChanges  []domain.CategoryComparison `json:"categoryChanges"`
	DistanceKm       *int64                      `json:"distanceKm"`
	DistanceCoverage domain.PeriodCoverage       `json:"distanceCoverage"`
	Fuel             domain.MonthlyFuel          `json:"fuel"`
	Largest          []domain.MonthlyExpenseItem `json:"largest"`
	Forecast         domain.Forecast             `json:"forecast"`
	Plan             domain.MonthlyPlan          `json:"plan"`
	Norm             *domain.MonthlyNorm         `json:"norm,omitempty"`
	claimedAt        int64
}

func (s *ReminderRepo) ClaimMonthlyReport(ctx context.Context, now time.Time) (*MonthlyReport, error) {
	month := time.Date(now.Year(), now.Month()-1, 1, 0, 0, 0, 0, now.Location())
	report := &MonthlyReport{Month: month, claimedAt: now.Unix()}
	staleBefore := now.Add(-time.Minute).Unix()
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	carID := s.scope.CarID
	err = tx.QueryRowContext(ctx, `
		SELECT c.name, u.telegram_id FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ? AND c.user_id = ? AND c.archived_at IS NULL
		AND u.telegram_id IS NOT NULL AND u.notify_monthly_report = 1
		AND u.notify_monthly_report_explicit = 1
		AND NOT EXISTS (
			SELECT 1 FROM monthly_report_deliveries WHERE car_id = c.id AND report_month = ?
			AND (telegram_message_id IS NOT NULL OR claimed_at > ?)
		)`, carID, s.scope.UserID, month.Format("2006-01"), staleBefore).
		Scan(&report.CarName, &report.TelegramID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

	built, err := buildMonthlyReport(ctx, tx, carID, month, now, report.CarName)
	if err != nil {
		return nil, err
	}
	built.TelegramID = report.TelegramID
	built.claimedAt = report.claimedAt
	report = built
	// Unpriced reminders alone should not trigger another, empty financial report.
	if report.Current.EntryCount == 0 && report.Previous.EntryCount == 0 && report.DistanceKm == nil && report.Forecast.MonthlyReserveKopecks.Sign() == 0 && len(report.Plan.Items) == 0 {
		return nil, nil
	}

	next := month.AddDate(0, 1, 0)
	report.Norm, err = queryMonthlyNorm(ctx, tx, s.isPG(), carID, next, domain.Summary{
		Month: next.Format("2006-01"), Forecast: &report.Forecast,
	})
	if err != nil {
		return nil, err
	}

	// Another worker can claim the month after the check above, so the write repeats it.
	result, err := tx.ExecContext(ctx, `
		INSERT INTO monthly_report_deliveries (car_id, report_month, claimed_at) VALUES (?, ?, ?)
		ON CONFLICT (car_id, report_month) DO UPDATE SET claimed_at = excluded.claimed_at
		WHERE monthly_report_deliveries.telegram_message_id IS NULL
		  AND monthly_report_deliveries.claimed_at <= ?`,
		carID, month.Format("2006-01"), report.claimedAt, staleBefore)
	if err != nil {
		return nil, err
	}
	if claimed, err := result.RowsAffected(); err != nil || claimed == 0 {
		return nil, err
	}
	return report, tx.Commit()
}

func (s *ReminderRepo) FinishMonthlyReport(ctx context.Context, report *MonthlyReport, messageID *int64) error {
	const claim = " WHERE car_id = ? AND report_month = ? AND claimed_at = ? AND telegram_message_id IS NULL"
	month := report.Month.Format("2006-01")
	if messageID == nil {
		_, err := s.DB.ExecContext(ctx, "DELETE FROM monthly_report_deliveries"+claim, s.scope.CarID, month, report.claimedAt)
		return err
	}
	_, err := s.DB.ExecContext(ctx, "UPDATE monthly_report_deliveries SET telegram_message_id = ?"+claim,
		*messageID, s.scope.CarID, month, report.claimedAt)
	return err
}

// MonthlyReport builds one month's report on demand for the web report view.
func (s *ExpenseRepo) MonthlyReport(ctx context.Context, month, now time.Time) (*MonthlyReport, error) {
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var carName string
	if err := tx.QueryRowContext(ctx, "SELECT name FROM cars WHERE id = ?", s.scope.CarID).Scan(&carName); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	report, err := buildMonthlyReport(ctx, tx, s.scope.CarID, month, now, carName)
	if err != nil {
		return nil, err
	}
	if isLatestReportMonth(month, now) {
		next := month.AddDate(0, 1, 0)
		report.Norm, err = queryMonthlyNorm(ctx, tx, s.isPG(), s.scope.CarID, next, domain.Summary{
			Month: next.Format("2006-01"), Forecast: &report.Forecast,
		})
		if err != nil {
			return nil, err
		}
	}
	return report, nil
}

// MonthlyReportHistory returns the twelve months ending with through.
func (s *ExpenseRepo) MonthlyReportHistory(ctx context.Context, through time.Time) ([]domain.MonthlyReportHistoryEntry, error) {
	points, err := s.MonthlyExpenses(ctx, through)
	if err != nil {
		return nil, err
	}
	if len(points) == 0 {
		return []domain.MonthlyReportHistoryEntry{}, nil
	}
	first, last := points[0].Month, points[len(points)-1].Month
	rows, err := s.DB.QueryContext(ctx, `
		SELECT report_month FROM monthly_report_deliveries
		WHERE car_id = ? AND report_month BETWEEN ? AND ? AND telegram_message_id IS NOT NULL`,
		s.scope.CarID, first, last)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	sent := make(map[string]bool)
	for rows.Next() {
		var month string
		if err := rows.Scan(&month); err != nil {
			return nil, err
		}
		sent[month] = true
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	history := make([]domain.MonthlyReportHistoryEntry, len(points))
	for i, point := range points {
		history[i] = domain.MonthlyReportHistoryEntry{
			Month: point.Month, TotalKopecks: point.TotalKopecks,
			EntryCount: point.EntryCount, Sent: sent[point.Month],
		}
	}
	return history, nil
}

func buildMonthlyReport(ctx context.Context, tx *sql.Tx, carID domain.CarID, month, now time.Time, carName string) (*MonthlyReport, error) {
	report := &MonthlyReport{Month: month, CarName: carName}
	dates := monthSummaryDates(month)
	baseline := monthSummaryDates(month.AddDate(0, -1, 0))
	current, err := queryPeriodBucket(ctx, tx, carID, dates.first, dates.last, nil)
	if err != nil {
		return nil, err
	}
	previous, err := queryPeriodBucket(ctx, tx, carID, baseline.first, baseline.last, nil)
	if err != nil {
		return nil, err
	}
	report.Current, report.Previous = current.totals, previous.totals
	report.CategoryChanges = comparePeriodCategories(current, previous)
	report.DistanceKm, report.DistanceCoverage, err = queryMonthlyDistanceCoverage(ctx, tx, carID, dates)
	if err != nil {
		return nil, err
	}
	report.Fuel, err = queryMonthlyFuel(ctx, tx, carID, dates, report.Current)
	if err != nil {
		return nil, err
	}
	report.Largest, err = queryLargestExpenses(ctx, tx, carID, dates)
	if err != nil {
		return nil, err
	}
	today := now.Format(time.DateOnly)
	if !isLatestReportMonth(month, now) {
		report.Forecast = emptyMonthlyForecast(today)
		report.Plan = emptyMonthlyPlan(today)
		return report, nil
	}
	report.Forecast, err = queryForecast(ctx, tx, carID, today)
	if err != nil {
		return nil, err
	}
	report.Plan, err = queryMonthlyPlan(ctx, tx, carID, today)
	if err != nil {
		return nil, err
	}
	return report, nil
}

func queryMonthlyFuel(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates, totals domain.PeriodTotals) (domain.MonthlyFuel, error) {
	fuel := domain.MonthlyFuel{FillCount: totals.FuelCount, TotalLiters: totals.TotalLiters}
	if err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM expenses
		WHERE car_id = ? AND category = 'fuel' AND refund_of_expense_id IS NULL
		  AND entry_date BETWEEN ? AND ? AND liters_ml IS NULL`,
		carID, dates.first, dates.last).Scan(&fuel.MissingVolumeCount); err != nil {
		return fuel, err
	}
	rows, err := tx.QueryContext(ctx, fuelFills+`
		AND entry_date <= ? AND entry_date >= COALESCE((
			SELECT entry_date FROM expenses WHERE car_id = ? AND category = 'fuel'
				AND is_full_tank = 1 AND tank_status = 'full' AND refund_of_expense_id IS NULL AND entry_date < ?
			ORDER BY entry_date DESC, id DESC LIMIT 1
		), ?)
		ORDER BY entry_date, id`, carID, dates.last, carID, dates.first, dates.first)
	if err != nil {
		return fuel, err
	}
	var rates []float64
	err = scanFuelFills(rows, func(fill fuelFill, rate *float64, point bool) {
		if point && rate != nil && fill.date >= dates.first && fill.date <= dates.last {
			rates = append(rates, *rate)
		}
	})
	if err != nil {
		return fuel, err
	}
	fuel.ConsumptionIntervals = len(rates)
	if len(rates) > 0 {
		var totalTenths float64
		for _, rate := range rates {
			totalTenths += math.Round(rate * 10)
		}
		avg := math.Round(totalTenths/float64(len(rates))) / 10
		fuel.ConsumptionLitersPer100Km = &avg
	}
	return fuel, nil
}

func queryLargestExpenses(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates) ([]domain.MonthlyExpenseItem, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, entry_date, category, amount_kopecks, comment
		FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ? AND refund_of_expense_id IS NULL
		ORDER BY amount_kopecks DESC, entry_date DESC, id DESC LIMIT 5`,
		carID, dates.first, dates.last)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.MonthlyExpenseItem, 0)
	for rows.Next() {
		var item domain.MonthlyExpenseItem
		var amount int64
		if err := rows.Scan(&item.ExpenseID, &item.Date, &item.Category, &amount, &item.Comment); err != nil {
			return nil, err
		}
		item.AmountKopecks = domain.Kopecks(amount)
		items = append(items, item)
	}
	return items, rows.Err()
}

func isLatestReportMonth(month, now time.Time) bool {
	latest := time.Date(now.Year(), now.Month()-1, 1, 0, 0, 0, 0, time.UTC)
	return month.Year() == latest.Year() && month.Month() == latest.Month()
}

func emptyMonthlyForecast(today string) domain.Forecast {
	return domain.Forecast{
		AsOf: today, Entries: []domain.ForecastEntry{}, TotalKopecks: new(big.Int),
		MonthlyReserveKopecks: new(big.Int), MissingTarget: []string{}, Unscheduled: []string{},
		CalendarOnly: []string{},
	}
}

func emptyMonthlyPlan(today string) domain.MonthlyPlan {
	return domain.MonthlyPlan{
		AsOf: today, Items: []domain.MonthlyPlanItem{}, KnownKopecks: new(big.Int),
	}
}

// queryMonthlyDistanceCoverage measures the month only when odometer readings
// bracket its boundaries. Readings up to a week before the start and a week
// after the end count as boundary coverage; middle-of-month pairs are shown as
// partial coverage and must not produce a cost per kilometre.
func queryMonthlyDistanceCoverage(ctx context.Context, tx *sql.Tx, carID domain.CarID, dates summaryDates) (*int64, domain.PeriodCoverage, error) {
	var coverage domain.PeriodCoverage
	startWindow := summaryDates{domain.AddCalendarDays(dates.first, -7), dates.first}
	startKm, startDate, startOK, err := querySummaryOdometerReading(ctx, tx, carID, startWindow, true)
	if err != nil {
		return nil, coverage, err
	}
	startBoundary := startOK
	if !startOK {
		startKm, startDate, startOK, err = querySummaryOdometerReading(ctx, tx, carID, dates, false)
		if err != nil {
			return nil, coverage, err
		}
	}
	endWindow := summaryDates{dates.last, domain.AddCalendarDays(dates.last, 7)}
	endKm, endDate, endOK, err := querySummaryOdometerReading(ctx, tx, carID, endWindow, false)
	if err != nil {
		return nil, coverage, err
	}
	endBoundary := endOK
	if !endOK {
		endKm, endDate, endOK, err = querySummaryOdometerReading(ctx, tx, carID, dates, true)
		if err != nil {
			return nil, coverage, err
		}
	}
	if startOK {
		coverage.FromDate = startDate
	}
	if endOK {
		coverage.ToDate = endDate
	}
	if !startOK || !endOK || endKm <= startKm {
		return nil, coverage, nil
	}
	coverage.Complete = startBoundary && endBoundary
	delta := endKm - startKm
	return &delta, coverage, nil
}
