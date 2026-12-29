package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"math/big"
	"time"

	"checkin/server/internal/domain"
)

type WeeklyDigest struct {
	CarID               domain.CarID
	CarName             string
	TelegramID          int64
	User                domain.User
	WeekKey             string
	WeekStart, WeekEnd  time.Time
	DistanceKm          *int64
	WeekSpendKopecks    *big.Int
	WeekEntryCount      int64
	WeeklyNormKopecks   *big.Int
	UpcomingMaintenance []WeeklyDigestEvent
	UpcomingInsurance   []WeeklyDigestEvent
	claimedAt           int64
}

type WeeklyDigestEvent struct {
	Title  string
	Date   string
	Status domain.MaintenanceStatus
}

var digestMoscow = domain.AppLocation() // Default zone for existing digest test fixtures.

func WeeklyDigestTime(now time.Time) time.Time {
	local := now.In(domain.AppLocation())
	days := (7 - int(local.Weekday())) % 7
	return time.Date(local.Year(), local.Month(), local.Day()+days, 10, 0, 0, 0, local.Location())
}

func digestWeekKey(sunday time.Time) string {
	year, week := sunday.ISOWeek()
	return fmt.Sprintf("%04d-W%02d", year, week)
}

const weeklyDigestHasData = `(EXISTS (SELECT 1 FROM expenses WHERE car_id = c.id)
	OR EXISTS (SELECT 1 FROM odometer_readings WHERE car_id = c.id)
	OR EXISTS (SELECT 1 FROM maintenance_items WHERE car_id = c.id)
	OR EXISTS (SELECT 1 FROM insurance_policies WHERE car_id = c.id))`

func (s *ReminderRepo) ClaimWeeklyDigest(ctx context.Context, now time.Time) (*WeeklyDigest, error) {
	at := WeeklyDigestTime(now)
	if now.Before(at) {
		return nil, nil
	}
	today := time.Date(at.Year(), at.Month(), at.Day(), 0, 0, 0, 0, at.Location())
	end := today.AddDate(0, 0, -1)
	d := &WeeklyDigest{
		CarID: s.scope.CarID, WeekKey: digestWeekKey(at),
		WeekStart: end.AddDate(0, 0, -6), WeekEnd: end, claimedAt: now.Unix(),
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// Keep a committed claim after an uncertain send or acknowledgment write failure.
	var carID domain.CarID
	err = tx.QueryRowContext(ctx, `
		INSERT INTO weekly_digest_deliveries (car_id, week_key, claimed_at)
		SELECT c.id, ?, ? FROM cars c JOIN users u ON u.id = c.user_id
		WHERE c.id = ? AND c.user_id = ? AND c.archived_at IS NULL
		  AND u.telegram_id IS NOT NULL AND u.notify_weekly_digest = 1
		  AND `+weeklyDigestHasData+`
		ON CONFLICT (car_id, week_key) DO NOTHING
		RETURNING car_id`, d.WeekKey, d.claimedAt, d.CarID, s.scope.UserID).Scan(&carID)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	d.User, err = s.account.queryUser(ctx, tx, s.scope.UserID)
	if err != nil {
		return nil, err
	}
	d.TelegramID = d.User.TelegramID
	var car domain.Car
	if err := tx.QueryRowContext(ctx, "SELECT name, odometer_km, odometer_updated_at FROM cars WHERE id = ?", carID).
		Scan(&d.CarName, &car.OdometerKm, &car.OdometerUpdatedAt); err != nil {
		return nil, err
	}

	first, last := d.WeekStart.Format(time.DateOnly), end.Format(time.DateOnly)
	d.DistanceKm, err = weeklyDigestDistance(ctx, tx, carID, first, last)
	if err != nil {
		return nil, err
	}
	week, err := queryPeriodBucket(ctx, tx, carID, first, last, nil)
	if err != nil {
		return nil, err
	}
	d.WeekSpendKopecks, d.WeekEntryCount = week.totals.TotalKopecks, week.totals.EntryCount
	history, err := queryPeriodBucket(ctx, tx, carID,
		d.WeekStart.AddDate(0, 0, -90).Format(time.DateOnly), d.WeekStart.AddDate(0, 0, -1).Format(time.DateOnly), nil)
	if err != nil {
		return nil, err
	}
	if historical := history.totals.TotalKopecks; historical.Sign() > 0 {
		// Round positive kopecks to the nearest integer when scaling 90 days to 7.
		weekly := new(big.Int).Mul(historical, big.NewInt(7))
		weekly.Add(weekly, big.NewInt(45))
		d.WeeklyNormKopecks = weekly.Quo(weekly, big.NewInt(90))
	}
	if err := d.loadUpcoming(ctx, tx, car, today); err != nil {
		return nil, err
	}
	return d, tx.Commit()
}

func weeklyDigestDistance(ctx context.Context, tx *sql.Tx, carID domain.CarID, first, last string) (*int64, error) {
	var delta int64
	err := tx.QueryRowContext(ctx, `
		WITH readings AS (
			SELECT recorded_date, odometer_km, id FROM odometer_readings
			WHERE car_id = ? AND recorded_date BETWEEN ? AND ?
		)
		SELECT
			(SELECT odometer_km FROM readings ORDER BY recorded_date DESC, odometer_km DESC, id DESC LIMIT 1)
			- (SELECT odometer_km FROM readings ORDER BY recorded_date, odometer_km, id LIMIT 1)
		WHERE (SELECT COUNT(*) FROM readings) >= 2`, carID, first, last).Scan(&delta)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && delta < 0) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &delta, nil
}

func (d *WeeklyDigest) loadUpcoming(ctx context.Context, tx *sql.Tx, car domain.Car, day time.Time) error {
	today, until := day.Format(time.DateOnly), day.AddDate(0, 0, 7).Format(time.DateOnly)
	forecast, err := maintenanceMileageForecast(ctx, tx, d.CarID, car, today)
	if err != nil {
		return err
	}
	items, err := maintenanceItemsTx(ctx, tx, d.CarID)
	if err != nil {
		return err
	}
	for i, item := range items {
		items[i] = domain.EvaluateMaintenance(item, car.OdometerKm, today)
	}
	domain.SortMaintenance(items)
	for _, item := range items {
		date := ""
		if item.DueDate != nil {
			date = *item.DueDate
		}
		if estimate := forecast.Estimate(item); estimate != nil && (date == "" || *estimate < date) {
			date = *estimate
		}
		if item.KmRemaining != nil && *item.KmRemaining == 0 && (date == "" || today < date) {
			date = today
		}
		if item.Status == domain.MaintenanceOverdue || (date != "" && date <= until) {
			d.UpcomingMaintenance = append(d.UpcomingMaintenance, WeeklyDigestEvent{Title: item.Title, Date: date, Status: item.Status})
		}
	}
	policies, err := queryItems(ctx, tx, scanInsurancePolicy, `
		SELECT `+insurancePolicyColumns+` FROM insurance_policies
		WHERE car_id = ? AND end_date BETWEEN ? AND ? ORDER BY end_date, id`, d.CarID, today, until)
	if err != nil {
		return err
	}
	for _, policy := range policies {
		d.UpcomingInsurance = append(d.UpcomingInsurance, WeeklyDigestEvent{Title: policy.Kind.LabelRU(), Date: policy.EndDate})
	}
	return nil
}

func (s *ReminderRepo) FinishWeeklyDigest(ctx context.Context, d *WeeklyDigest, messageID *int64) error {
	const claim = " WHERE car_id = ? AND week_key = ? AND claimed_at = ? AND telegram_message_id IS NULL"
	if d.CarID != s.scope.CarID || d.User.ID != s.scope.UserID {
		return ErrNotFound
	}
	if messageID == nil {
		_, err := s.DB.ExecContext(ctx, "DELETE FROM weekly_digest_deliveries"+claim, d.CarID, d.WeekKey, d.claimedAt)
		return err
	}
	_, err := s.DB.ExecContext(ctx, "UPDATE weekly_digest_deliveries SET sent_at = ?, telegram_message_id = ?"+claim,
		domain.Timestamp(), *messageID, d.CarID, d.WeekKey, d.claimedAt)
	return err
}
