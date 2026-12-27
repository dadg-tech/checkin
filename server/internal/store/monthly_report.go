package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

type MonthlyReport struct {
	Month           time.Time
	CarName         string
	TelegramID      int64
	Current         domain.PeriodTotals
	Previous        domain.PeriodTotals
	CategoryChanges []domain.CategoryComparison
	DistanceKm      *int64
	Forecast        domain.Forecast
	Plan            domain.MonthlyPlan
	Norm            *domain.MonthlyNorm
	claimedAt       int64
}

func (s *ReminderRepo) ClaimMonthlyReport(ctx context.Context, now time.Time) (*MonthlyReport, error) {
	month := time.Date(now.Year(), now.Month()-1, 1, 0, 0, 0, 0, now.Location())
	report := &MonthlyReport{Month: month, claimedAt: now.Unix()}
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
		AND NOT EXISTS (
			SELECT 1 FROM monthly_report_deliveries WHERE car_id = c.id AND report_month = ?
			AND (telegram_message_id IS NOT NULL OR claimed_at > ?)
		)`, carID, s.scope.UserID, month.Format("2006-01"), now.Add(-time.Minute).Unix()).
		Scan(&report.CarName, &report.TelegramID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}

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
	report.DistanceKm, err = queryDistance(ctx, tx, carID, dates, baseline)
	if err != nil {
		return nil, err
	}
	today := now.Format(time.DateOnly)
	report.Forecast, err = queryForecast(ctx, tx, carID, today)
	if err != nil {
		return nil, err
	}
	report.Plan, err = queryMonthlyPlan(ctx, tx, carID, today)
	if err != nil {
		return nil, err
	}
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

	_, err = tx.ExecContext(ctx, `
		INSERT INTO monthly_report_deliveries (car_id, report_month, claimed_at) VALUES (?, ?, ?)
		ON CONFLICT (car_id, report_month) DO UPDATE SET claimed_at = excluded.claimed_at`,
		carID, month.Format("2006-01"), report.claimedAt)
	if err != nil {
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
