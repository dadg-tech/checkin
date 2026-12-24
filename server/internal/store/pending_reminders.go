package store

import "context"

type PendingReminder struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
	Date  string `json:"date"`
}

// PendingReminders includes future reminders that aren't due for delivery yet.
func (s *ReminderRepo) PendingReminders(ctx context.Context, limit int) ([]PendingReminder, error) {
	return queryItems(ctx, s.DB, func(row scanner) (PendingReminder, error) {
		var r PendingReminder
		err := row.Scan(&r.ID, &r.Title, &r.Date)
		return r, err
	}, `
		SELECT id, title, remind_on FROM scheduled_reminders
		WHERE car_id = ? AND sent_at IS NULL ORDER BY remind_on, id LIMIT ?`, s.scope.CarID, limit)
}
