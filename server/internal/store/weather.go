package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

func (s *ReminderJobRepo) ActiveWeatherCities(ctx context.Context) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT DISTINCT u.city_code FROM users u
		WHERE u.notify_weather=1 AND `+anyChannelReady+` AND u.city_code<>''
		AND EXISTS (SELECT 1 FROM cars c WHERE c.user_id=u.id AND c.archived_at IS NULL)
		ORDER BY u.city_code`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var codes []string
	for rows.Next() {
		var code string
		if err := rows.Scan(&code); err != nil {
			return nil, err
		}
		codes = append(codes, code)
	}
	return codes, rows.Err()
}

func (s *ReminderJobRepo) WakeWeatherReminders(ctx context.Context, code string) error {
	_, err := s.DB.ExecContext(ctx, `UPDATE reminder_schedule SET next_run_at=0, revision=revision+1
		WHERE car_id IN (SELECT c.id FROM cars c JOIN users u ON u.id=c.user_id
			WHERE c.archived_at IS NULL AND u.notify_weather=1 AND u.city_code=? AND `+anyChannelReady+`)
		AND (next_run_at IS NULL OR next_run_at<>0)`, code)
	return err
}

func (s *ReminderRepo) weatherReminderCurrent(ctx context.Context, tx *sql.Tx, trigger domain.WeatherTrigger, now time.Time, channel domain.NotificationChannel) (bool, error) {
	city, ok := weather.Lookup(trigger.CityCode)
	if !ok || city.LocalTime(now).Format(time.DateOnly) != trigger.LocalDate {
		return false, nil
	}
	var enabled bool
	err := tx.QueryRowContext(ctx, `SELECT notify_weather=1 AND city_code IS NOT DISTINCT FROM ? FROM users WHERE id=?`,
		trigger.CityCode, s.scope.UserID).Scan(&enabled)
	if err != nil || !enabled {
		return false, err
	}

	var blocked bool
	switch trigger.Kind {
	case domain.ColdTires:
		seasonStart := trigger.LocalDate[:4] + "-09-01"
		err = tx.QueryRowContext(ctx, `SELECT
			EXISTS(SELECT 1 FROM weather_trigger_deliveries WHERE user_id=? AND car_id=? AND trigger_kind=? AND season_key=?)
			OR COALESCE((SELECT season='winter' FROM tire_changeovers WHERE car_id=? AND date BETWEEN ? AND ?
				ORDER BY date DESC, odometer_km DESC LIMIT 1), FALSE)`,
			s.scope.UserID, s.scope.CarID, trigger.Kind, trigger.SeasonKey, s.scope.CarID, seasonStart, trigger.LocalDate).Scan(&blocked)
	case domain.FrostBattery:
		// An ambiguous request also consumes the cooldown. The outbox keeps its
		// exact key fenced after this window for manual reconciliation.
		cooldownTime := now.Add(-28 * 24 * time.Hour).UTC()
		outboxCutoff := time.Now().Add(-28 * 24 * time.Hour).Unix()
		err = tx.QueryRowContext(ctx, `SELECT
			EXISTS(SELECT 1 FROM weather_trigger_deliveries WHERE user_id=? AND car_id=? AND trigger_kind=?
				AND (season_key=? OR sent_at>?))
			OR EXISTS(SELECT 1 FROM `+reminderOutboxTable(channel)+` WHERE car_id=? AND dedup_key LIKE 'weather:frost_battery_15c:%'
				AND `+reminderOutboxChannel(channel)+` AND state IN ('sending','uncertain') AND updated_at>?)`,
			s.scope.UserID, s.scope.CarID, trigger.Kind, trigger.SeasonKey, cooldownTime.Format(time.RFC3339Nano), s.scope.CarID, outboxCutoff).Scan(&blocked)
	default:
		return false, nil
	}
	return !blocked, err
}

func recordWeatherDelivery(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID domain.CarID, trigger domain.WeatherTrigger, sentAt string) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO weather_trigger_deliveries(user_id,car_id,trigger_kind,season_key,sent_at)
		VALUES (?,?,?,?,?) ON CONFLICT (user_id,car_id,trigger_kind,season_key) DO NOTHING`, userID, carID, trigger.Kind, trigger.SeasonKey, sentAt)
	return err
}

func (s *ReminderRepo) snoozeWeatherKey(ctx context.Context, tx *sql.Tx, key, target string) (string, bool, bool, error) {
	trigger, ok := domain.ParseWeatherKey(key)
	if !ok {
		return "", false, false, nil
	}
	var existing *string
	err := tx.QueryRowContext(ctx, `SELECT snoozed_on FROM weather_trigger_deliveries
		WHERE user_id=? AND car_id=? AND trigger_kind=? AND season_key=?`,
		s.scope.UserID, s.scope.CarID, trigger.Kind, trigger.SeasonKey).Scan(&existing)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, false, nil
	}
	if err != nil {
		return "", false, false, err
	}
	if existing != nil {
		return *existing, false, true, nil
	}
	date, wrote, err := s.ensureSnoozeFollowUp(ctx, tx, trigger.Title(), target, true)
	if err != nil {
		return "", false, false, err
	}
	_, err = tx.ExecContext(ctx, `UPDATE weather_trigger_deliveries SET snoozed_on=?
		WHERE user_id=? AND car_id=? AND trigger_kind=? AND season_key=?`,
		date, s.scope.UserID, s.scope.CarID, trigger.Kind, trigger.SeasonKey)
	return date, wrote, err == nil, err
}
