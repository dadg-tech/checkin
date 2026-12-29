package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
)

type ReminderIntent = reminders.ReminderIntent

func reminderOutboxTable(channel domain.NotificationChannel) string {
	if channel == domain.ChannelTelegram {
		return "reminder_outbox"
	}
	return "notification_channel_outbox"
}

func reminderOutboxChannel(channel domain.NotificationChannel) string {
	switch channel {
	case domain.ChannelTelegram:
		return "TRUE"
	case domain.ChannelWebPush:
		return "channel='web_push'"
	case domain.ChannelNtfy:
		return "channel='ntfy'"
	case domain.ChannelEmail:
		return "channel='email'"
	default:
		return "FALSE"
	}
}

func (s *ReminderRepo) RecoverReminderOutbox(ctx context.Context, lease string) error {
	return s.updateReminderOutboxes(ctx, `UPDATE %s SET state='uncertain', updated_at=?
		WHERE car_id=? AND state='sending' AND EXISTS (
		SELECT 1 FROM reminder_checks WHERE car_id=? AND lease=?)`,
		time.Now().Unix(), s.scope.CarID, s.scope.CarID, lease)
}

// Keep recently deferred retries and sent rows whose other channels are unfinished.
func (s *ReminderRepo) PruneReminderOutbox(ctx context.Context, lease string) error {
	cutoff := time.Now().Add(-30 * 24 * time.Hour).Unix()
	return s.updateReminderOutboxes(ctx, `DELETE FROM %s WHERE car_id=? AND updated_at<?
		AND EXISTS (SELECT 1 FROM reminder_checks WHERE car_id=? AND lease=?)
		AND ((state='pending' AND attempt<>?) OR (state='sent' AND attempt NOT LIKE 'delivered:%%'))`,
		s.scope.CarID, cutoff, s.scope.CarID, lease, lease)
}

func (s *ReminderRepo) updateReminderOutboxes(ctx context.Context, query string, args ...any) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	for _, table := range []string{"reminder_outbox", "notification_channel_outbox"} {
		if _, err := tx.ExecContext(ctx, fmt.Sprintf(query, table), args...); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *ReminderRepo) deliveryRecipient(i ReminderIntent) domain.UserID {
	if i.RecipientID != 0 {
		return i.RecipientID
	}
	return s.scope.UserID
}

type ReminderAttempt struct {
	intent  ReminderIntent
	token   string
	carID   domain.CarID
	channel domain.NotificationChannel
}

func (a *ReminderAttempt) Intent() ReminderIntent { return a.intent }

func (a *ReminderAttempt) RequiresSendHours() bool {
	return a.intent.RequiresSendHours()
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
	return a.intent.Key()
}

// PrepareReminder commits a retryable decision first. The second commit is
// the point after which a crash must be treated as an ambiguous delivery.
func (s *ReminderRepo) PrepareReminder(ctx context.Context, lease string, car domain.Car, chatID int64, now time.Time, i ReminderIntent) (*ReminderAttempt, error) {
	attempts, err := s.PrepareReminderBatch(ctx, lease, car, domain.ChannelTelegram, chatID, now, []ReminderIntent{i})
	if err != nil || len(attempts) == 0 {
		return nil, err
	}
	return attempts[0], nil
}

// PrepareReminderBatch atomically claims all currently eligible intents in one
// transaction per phase so a partial error never strands earlier rows in sending.
func (s *ReminderRepo) PrepareReminderBatch(ctx context.Context, lease string, car domain.Car, channel domain.NotificationChannel, recipient int64, now time.Time, intents []ReminderIntent) ([]*ReminderAttempt, error) {
	if car.ID != int64(s.scope.CarID) || recipient <= 0 {
		return nil, ErrNotFound
	}
	if len(intents) == 0 {
		return nil, nil
	}
	candidates := make([]*ReminderAttempt, len(intents))
	for idx, i := range intents {
		candidates[idx] = &ReminderAttempt{intent: i, token: lease, carID: s.scope.CarID, channel: channel}
	}
	pending, err := s.transitionReminderBatch(ctx, car, now, lease, channel, recipient, candidates, false)
	if err != nil || len(pending) == 0 {
		return nil, err
	}
	return s.transitionReminderBatch(ctx, car, now, lease, channel, recipient, pending, true)
}

func (s *ReminderRepo) transitionReminderBatch(ctx context.Context, car domain.Car, now time.Time, lease string, channel domain.NotificationChannel, recipient int64, attempts []*ReminderAttempt, claim bool) ([]*ReminderAttempt, error) {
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
	recipientColumn := "u.id"
	if channel == domain.ChannelTelegram {
		recipientColumn = "u.telegram_id"
	}
	matchRecipient := recipientColumn + "=? AND " + channelReadySQL(channel)
	err = tx.QueryRowContext(ctx, `SELECT u.notify_due_soon,u.notify_overdue FROM cars c JOIN users u ON u.id=c.user_id
		WHERE c.id=? AND c.user_id=? AND c.archived_at IS NULL
        AND ((`+matchRecipient+`) OR ? <> 0)
		AND c.name=? AND c.odometer_km=? AND c.odometer_updated_at IS NOT DISTINCT FROM ?`,
		s.scope.CarID, s.scope.UserID, recipient, attempts[0].intent.RecipientID, car.Name, car.OdometerKm, car.OdometerUpdatedAt).Scan(&settings.DueSoon, &settings.Overdue)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	table := reminderOutboxTable(channel)
	channelMatch := reminderOutboxChannel(channel)
	today := now.Format(time.DateOnly)
	var ready []*ReminderAttempt
	for _, a := range attempts {
		i := a.intent
		if i.MileageFor != "" && (prompted == i.MileageFor || !domain.StaleMileage(car, today) || *car.OdometerUpdatedAt != i.MileageFor) {
			continue
		}
		if i.MileageFor != "" {
			var uncertain bool
			err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM `+table+`
				WHERE car_id=? AND mileage_for=? AND `+channelMatch+` AND state='uncertain')`, s.scope.CarID, i.MileageFor).Scan(&uncertain)
			if err != nil {
				return nil, err
			}
			if uncertain {
				if i.Item == nil {
					continue
				}
				i.MileageFor = ""
				a.intent = i
			}
		}
		recipientSettings := settings
		if i.RecipientID != 0 {
			err := tx.QueryRowContext(ctx, `SELECT u.notify_due_soon, u.notify_overdue
                FROM maintenance_items m JOIN car_members a ON a.car_id = m.car_id AND a.owner_user_id = ?
                    AND a.member_user_id = m.assigned_user_id AND a.revoked_at IS NULL
                JOIN users u ON u.id = a.member_user_id
                WHERE m.car_id = ? AND m.id = ? AND u.id = ? AND `+matchRecipient,
				s.scope.UserID, s.scope.CarID, i.Item.ID, i.RecipientID, recipient).Scan(&recipientSettings.DueSoon, &recipientSettings.Overdue)
			if errors.Is(err, sql.ErrNoRows) {
				continue
			}
			if err != nil {
				return nil, err
			}
		}
		valid, err := s.reminderCurrent(ctx, tx, car, recipientSettings, now, today, i, channel)
		if err != nil {
			return nil, err
		}
		if !valid {
			continue
		}
		var res sql.Result
		key := i.Key()
		if claim {
			res, err = tx.ExecContext(ctx, `UPDATE `+table+` SET state='sending',updated_at=?
			WHERE car_id=? AND dedup_key=? AND `+channelMatch+` AND state='pending' AND attempt=?`, nowUnix, s.scope.CarID, key, a.token)
		} else {
			columns, values := "car_id,dedup_key", "?,?"
			args := []any{s.scope.CarID, key}
			clearTelegramID := ",telegram_message_id=NULL"
			if channel != domain.ChannelTelegram {
				columns, values = columns+",channel", values+",?"
				args = append(args, channel)
				clearTelegramID = ""
			}
			recipientID := s.deliveryRecipient(i)
			args = append(args, a.token, i.MileageFor, nowUnix, fmt.Sprintf("delivered:%d", recipientID),
				fmt.Sprintf("completed:%d", recipientID), i.Warranty != nil || i.Recurring != nil)
			res, err = tx.ExecContext(ctx, `INSERT INTO `+table+`(`+columns+`,state,attempt,mileage_for,updated_at)
			VALUES (`+values+`,'pending',?,NULLIF(?,''),?)
			ON CONFLICT(`+columns+`) DO UPDATE SET state='pending',attempt=excluded.attempt,
			mileage_for=excluded.mileage_for,updated_at=excluded.updated_at`+clearTelegramID+`
			WHERE `+table+`.state='pending' OR (`+table+`.state='sent'
				AND ((`+table+`.attempt LIKE 'delivered:%' AND `+table+`.attempt<>?)
				OR (`+table+`.attempt LIKE 'completed:%' AND `+table+`.attempt<>?)
				OR (`+table+`.attempt NOT LIKE 'delivered:%' AND ?)))`, args...)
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

func (s *ReminderRepo) reminderCurrent(ctx context.Context, tx *sql.Tx, car domain.Car, settings domain.NotificationSettings, now time.Time, today string, i ReminderIntent, channel domain.NotificationChannel) (bool, error) {
	var valid bool
	switch {
	case i.Weather != nil:
		return s.weatherReminderCurrent(ctx, tx, *i.Weather, now, channel)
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
		return due && lead == i.InsuranceLead && domain.InsuranceReminderKey(p.ID, lead, end) == i.Key(), nil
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

// The attempt field holds the lease while delivery is in flight and the
// recipient after it succeeds. Completed cycles may rearm when the domain
// permits it, but acknowledgments waiting on other channels are preserved.
// FinishReminderBatch records the channel outcome before another channel is claimed.
func (s *ReminderRepo) FinishReminderBatch(ctx context.Context, channel domain.NotificationChannel, attempts []*ReminderAttempt, messageID int64, sentAt string, retry bool) error {
	if len(attempts) == 0 {
		return nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	state := "uncertain"
	if sentAt != "" && (channel != domain.ChannelTelegram || messageID > 0) {
		state = "sent"
	} else if retry {
		state = "pending"
	}
	messageField := ""
	args := []any{state, time.Now().Unix()}
	if channel == domain.ChannelTelegram {
		messageField = ",telegram_message_id=NULLIF(?,0)"
		args = append(args, messageID)
	}
	for _, a := range attempts {
		if a == nil || a.carID != s.scope.CarID || a.channel != channel {
			return ErrNotFound
		}
		token := a.token
		if state == "sent" {
			token = fmt.Sprintf("delivered:%d", s.deliveryRecipient(a.intent))
		}
		err := requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE `+reminderOutboxTable(channel)+` SET state=?,updated_at=?`+messageField+`,attempt=?
			WHERE car_id=? AND dedup_key=? AND `+reminderOutboxChannel(channel)+` AND attempt=? AND state IN ('sending','uncertain')
			AND EXISTS (SELECT 1 FROM cars c WHERE c.id=? AND c.user_id=?)`,
			append(args, token, s.scope.CarID, a.intent.Key(), a.token, s.scope.CarID, s.scope.UserID)...))
		if err != nil {
			return err
		}
	}
	return tx.Commit()
}

// FinalizeReminderBatch also handles a sweep that resumes after all channel
// acknowledgments were saved but before the shared domain marks were committed.
func (s *ReminderRepo) FinalizeReminderBatch(ctx context.Context, lease string, channels []domain.NotificationChannel, intents []ReminderIntent, now time.Time) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	err = requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE reminder_checks SET lease_until=lease_until
		WHERE car_id=? AND lease=? AND lease_until>? AND EXISTS (
			SELECT 1 FROM cars WHERE id=? AND user_id=? AND archived_at IS NULL)`,
		s.scope.CarID, lease, time.Now().Unix(), s.scope.CarID, s.scope.UserID))
	if err != nil {
		return err
	}
	sentAt := now.UTC().Format(time.RFC3339Nano)
	for _, i := range intents {
		var messageID int64
		complete := len(channels) > 0
		mileageDelivered := i.MileageFor != ""
		recipientID := s.deliveryRecipient(i)
		deliveryToken := fmt.Sprintf("delivered:%d", recipientID)
		for _, channel := range channels {
			var attempt string
			var mileageFor sql.NullString
			messageField := "0"
			if channel == domain.ChannelTelegram {
				messageField = "COALESCE(telegram_message_id,0)"
			}
			var id int64
			err := tx.QueryRowContext(ctx, `SELECT attempt,mileage_for,`+messageField+` FROM `+reminderOutboxTable(channel)+`
				WHERE car_id=? AND dedup_key=? AND `+reminderOutboxChannel(channel)+` AND state='sent'`,
				s.scope.CarID, i.Key()).Scan(&attempt, &mileageFor, &id)
			if errors.Is(err, sql.ErrNoRows) {
				complete = false
				break
			}
			if err != nil {
				return err
			}
			if attempt != deliveryToken && (strings.HasPrefix(attempt, "delivered:") ||
				strings.HasPrefix(attempt, "completed:") || i.Warranty != nil || i.Recurring != nil) {
				complete = false
				break
			}
			if channel == domain.ChannelTelegram {
				messageID = id
			}
			mileageDelivered = mileageDelivered && mileageFor.String == i.MileageFor
		}
		if !complete {
			continue
		}
		if i.RecipientID != 0 {
			var assigned bool
			err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM maintenance_items m JOIN car_members a
				ON a.car_id=m.car_id AND a.member_user_id=m.assigned_user_id
				WHERE m.car_id=? AND m.id=? AND m.assigned_user_id=? AND a.owner_user_id=? AND a.revoked_at IS NULL)`,
				s.scope.CarID, i.Item.ID, i.RecipientID, s.scope.UserID).Scan(&assigned)
			if err != nil {
				return err
			}
			if !assigned {
				continue
			}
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
			SELECT car_id,id,?,?,?,?,NULLIF(?,0),? FROM maintenance_items WHERE car_id=? AND id=? AND due_date IS NOT DISTINCT FROM ? AND due_odometer_km IS NOT DISTINCT FROM ?
			ON CONFLICT(car_id,dedup_key) DO UPDATE SET telegram_message_id=excluded.telegram_message_id
			WHERE reminder_deliveries.telegram_message_id IS NULL AND excluded.telegram_message_id IS NOT NULL`, i.Stage, i.MaintenanceKey, m.DueDate, m.DueOdometerKm, messageID, sentAt, s.scope.CarID, m.ID, m.DueDate, m.DueOdometerKm)
		}
		if err != nil {
			return err
		}
		if mileageDelivered {
			_, err = tx.ExecContext(ctx, `UPDATE reminder_checks SET mileage_prompt_for=? WHERE car_id=? AND EXISTS (
			SELECT 1 FROM cars WHERE id=? AND odometer_updated_at=?)`, i.MileageFor, s.scope.CarID, s.scope.CarID, i.MileageFor)
			if err != nil {
				return err
			}
		}
		for _, channel := range channels {
			if _, err := tx.ExecContext(ctx, `UPDATE `+reminderOutboxTable(channel)+` SET attempt=?
				WHERE car_id=? AND dedup_key=? AND `+reminderOutboxChannel(channel)+` AND state='sent' AND attempt=?`,
				fmt.Sprintf("completed:%d", recipientID), s.scope.CarID, i.Key(), deliveryToken); err != nil {
				return err
			}
		}
	}
	return tx.Commit()
}
