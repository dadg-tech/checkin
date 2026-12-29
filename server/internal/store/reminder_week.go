package store

import (
	"context"
	"database/sql"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/domain"
)

// ReminderSnooze is the next date a delivered Telegram reminder will fire.
// Already is true when a repeat tap did not move that date.
type ReminderSnooze struct {
	RemindOn string
	Already  bool
}

// SnoozeDeliveredReminders postpones every reminder bundled in one Telegram
// message by seven days. Only the car owner can do this. A second tap keeps
// the same date.
func (s *ReminderRepo) SnoozeDeliveredReminders(ctx context.Context, messageID int64, today string) (ReminderSnooze, error) {
	if err := s.requireOwner(ctx); err != nil {
		return ReminderSnooze{}, err
	}
	if messageID <= 0 {
		return ReminderSnooze{}, ErrNotFound
	}
	if err := domain.ValidateDate("date", today); err != nil {
		return ReminderSnooze{}, err
	}
	target := domain.AddCalendarDays(today, 7)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return ReminderSnooze{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveOwnerTx(ctx, tx); err != nil {
		return ReminderSnooze{}, err
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT dedup_key FROM reminder_outbox
		WHERE car_id = ? AND telegram_message_id = ? AND state = 'sent'
		ORDER BY dedup_key`, s.scope.CarID, messageID)
	if err != nil {
		return ReminderSnooze{}, err
	}
	defer rows.Close()
	var keys []string
	for rows.Next() {
		var key string
		if err := rows.Scan(&key); err != nil {
			return ReminderSnooze{}, err
		}
		keys = append(keys, key)
	}
	if err := rows.Err(); err != nil {
		return ReminderSnooze{}, err
	}
	if err := rows.Close(); err != nil {
		return ReminderSnooze{}, err
	}
	var acted int
	changed := false
	soonest := ""
	note := func(date string, wrote bool) {
		acted++
		if wrote {
			changed = true
		}
		if soonest == "" || date < soonest {
			soonest = date
		}
	}
	for _, key := range keys {
		switch {
		case strings.HasPrefix(key, "item:"):
			date, wrote, ok, err := s.snoozeMaintenanceKey(ctx, tx, key, target)
			if err != nil {
				return ReminderSnooze{}, err
			}
			if ok {
				note(date, wrote)
			}
		case strings.HasPrefix(key, "weather:"):
			date, wrote, ok, err := s.snoozeWeatherKey(ctx, tx, key, target)
			if err != nil {
				return ReminderSnooze{}, err
			}
			if ok {
				note(date, wrote)
			}
		case strings.HasPrefix(key, "insurance:"):
			date, wrote, ok, err := s.snoozeInsuranceKey(ctx, tx, key, target)
			if err != nil {
				return ReminderSnooze{}, err
			}
			if ok {
				note(date, wrote)
			}
		case strings.HasPrefix(key, "mileage:"):
			date, wrote, err := s.ensureSnoozeFollowUp(ctx, tx, "Обновить пробег для ТО", target, false)
			if err != nil {
				return ReminderSnooze{}, err
			}
			note(date, wrote)
		}
	}
	if acted == 0 {
		return ReminderSnooze{}, ErrNotFound
	}
	if err := tx.Commit(); err != nil {
		return ReminderSnooze{}, err
	}
	return ReminderSnooze{RemindOn: soonest, Already: !changed}, nil
}

func maintenanceItemIDFromKey(key string) (int64, bool) {
	rest, ok := strings.CutPrefix(key, "item:")
	if !ok {
		return 0, false
	}
	raw, _, ok := strings.Cut(rest, ":")
	if !ok {
		return 0, false
	}
	id, err := strconv.ParseInt(raw, 10, 64)
	return id, err == nil && id > 0
}

func (s *ReminderRepo) snoozeMaintenanceKey(ctx context.Context, tx *sql.Tx, key, target string) (string, bool, bool, error) {
	id, ok := maintenanceItemIDFromKey(key)
	if !ok {
		return "", false, false, nil
	}
	item, err := maintenanceByID(ctx, tx, s.scope.CarID, id)
	if errors.Is(err, ErrNotFound) || (err == nil && item.DueDate == nil && item.DueOdometerKm == nil) {
		return "", false, false, nil
	}
	if err != nil {
		return "", false, false, err
	}
	var current string
	err = tx.QueryRowContext(ctx, `
		SELECT remind_on FROM reminder_snoozes
		WHERE car_id = ? AND maintenance_item_id = ? AND item_updated_at = ?`,
		s.scope.CarID, id, item.UpdatedAt).Scan(&current)
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		return "", false, false, err
	}
	if err == nil && current >= target {
		return current, false, true, nil
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO reminder_snoozes (car_id, maintenance_item_id, item_updated_at, remind_on, created_by_user_id)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT (car_id, maintenance_item_id)
		DO UPDATE SET item_updated_at = excluded.item_updated_at, remind_on = excluded.remind_on, created_by_user_id = excluded.created_by_user_id`,
		s.scope.CarID, id, item.UpdatedAt, target, actorArg(ctx))
	if err != nil {
		return "", false, false, err
	}
	return target, true, true, nil
}

func (s *ReminderRepo) snoozeInsuranceKey(ctx context.Context, tx *sql.Tx, key, target string) (string, bool, bool, error) {
	policyID, _, end, ok := domain.ParseInsuranceReminderKey(key)
	if !ok {
		return "", false, false, nil
	}
	var company, number, kind, currentEnd string
	err := tx.QueryRowContext(ctx, `
		SELECT company, policy_number, kind, end_date FROM insurance_policies
		WHERE car_id = ? AND id = ?`, s.scope.CarID, policyID).Scan(&company, &number, &kind, &currentEnd)
	if errors.Is(err, sql.ErrNoRows) || (err == nil && currentEnd != end) {
		return "", false, false, nil
	}
	if err != nil {
		return "", false, false, err
	}
	title := snoozeFollowUpTitle(domain.InsurancePolicyKind(kind).LabelRU(), company, number)
	date, wrote, err := s.ensureSnoozeFollowUp(ctx, tx, title, target, false)
	return date, wrote, err == nil, err
}

func (s *ReminderRepo) ensureSnoozeFollowUp(ctx context.Context, tx *sql.Tx, title, target string, weatherFollowUp bool) (string, bool, error) {
	weatherFlag := 0
	if weatherFollowUp {
		weatherFlag = 1
	}
	var existing string
	err := tx.QueryRowContext(ctx, `
		SELECT remind_on FROM scheduled_reminders
		WHERE car_id = ? AND sent_at IS NULL AND title = ? AND remind_on >= ? AND weather_follow_up=?
		ORDER BY remind_on LIMIT 1`, s.scope.CarID, title, target, weatherFlag).Scan(&existing)
	if err == nil {
		return existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return "", false, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO scheduled_reminders (car_id, title, remind_on, created_at, created_by_user_id, weather_follow_up)
		VALUES (?, ?, ?, ?, ?, ?)`, s.scope.CarID, title, target, domain.Timestamp(), actorArg(ctx), weatherFlag)
	if err != nil {
		return "", false, err
	}
	return target, true, nil
}

func snoozeFollowUpTitle(parts ...string) string {
	title := strings.Join(strings.Fields(strings.Join(parts, " · ")), " ")
	if utf8.RuneCountInString(title) <= 120 {
		return title
	}
	return strings.TrimSpace(string([]rune(title)[:120]))
}
