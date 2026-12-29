package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
)

const recentReminderDeliveries = `
	SELECT d.id, d.maintenance_item_id, m.title, d.stage, d.dedup_key,
	       d.due_date, d.due_odometer_km, d.telegram_message_id, d.sent_at
	FROM reminder_deliveries AS d JOIN maintenance_items AS m ON m.car_id = d.car_id AND m.id = d.maintenance_item_id
	WHERE d.car_id = ?
	ORDER BY d.id DESC LIMIT 30`

func (s *ReminderRepo) ReminderDeliveries(ctx context.Context) ([]domain.ReminderDelivery, error) {
	return queryItems(ctx, s.DB, func(row scanner) (domain.ReminderDelivery, error) {
		var delivery domain.ReminderDelivery
		err := row.Scan(&delivery.ID, &delivery.MaintenanceItemID, &delivery.MaintenanceTitle, &delivery.Stage,
			&delivery.DedupKey, &delivery.DueDate, &delivery.DueOdometerKm, &delivery.TelegramMessageID,
			&delivery.SentAt)
		return delivery, err
	}, recentReminderDeliveries, s.scope.CarID)
}

func (s *ReminderRepo) ReminderDelivered(ctx context.Context, key string) (bool, error) {
	var exists bool
	err := s.DB.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM reminder_deliveries WHERE car_id = ? AND dedup_key = ?)", s.scope.CarID, key).Scan(&exists)
	return exists, err
}

func (s *ReminderRepo) RecordReminderDelivery(ctx context.Context, delivery domain.ReminderDelivery) error {
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO reminder_deliveries (car_id, maintenance_item_id, stage, dedup_key, due_date,
		    due_odometer_km, telegram_message_id, sent_at)
		SELECT car_id, id, ?, ?, ?, ?, ?, ? FROM maintenance_items WHERE car_id = ? AND id = ?
		ON CONFLICT (car_id, dedup_key) DO NOTHING`, delivery.Stage, delivery.DedupKey, delivery.DueDate,
		delivery.DueOdometerKm, delivery.TelegramMessageID, delivery.SentAt, s.scope.CarID, delivery.MaintenanceItemID)
	return err
}

type MaintenanceReminderState = reminders.MaintenanceReminderState

// MaintenanceReminderStates prefilters a car's items in one read snapshot.
// The outbox still rechecks each candidate against current data before send.
func (s *ReminderRepo) MaintenanceReminderStates(ctx context.Context, items []domain.MaintenanceItem, today string) ([]MaintenanceReminderState, error) {
	states := make([]MaintenanceReminderState, len(items))
	if len(items) == 0 {
		return states, nil
	}
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	// Match the item version used to evaluate status and mileage.
	type version struct {
		updatedAt  string
		snooze     string
		assignee   domain.User
		assignedID sql.NullInt64
	}
	versions := make(map[int64]version, len(items))
	rows, err := tx.QueryContext(ctx, `
		SELECT m.id, m.updated_at, COALESCE(r.remind_on, ''), m.assigned_user_id,
            COALESCE(u.id, 0), COALESCE(u.telegram_id, 0), COALESCE(u.notify_due_soon, 0), COALESCE(u.notify_overdue, 0)
		FROM maintenance_items m
        JOIN cars c ON c.id = m.car_id
        LEFT JOIN car_members member ON member.car_id = c.id AND member.owner_user_id = c.user_id
            AND member.member_user_id = m.assigned_user_id AND member.revoked_at IS NULL
        LEFT JOIN users u ON u.id = member.member_user_id
		LEFT JOIN reminder_snoozes r ON r.car_id = m.car_id AND r.maintenance_item_id = m.id AND r.item_updated_at = m.updated_at
		WHERE m.car_id = ?`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var found version
		if err := rows.Scan(&id, &found.updatedAt, &found.snooze, &found.assignedID, &found.assignee.ID, &found.assignee.TelegramID,
			&found.assignee.Notifications.DueSoon, &found.assignee.Notifications.Overdue); err != nil {
			return nil, err
		}
		versions[id] = found
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	pending := make(map[string]int, len(items))
	var keys []string
	for i, item := range items {
		found, ok := versions[item.ID]
		if !ok || found.updatedAt != item.UpdatedAt || !matchesAssignment(item.AssignedUserID, found.assignedID) {
			states[i].Snoozed = true
			continue
		}
		key, snoozed := maintenanceKeyForSnooze(item, found.snooze, today)
		states[i] = MaintenanceReminderState{Key: key, Snoozed: snoozed, Assignee: found.assignee}
		if key != "" {
			pending[key] = i
			keys = append(keys, key)
		}
	}
	for chunk := range slices.Chunk(keys, 900) {
		args := []any{s.scope.CarID}
		for _, key := range chunk {
			args = append(args, key)
		}
		query := `SELECT dedup_key FROM reminder_deliveries WHERE car_id = ? AND dedup_key IN (` +
			strings.Repeat("?,", len(chunk)-1) + "?)"
		delivered, err := queryItems(ctx, tx, func(row scanner) (string, error) {
			var key string
			err := row.Scan(&key)
			return key, err
		}, query, args...)
		if err != nil {
			return nil, err
		}
		for _, key := range delivered {
			states[pending[key]].Key = ""
		}
	}
	return states, tx.Commit()
}

func matchesAssignment(id *domain.UserID, stored sql.NullInt64) bool {
	if id == nil {
		return !stored.Valid
	}
	return stored.Valid && int64(*id) == stored.Int64
}

func (s *ReminderRepo) maintenanceReminderKey(ctx context.Context, db rowQuerier, item domain.MaintenanceItem, today string) (string, bool, error) {
	var snooze string
	err := db.QueryRowContext(ctx, `
		SELECT COALESCE(r.remind_on, '') FROM maintenance_items m
		LEFT JOIN reminder_snoozes r ON r.car_id = m.car_id AND r.maintenance_item_id = m.id AND r.item_updated_at = m.updated_at
		WHERE m.car_id = ? AND m.id = ? AND m.updated_at = ?
        AND m.assigned_user_id IS NOT DISTINCT FROM ?`,
		s.scope.CarID, item.ID, item.UpdatedAt, item.AssignedUserID).Scan(&snooze)
	if errors.Is(err, sql.ErrNoRows) {
		return "", true, nil
	}
	if err != nil {
		return "", false, err
	}
	key, snoozed := maintenanceKeyForSnooze(item, snooze, today)
	if key == "" {
		return "", snoozed, nil
	}
	var sent bool
	err = db.QueryRowContext(ctx, "SELECT EXISTS (SELECT 1 FROM reminder_deliveries WHERE car_id = ? AND dedup_key = ?)", s.scope.CarID, key).Scan(&sent)
	if sent || err != nil {
		return "", false, err
	}
	return key, false, nil
}

// A snooze applies to both stages, but only to the cycle that was snoozed.
func maintenanceKeyForSnooze(item domain.MaintenanceItem, snooze, today string) (string, bool) {
	if snooze > today || (snooze == "" && item.Status == domain.MaintenanceOK) {
		return "", snooze > today
	}
	key := domain.ReminderDedupKey(item)
	if snooze != "" {
		key += ":repeat:" + snooze
	}
	return key, false
}

// BeginReminderCheck serializes senders across processes without holding SQLite
// open during a network call. Renew the lease before each bounded send.
func (s *ReminderRepo) BeginReminderCheck(ctx context.Context, lease string) (promptedFor string, acquired bool, err error) {
	nowUnix := time.Now().Unix()
	err = s.DB.QueryRowContext(ctx, `
		INSERT INTO reminder_checks (car_id, lease, lease_until)
		SELECT id, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT (car_id) DO UPDATE SET lease = excluded.lease, lease_until = excluded.lease_until
		WHERE reminder_checks.lease_until <= ?
		RETURNING COALESCE(mileage_prompt_for, '')`, lease, nowUnix+60, s.scope.CarID, s.scope.UserID, nowUnix).Scan(&promptedFor)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return promptedFor, err == nil, err
}

func (s *ReminderRepo) EndReminderCheck(ctx context.Context, lease string) error {
	_, err := s.DB.ExecContext(ctx, `
		UPDATE reminder_checks SET lease = NULL, lease_until = 0 WHERE car_id = ? AND lease = ?`,
		s.scope.CarID, lease)
	return err
}
