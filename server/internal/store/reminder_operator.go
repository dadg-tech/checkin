package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type OutboxEntry struct {
	CarID      int64  `json:"car_id"`
	Key        string `json:"dedup_key"`
	State      string `json:"state"`
	Updated    int64  `json:"updated_at"`
	UpdatedUTC string `json:"updated_utc"`
	Mileage    string `json:"mileage_for,omitempty"`
	MessageID  *int64 `json:"telegram_message_id,omitempty"`
	Snapshot   string `json:"snapshot"`
}

const outboxSelect = `SELECT o.car_id,o.dedup_key,o.state,o.updated_at,coalesce(o.mileage_for,''),
 o.telegram_message_id,o.attempt,c.user_id,u.telegram_id
 FROM reminder_outbox o JOIN cars c ON c.id=o.car_id JOIN users u ON u.id=c.user_id`

func readOutboxEntry(row interface{ Scan(...any) error }) (OutboxEntry, error) {
	var e OutboxEntry
	var attempt string
	var owner int64
	var chat *int64
	err := row.Scan(&e.CarID, &e.Key, &e.State, &e.Updated, &e.Mileage, &e.MessageID, &attempt, &owner, &chat)
	if err != nil {
		return e, err
	}
	e.UpdatedUTC = time.Unix(e.Updated, 0).UTC().Format(time.RFC3339)
	// Bind confirmation to the observed attempt and recipient without printing either.
	data, err := json.Marshal([]any{e, attempt, owner, chat})
	if err != nil {
		return e, err
	}
	e.Snapshot = fmt.Sprintf("%x", sha256.Sum256(data))
	return e, nil
}

func InspectReminderOutbox(ctx context.Context, path string, car int64, emit func(OutboxEntry) error) error {
	s, err := OpenBackupSource(ctx, path)
	if err != nil {
		return err
	}
	defer s.DB.Close()
	rows, err := s.DB.QueryContext(ctx, outboxSelect+` WHERE o.state<>'sent' AND (?=0 OR o.car_id=?)
 ORDER BY o.updated_at,o.car_id,o.dedup_key`, car, car)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		e, err := readOutboxEntry(rows)
		if err != nil {
			return err
		}
		if err = emit(e); err != nil {
			return err
		}
	}
	return rows.Err()
}

var errOutboxConflict = errors.New("outbox or domain record changed, missing, already marked or leased; inspect again")

func requireOneOutboxRow(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n != 1 {
		return errOutboxConflict
	}
	return nil
}

type OutboxDecision struct {
	CarID                int64
	Key, Action, Confirm string
	MessageID            int64
	SentAt               string
}

func ResolveReminderOutbox(ctx context.Context, path string, d OutboxDecision) error {
	if d.CarID <= 0 || d.Key == "" || d.Confirm == "" {
		return errors.New("require car, key and confirmation snapshot")
	}
	switch d.Action {
	case "delivered":
		at, err := time.Parse(time.RFC3339Nano, d.SentAt)
		if err != nil || at.After(time.Now()) || d.MessageID <= 0 {
			return errors.New("require positive message-id and actual RFC3339 sent-at")
		}
		d.SentAt = at.UTC().Format(time.RFC3339Nano)
	case "retry":
		if d.MessageID != 0 || d.SentAt != "" {
			return errors.New("retry cannot include delivery evidence")
		}
	default:
		return errors.New("unknown action")
	}
	// Never create a database, migrate it or change journal mode.
	var db *sql.DB
	var err error
	if IsPostgresDSN(path) {
		db, err = sql.Open(postgresDriverName, strings.TrimSpace(path))
	} else {
		var abs string
		abs, err = filepath.Abs(path)
		if err != nil {
			return err
		}
		uri := url.URL{Scheme: "file", Path: filepath.ToSlash(abs), RawQuery: "mode=rw&_txlock=immediate&_pragma=foreign_keys(1)&_pragma=busy_timeout(5000)"}
		db, err = sql.Open("sqlite", uri.String())
	}
	if err != nil {
		return err
	}
	defer db.Close()
	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	nowUnix := time.Now().Unix()
	e, err := readOutboxEntry(tx.QueryRowContext(ctx, outboxSelect+`
 JOIN reminder_checks r ON r.car_id=o.car_id JOIN reminder_schedule s ON s.car_id=o.car_id
 WHERE o.car_id=? AND o.dedup_key=? AND o.state='uncertain' AND c.archived_at IS NULL
 AND r.lease_until<=? AND s.lease_until<=?`, d.CarID, d.Key, nowUnix, nowUnix))
	if errors.Is(err, sql.ErrNoRows) {
		return errOutboxConflict
	}
	if err != nil {
		return err
	}
	if e.Snapshot != d.Confirm || (e.MessageID != nil && (*e.MessageID != d.MessageID || d.Action == "retry")) {
		return errOutboxConflict
	}
	if err = resolveOutboxDomain(ctx, tx, e, d); errors.Is(err, sql.ErrNoRows) {
		return errOutboxConflict
	} else if err != nil {
		return err
	}
	state := "sent"
	if d.Action == "retry" {
		state = "pending"
		err = requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE reminder_schedule SET next_run_at=0,revision=revision+1 WHERE car_id=?`, e.CarID))
		if err != nil {
			return err
		}
	}
	err = requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE reminder_outbox SET state=?,updated_at=?,telegram_message_id=NULLIF(?,0),
 attempt=CASE WHEN ?='pending' THEN 'operator' ELSE attempt END
 WHERE car_id=? AND dedup_key=? AND state='uncertain'`, state, time.Now().Unix(), d.MessageID, state, e.CarID, e.Key))
	if err != nil {
		return err
	}
	return tx.Commit()
}

// Reconstruct the exact cycle under the write lock. A changed cycle must
// never inherit an old acknowledgment, even when its row ID is unchanged.
func resolveOutboxDomain(ctx context.Context, tx *sql.Tx, e OutboxEntry, d OutboxDecision) error {
	delivered := d.Action == "delivered"
	kind, rest, _ := strings.Cut(e.Key, ":")
	id, _, _ := strings.Cut(rest, ":")
	if e.Mileage != "" {
		if kind != "item" && kind != "mileage" {
			return errOutboxConflict
		}
		var valid bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM reminder_checks r JOIN cars c ON c.id=r.car_id
 WHERE r.car_id=? AND c.odometer_updated_at=? AND r.mileage_prompt_for IS DISTINCT FROM ?)`, e.CarID, e.Mileage, e.Mileage).Scan(&valid)
		if err != nil {
			return err
		}
		if !valid {
			return errOutboxConflict
		}
		if delivered {
			if err = requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE reminder_checks SET mileage_prompt_for=? WHERE car_id=?`, e.Mileage, e.CarID)); err != nil {
				return err
			}
		}
	}
	switch kind {
	case "weather":
		trigger, ok := domain.ParseWeatherKey(e.Key)
		if !ok {
			return errOutboxConflict
		}
		if delivered {
			var userID domain.UserID
			if err := tx.QueryRowContext(ctx, `SELECT user_id FROM cars WHERE id=?`, e.CarID).Scan(&userID); err != nil {
				return err
			}
			return recordWeatherDelivery(ctx, tx, userID, domain.CarID(e.CarID), trigger, d.SentAt)
		}
		return nil
	case "mileage":
		if e.Mileage == "" || rest != e.Mileage {
			return errOutboxConflict
		}
	case "scheduled":
		var r ScheduledReminder
		err := tx.QueryRowContext(ctx, `SELECT id,title,remind_on FROM scheduled_reminders WHERE car_id=? AND id=? AND sent_at IS NULL`, e.CarID, id).Scan(&r.ID, &r.Title, &r.RemindOn)
		if err != nil {
			return err
		}
		if (ReminderIntent{Scheduled: &r}).Key() != e.Key {
			return errOutboxConflict
		}
		if delivered {
			return requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE scheduled_reminders SET sent_at=? WHERE car_id=? AND id=? AND sent_at IS NULL`, d.SentAt, e.CarID, r.ID))
		}
	case "insurance":
		if _, _, _, ok := domain.ParseInsuranceReminderKey(e.Key); !ok {
			return errOutboxConflict
		}
		// The outbox key already names the policy, the window and the end date.
		// Closing an uncertain row must not move that date.
		return nil
	case "warranty":
		var w domain.Warranty
		err := tx.QueryRowContext(ctx, `SELECT id,expense_id,service_log_id,start_date,months,start_km,distance_km FROM warranties
 WHERE car_id=? AND id=? AND notified_at IS NULL`, e.CarID, id).Scan(&w.ID, &w.ExpenseID, &w.ServiceLogID, &w.StartDate, &w.Months, &w.StartKm, &w.DistanceKm)
		if err != nil {
			return err
		}
		if (ReminderIntent{Warranty: &w}).Key() != e.Key {
			return errOutboxConflict
		}
		if delivered {
			return requireOneOutboxRow(tx.ExecContext(ctx, `UPDATE warranties SET notified_at=? WHERE car_id=? AND id=? AND notified_at IS NULL`, d.SentAt, e.CarID, w.ID))
		}
	case "item":
		var m domain.MaintenanceItem
		var snooze string
		err := tx.QueryRowContext(ctx, `SELECT m.id,m.due_date,m.due_odometer_km,coalesce(r.remind_on,'')
 FROM maintenance_items m LEFT JOIN reminder_snoozes r ON r.car_id=m.car_id AND r.maintenance_item_id=m.id AND r.item_updated_at=m.updated_at
 WHERE m.car_id=? AND m.id=? AND NOT EXISTS(SELECT 1 FROM reminder_deliveries WHERE car_id=m.car_id AND dedup_key=?)`, e.CarID, id, e.Key).Scan(&m.ID, &m.DueDate, &m.DueOdometerKm, &snooze)
		if err != nil {
			return err
		}
		// Preserve the stage at send time even if the due date has since passed.
		for _, status := range []domain.MaintenanceStatus{domain.MaintenanceDueSoon, domain.MaintenanceOverdue, domain.MaintenanceOK} {
			m.Status = status
			key := domain.ReminderDedupKey(m)
			if snooze != "" {
				key += ":repeat:" + snooze
			} else if status == domain.MaintenanceOK {
				continue
			}
			if key != e.Key {
				continue
			}
			if !delivered {
				return nil
			}
			stage := domain.ReminderDueSoon
			if status == domain.MaintenanceOverdue {
				stage = domain.ReminderOverdue
			}
			return requireOneOutboxRow(tx.ExecContext(ctx, `INSERT INTO reminder_deliveries(car_id,maintenance_item_id,stage,dedup_key,due_date,due_odometer_km,telegram_message_id,sent_at)
 VALUES(?,?,?,?,?,?,?,?)`, e.CarID, m.ID, stage, e.Key, m.DueDate, m.DueOdometerKm, d.MessageID, d.SentAt))
		}
		return errOutboxConflict
	default:
		return errOutboxConflict
	}
	return nil
}
