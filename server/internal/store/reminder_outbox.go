package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

// ReminderIntent is an in-memory snapshot. Only the event key and delivery
// metadata cross the SQLite boundary. Retries rebuild content from live rows.
type ReminderIntent struct {
	Weather        *domain.WeatherTrigger
	Scheduled      *ScheduledReminder
	Recurring      *domain.ExpenseTemplate
	Warranty       *domain.Warranty
	Insurance      *domain.InsurancePolicy
	InsuranceLead  int
	Item           *domain.MaintenanceItem
	MaintenanceKey string
	Stage          domain.ReminderStage
	MileageFor     string
}

// Key is the outbox dedup identity. Retries and digests use the same value.
func (i ReminderIntent) Key() string { return i.key() }

func (i ReminderIntent) key() string {
	switch {
	case i.Weather != nil:
		return i.Weather.Key()
	case i.Scheduled != nil:
		r := i.Scheduled
		return fmt.Sprintf("scheduled:%d:%s:%x", r.ID, r.RemindOn, sha256.Sum256([]byte(r.Title)))
	case i.Recurring != nil:
		return fmt.Sprintf("recurring:%d:%s", i.Recurring.ID, *i.Recurring.NextDueDate)
	case i.Warranty != nil:
		w := i.Warranty
		cycle, _ := json.Marshal([]any{w.ExpenseID, w.ServiceLogID, w.StartDate, w.Months, w.StartKm, w.DistanceKm})
		return fmt.Sprintf("warranty:%s:%x", w.ID, sha256.Sum256(cycle))
	case i.Insurance != nil:
		return domain.InsuranceReminderKey(i.Insurance.ID, i.InsuranceLead, i.Insurance.EndDate)
	case i.Item != nil:
		return i.MaintenanceKey
	default:
		return "mileage:" + i.MileageFor
	}
}

// A new car lease fences off any previous sender. Its request may have reached
// Telegram even when there was no opportunity to save the response.
func (s *ReminderRepo) RecoverReminderOutbox(ctx context.Context, lease string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE reminder_outbox SET state='uncertain', updated_at=?
		WHERE car_id=? AND state='sending' AND EXISTS (
		SELECT 1 FROM reminder_checks WHERE car_id=? AND lease=?)`, time.Now().Unix(), s.scope.CarID, s.scope.CarID, lease)
	return err
}

// UncertainMileage also covers a prompt bundled with a maintenance message.
func (s *ReminderRepo) UncertainMileage(ctx context.Context, date string) (bool, error) {
	var blocked bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM reminder_outbox
		WHERE car_id=? AND mileage_for=? AND state='uncertain')`, s.scope.CarID, date).Scan(&blocked)
	return blocked, err
}

// Only prune after a complete scan. An old pending event which wasn't
// selected again is cancelled, deferred or no longer eligible.
func (s *ReminderRepo) PruneReminderOutbox(ctx context.Context, lease string) error {
	cutoff := time.Now().Add(-30 * 24 * time.Hour).Unix()
	_, err := s.DB.ExecContext(ctx, `DELETE FROM reminder_outbox WHERE car_id=?
		AND EXISTS (SELECT 1 FROM reminder_checks WHERE car_id=? AND lease=?)
		AND ((state='pending' AND attempt<>?) OR (state='sent' AND updated_at<?))`,
		s.scope.CarID, s.scope.CarID, lease, lease, cutoff)
	return err
}

type ReminderAttempt struct {
	intent ReminderIntent
	token  string
	carID  domain.CarID
	chatID int64
}

func (a *ReminderAttempt) RequiresSendHours() bool {
	return a.intent.Recurring != nil || a.intent.Weather != nil || (a.intent.Scheduled != nil && a.intent.Scheduled.WeatherFollowUp)
}

func (a *ReminderAttempt) MaintenanceKey() string {
	return a.intent.MaintenanceKey
}

// Key is the outbox identity of this attempt. A digest matches attempts back
// to the notices that produced them after ineligible rows are dropped.
func (a *ReminderAttempt) Key() string {
	if a == nil {
		return ""
	}
	return a.intent.key()
}

// PrepareReminder commits a retryable decision first. The second commit is
// the point after which a crash must be treated as an ambiguous delivery.
func (s *ReminderRepo) PrepareReminder(ctx context.Context, lease string, car domain.Car, chatID int64, now time.Time, i ReminderIntent) (*ReminderAttempt, error) {
	attempts, err := s.PrepareReminderBatch(ctx, lease, car, chatID, now, []ReminderIntent{i})
	if err != nil || len(attempts) == 0 {
		return nil, err
	}
	return attempts[0], nil
}

// PrepareReminderBatch atomically claims all currently eligible intents in one
// transaction per phase so a partial error never strands earlier rows in sending.
func (s *ReminderRepo) PrepareReminderBatch(ctx context.Context, lease string, car domain.Car, chatID int64, now time.Time, intents []ReminderIntent) ([]*ReminderAttempt, error) {
	if car.ID != int64(s.scope.CarID) || chatID == 0 {
		return nil, ErrNotFound
	}
	if len(intents) == 0 {
		return nil, nil
	}
	candidates := make([]*ReminderAttempt, len(intents))
	for idx, i := range intents {
		candidates[idx] = &ReminderAttempt{intent: i, token: lease, carID: s.scope.CarID, chatID: chatID}
	}
	pending, err := s.transitionReminderBatch(ctx, car, now, lease, chatID, candidates, false)
	if err != nil || len(pending) == 0 {
		return nil, err
	}
	return s.transitionReminderBatch(ctx, car, now, lease, chatID, pending, true)
}

func (s *carCore) transitionReminderBatch(ctx context.Context, car domain.Car, now time.Time, lease string, chatID int64, attempts []*ReminderAttempt, claim bool) ([]*ReminderAttempt, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var settings domain.NotificationSettings
	var prompted string
	nowUnix := time.Now().Unix()
	err = tx.QueryRowContext(ctx, `UPDATE reminder_checks SET lease_until=?
		WHERE car_id=? AND lease=? AND lease_until>?
		RETURNING coalesce(mileage_prompt_for,'')`, nowUnix+60, s.scope.CarID, lease, nowUnix).Scan(&prompted)
	if err != nil {
		return nil, err
	}
	err = tx.QueryRowContext(ctx, `SELECT u.notify_due_soon,u.notify_overdue FROM cars c JOIN users u ON u.id=c.user_id
		WHERE c.id=? AND c.user_id=? AND c.archived_at IS NULL AND u.telegram_id=?
		AND c.name=? AND c.odometer_km=? AND c.odometer_updated_at IS NOT DISTINCT FROM ?`, s.scope.CarID, s.scope.UserID, chatID, car.Name, car.OdometerKm, car.OdometerUpdatedAt).Scan(&settings.DueSoon, &settings.Overdue)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	today := now.Format(time.DateOnly)
	var ready []*ReminderAttempt
	for _, a := range attempts {
		i := a.intent
		if i.MileageFor != "" && (prompted == i.MileageFor || !domain.StaleMileage(car, today) || *car.OdometerUpdatedAt != i.MileageFor) {
			continue
		}
		valid, err := s.reminderCurrent(ctx, tx, car, settings, now, today, i)
		if err != nil {
			return nil, err
		}
		if !valid {
			continue
		}
		var res sql.Result
		if claim {
			res, err = tx.ExecContext(ctx, `UPDATE reminder_outbox SET state='sending',updated_at=?
			WHERE car_id=? AND dedup_key=? AND state='pending' AND attempt=?`, nowUnix, s.scope.CarID, i.key(), a.token)
		} else {
			// A domain row may explicitly rearm a previously acknowledged cycle.
			res, err = tx.ExecContext(ctx, `INSERT INTO reminder_outbox(car_id,dedup_key,state,attempt,mileage_for,updated_at) VALUES (?,?,'pending',?,NULLIF(?,''),?)
			ON CONFLICT(car_id,dedup_key) DO UPDATE SET state='pending',attempt=excluded.attempt,
			mileage_for=excluded.mileage_for,updated_at=excluded.updated_at,telegram_message_id=NULL
			WHERE reminder_outbox.state='pending' OR (reminder_outbox.state='sent' AND ?)`, s.scope.CarID, i.key(), a.token, i.MileageFor, nowUnix, i.Warranty != nil || i.Recurring != nil)
		}
		if err != nil {
			return nil, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return nil, err
		}
		if n != 1 {
			continue
		}
		ready = append(ready, a)
	}
	if len(ready) == 0 {
		return nil, nil
	}
	// A manual check can create a pending intent while the car is parked.
	// Preserve an already due job and its revision.
	if !claim {
		_, err = tx.ExecContext(ctx, `UPDATE reminder_schedule SET next_run_at=0,revision=revision+1
 WHERE car_id=? AND (next_run_at IS NULL OR next_run_at>?)`, s.scope.CarID, now.Unix())
		if err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return ready, nil
}

func (s *carCore) reminderCurrent(ctx context.Context, tx *sql.Tx, car domain.Car, settings domain.NotificationSettings, now time.Time, today string, i ReminderIntent) (bool, error) {
	var valid bool
	switch {
	case i.Weather != nil:
		return s.weatherReminderCurrent(ctx, tx, *i.Weather, now)
	case i.Scheduled != nil:
		r := i.Scheduled
		weatherFollowUp := 0
		if r.WeatherFollowUp {
			weatherFollowUp = 1
		}
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM scheduled_reminders
		WHERE car_id=? AND id=? AND title=? AND remind_on=? AND remind_on<=? AND sent_at IS NULL AND weather_follow_up=?
		AND (weather_follow_up=0 OR EXISTS(SELECT 1 FROM users WHERE id=? AND notify_weather=1)))`,
			s.scope.CarID, r.ID, r.Title, r.RemindOn, today, weatherFollowUp, s.scope.UserID).Scan(&valid)
		return valid, err
	case i.Recurring != nil:
		t := i.Recurring
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM expense_templates
    WHERE car_id=? AND id=? AND name=? AND amount_kopecks IS NOT DISTINCT FROM ? AND next_due_date=? AND next_due_date<=?
      AND recurrence_kind <> '' AND last_reminded_date IS DISTINCT FROM next_due_date)`,
			s.scope.CarID, t.ID, t.Name, t.Amount, t.NextDueDate, today).Scan(&valid)
		return valid, err
	case i.Warranty != nil:
		w := *i.Warranty
		if !settings.DueSoon {
			return false, nil
		}
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM warranties WHERE car_id=? AND id=? AND notified_at IS NULL
		AND title=? AND expense_id IS NOT DISTINCT FROM ? AND service_log_id IS NOT DISTINCT FROM ? AND start_date=? AND months=? AND start_km IS NOT DISTINCT FROM ? AND distance_km IS NOT DISTINCT FROM ?)`,
			s.scope.CarID, w.ID, w.Title, w.ExpenseID, w.ServiceLogID, w.StartDate, w.Months, w.StartKm, w.DistanceKm).Scan(&valid)
		if err != nil || !valid {
			return false, err
		}
		forecast, err := maintenanceMileageForecast(ctx, tx, s.scope.CarID, car, today)
		if err != nil {
			return false, err
		}
		w.Evaluate(car, today, forecast)
		return w.DueSoon, nil
	case i.Insurance != nil:
		if !settings.DueSoon {
			return false, nil
		}
		p := i.Insurance
		var end string
		err := tx.QueryRowContext(ctx, `SELECT end_date FROM insurance_policies
			WHERE car_id=? AND id=? AND end_date=? AND kind IN ('osago','kasko','other')`,
			s.scope.CarID, p.ID, p.EndDate).Scan(&end)
		if errors.Is(err, sql.ErrNoRows) {
			return false, nil
		}
		if err != nil {
			return false, err
		}
		_, lead, due := domain.InsuranceReminderWindow(today, end)
		return due && lead == i.InsuranceLead && domain.InsuranceReminderKey(p.ID, lead, end) == i.key(), nil
	case i.Item != nil:
		item := domain.EvaluateMaintenance(*i.Item, car.OdometerKm, today)
		status := item.Status
		if status == domain.MaintenanceOK {
			status = domain.MaintenanceDueSoon
		}
		key, _, err := s.maintenanceReminderKey(ctx, tx, item, today)
		return key != "" && key == i.MaintenanceKey && settings.Allows(status), err
	default:
		if i.MileageFor == "" || !(settings.DueSoon || settings.Overdue) {
			return false, nil
		}
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM maintenance_items m
		WHERE m.car_id=? AND m.kind=? AND m.due_odometer_km IS NOT NULL AND NOT EXISTS (
		SELECT 1 FROM reminder_snoozes r WHERE r.car_id=m.car_id AND r.maintenance_item_id=m.id
		AND r.item_updated_at=m.updated_at AND r.remind_on>?))`, s.scope.CarID, domain.MaintenanceService, today).Scan(&valid)
		return valid, err
	}
}

// FinishReminder commits the Telegram outcome and all domain marks together.
// An unsuccessful commit leaves sending fenced until recovery.
func (s *ReminderRepo) FinishReminder(ctx context.Context, a *ReminderAttempt, messageID int64, sentAt string, retry bool) error {
	return s.FinishReminderBatch(ctx, []*ReminderAttempt{a}, messageID, sentAt, retry)
}

// FinishReminderBatch commits the shared Telegram outcome for every attempt in
// a digest inside one SQLite transaction.
func (s *ReminderRepo) FinishReminderBatch(ctx context.Context, attempts []*ReminderAttempt, messageID int64, sentAt string, retry bool) error {
	if len(attempts) == 0 {
		return nil
	}
	for _, a := range attempts {
		if a == nil || a.carID != s.scope.CarID {
			return ErrNotFound
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	state := "uncertain"
	if sentAt != "" {
		state = "sent"
	} else if retry {
		state = "pending"
	}
	nowUnix := time.Now().Unix()
	for _, a := range attempts {
		i := a.intent
		res, err := tx.ExecContext(ctx, `UPDATE reminder_outbox SET state=?,updated_at=?,telegram_message_id=NULLIF(?,0)
			WHERE car_id=? AND dedup_key=? AND attempt=? AND state IN ('sending','uncertain')
			AND EXISTS (SELECT 1 FROM cars c JOIN users u ON u.id=c.user_id
			WHERE c.id=? AND c.user_id=? AND u.telegram_id=?)`, state, nowUnix, messageID, s.scope.CarID, i.key(), a.token, s.scope.CarID, s.scope.UserID, a.chatID)
		if err != nil {
			return err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return err
		}
		if n != 1 {
			return ErrNotFound
		}
		if state != "sent" {
			continue
		}
		switch {
		case i.Weather != nil:
			err = recordWeatherDelivery(ctx, tx, s.scope.UserID, s.scope.CarID, *i.Weather, sentAt)
		case i.Scheduled != nil:
			r := i.Scheduled
			_, err = tx.ExecContext(ctx, `UPDATE scheduled_reminders SET sent_at=? WHERE car_id=? AND id=? AND title=? AND remind_on=? AND sent_at IS NULL`, sentAt, s.scope.CarID, r.ID, r.Title, r.RemindOn)
		case i.Recurring != nil:
			t := i.Recurring
			_, err = tx.ExecContext(ctx, `UPDATE expense_templates SET last_reminded_date=?
     WHERE car_id=? AND id=? AND next_due_date=?`, t.NextDueDate, s.scope.CarID, t.ID, t.NextDueDate)
		case i.Warranty != nil:
			w := i.Warranty
			_, err = tx.ExecContext(ctx, `UPDATE warranties SET notified_at=? WHERE car_id=? AND id=? AND notified_at IS NULL
			AND expense_id IS NOT DISTINCT FROM ? AND service_log_id IS NOT DISTINCT FROM ? AND start_date=? AND months=? AND start_km IS NOT DISTINCT FROM ? AND distance_km IS NOT DISTINCT FROM ?`,
				sentAt, s.scope.CarID, w.ID, w.ExpenseID, w.ServiceLogID, w.StartDate, w.Months, w.StartKm, w.DistanceKm)
		case i.Item != nil:
			m := i.Item
			_, err = tx.ExecContext(ctx, `INSERT INTO reminder_deliveries(car_id,maintenance_item_id,stage,dedup_key,due_date,due_odometer_km,telegram_message_id,sent_at)
			SELECT car_id,id,?,?,?,?,?,? FROM maintenance_items WHERE car_id=? AND id=? AND due_date IS NOT DISTINCT FROM ? AND due_odometer_km IS NOT DISTINCT FROM ?
			ON CONFLICT(car_id,dedup_key) DO NOTHING`, i.Stage, i.MaintenanceKey, m.DueDate, m.DueOdometerKm, messageID, sentAt, s.scope.CarID, m.ID, m.DueDate, m.DueOdometerKm)
		}
		if err != nil {
			return err
		}
		if i.MileageFor != "" {
			_, err = tx.ExecContext(ctx, `UPDATE reminder_checks SET mileage_prompt_for=? WHERE car_id=? AND EXISTS (
			SELECT 1 FROM cars WHERE id=? AND odometer_updated_at=?)`, i.MileageFor, s.scope.CarID, s.scope.CarID, i.MileageFor)
			if err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}
