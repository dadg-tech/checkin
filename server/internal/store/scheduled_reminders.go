package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

var ErrStaleReminder = errors.New("maintenance item has changed")

func (s *ReminderRepo) CreateReminder(ctx context.Context, title, date, key string) (int64, bool, error) {
	return s.CreateReminderOn(ctx, title, date, key, domain.Today())
}

func (s *ReminderRepo) CreateReminderOn(ctx context.Context, title, date, key, today string) (int64, bool, error) {
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return 0, false, err
	}
	title = strings.TrimSpace(title)
	// Do not include today's date in the receipt. A later retry still returns
	// the original reminder, even if the requested date has passed.
	return s.mcpAction(ctx, strings.TrimSpace(key), 0, [2]string{title, date}, func(tx *sql.Tx) (int64, error) {
		return s.insertReminder(ctx, tx, title, date, today)
	})
}

func (s *ReminderRepo) CreateTelegramReminder(ctx context.Context, chatID int64, messageID int, title, date, today string) error {
	return s.telegramCarWrite(ctx, chatID, messageID, func(tx *sql.Tx) error {
		_, err := s.insertReminder(ctx, tx, strings.TrimSpace(title), date, today)
		return err
	})
}

func (s *carCore) insertReminder(ctx context.Context, tx *sql.Tx, title, date, today string) (int64, error) {
	if err := validateReminderTitle(title); err != nil {
		return 0, err
	}
	if err := validateReminderDate(date, today); err != nil {
		return 0, err
	}
	var id int64
	err := tx.QueryRowContext(ctx, `
		INSERT INTO scheduled_reminders (car_id, title, remind_on, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?) RETURNING id`, s.scope.CarID, title, date, domain.Timestamp(), actorArg(ctx)).Scan(&id)
	return id, err
}

func validateReminderTitle(title string) error {
	if title == "" {
		return &domain.ValidationError{Field: "title", Message: "Укажите, о чём напомнить."}
	}
	return domain.ValidateLength("title", title, 120)
}

func validateReminderDate(date, today string) error {
	if err := domain.ValidateDate("date", date); err != nil {
		return err
	}
	if date < today {
		return &domain.ValidationError{Field: "date", Message: "Выберите сегодня или будущую дату."}
	}
	return nil
}

func (s *carCore) reminderForWrite(ctx context.Context, tx *sql.Tx, id int64) (ScheduledReminder, *string, error) {
	if err := s.requireAuthor(ctx, tx, "scheduled_reminders", id); err != nil {
		return ScheduledReminder{}, nil, err
	}
	reminder := ScheduledReminder{ID: id}
	var sentAt *string
	err := tx.QueryRowContext(ctx, `
		SELECT title, remind_on, sent_at FROM scheduled_reminders
		WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&reminder.Title, &reminder.RemindOn, &sentAt)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return reminder, sentAt, err
}

func (s *ReminderRepo) SnoozeReminder(ctx context.Context, itemID int64, version, date string) error {
	if err := domain.ValidateDate("date", date); err != nil {
		return err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireAuthor(ctx, tx, "maintenance_items", itemID); err != nil {
		return err
	}
	item, err := maintenanceByID(ctx, tx, s.scope.CarID, itemID)
	if err != nil {
		return err
	}
	if domain.MaintenanceVersion(item) != version || (item.DueDate == nil && item.DueOdometerKm == nil) {
		return ErrStaleReminder
	}
	if err := s.checkSnoozeAuthor(ctx, tx, itemID); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO reminder_snoozes (car_id, maintenance_item_id, item_updated_at, remind_on, created_by_user_id)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT (car_id, maintenance_item_id)
		DO UPDATE SET item_updated_at = excluded.item_updated_at, remind_on = excluded.remind_on, created_by_user_id = excluded.created_by_user_id`,
		s.scope.CarID, itemID, item.UpdatedAt, date, actorArg(ctx))
	if err != nil {
		return err
	}
	return tx.Commit()
}

type ScheduledReminder struct {
	ID              int64
	Title           string
	RemindOn        string
	WeatherFollowUp bool
}

func (s *ReminderRepo) DueReminders(ctx context.Context, today string) ([]ScheduledReminder, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT id, title, remind_on, weather_follow_up FROM scheduled_reminders
		WHERE car_id = ? AND remind_on <= ? AND sent_at IS NULL ORDER BY remind_on, id`, s.scope.CarID, today)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var reminders []ScheduledReminder
	for rows.Next() {
		var r ScheduledReminder
		if err := rows.Scan(&r.ID, &r.Title, &r.RemindOn, &r.WeatherFollowUp); err != nil {
			return nil, err
		}
		reminders = append(reminders, r)
	}
	return reminders, rows.Err()
}

func (s *ReminderRepo) MarkReminderSent(ctx context.Context, id int64, sentAt string) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE scheduled_reminders SET sent_at = ? WHERE car_id = ? AND id = ? AND sent_at IS NULL`,
		sentAt, s.scope.CarID, id)
	return err
}

func (s *carCore) checkSnoozeAuthor(ctx context.Context, tx *sql.Tx, id int64) error {
	if s.scope.Role != string(domain.RoleEditor) {
		return nil
	}
	var protected bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM reminder_snoozes r JOIN maintenance_items m ON m.car_id=r.car_id AND m.id=r.maintenance_item_id
		WHERE r.car_id=? AND r.maintenance_item_id=? AND r.item_updated_at=m.updated_at AND r.created_by_user_id IS DISTINCT FROM ?
	)`, s.scope.CarID, id, s.scope.ActorID).Scan(&protected)
	if err != nil {
		return err
	}
	if protected {
		return ErrRecordForbidden
	}
	return nil
}
