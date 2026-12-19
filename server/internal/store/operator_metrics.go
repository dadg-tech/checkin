package store

import (
	"context"
	"database/sql"
	"errors"
	"net/url"
	"os"
	"path/filepath"
)

type ReminderQueueMetrics struct {
	Due              int64 `json:"due"`
	OldestLagSeconds int64 `json:"oldestLagSeconds"`
	Pending          int64 `json:"pending"`
	Sending          int64 `json:"sending"`
	Stuck            int64 `json:"stuck"`
	Uncertain        int64 `json:"uncertain"`
}

// ReminderQueueMetrics uses the reporting pool, never the writer. A zero
// deadline counts as due but has no timestamp until the next scheduler tick.
func (s *Store) ReminderQueueMetrics(ctx context.Context) (*ReminderQueueMetrics, error) {
	reader := s.analyticsReader
	if reader == nil {
		if s.readDSN == "" {
			return nil, errors.New("missing SQLite reader DSN")
		}
		db, err := sql.Open("sqlite", s.readDSN)
		if err != nil {
			return nil, err
		}
		defer db.Close()
		reader = db
	}
	var q ReminderQueueMetrics
	err := reader.QueryRowContext(ctx, `
		WITH jobs AS (
			SELECT count(*) AS due, coalesce(unixepoch() - min(nullif(q.next_run_at, 0)), 0) AS lag
			FROM reminder_schedule q INDEXED BY reminder_schedule_due
			CROSS JOIN cars c ON c.id = q.car_id
			CROSS JOIN users u ON u.id = c.user_id
			WHERE q.next_run_at BETWEEN 0 AND unixepoch()
				AND c.archived_at IS NULL AND u.telegram_id IS NOT NULL
		), deliveries AS (
			SELECT count(*) FILTER (WHERE state = 'pending') AS pending,
				count(*) FILTER (WHERE state = 'sending') AS sending,
				count(*) FILTER (WHERE state = 'sending' AND NOT EXISTS (
					SELECT 1 FROM reminder_checks c WHERE c.car_id = o.car_id
						AND c.lease = o.attempt AND c.lease_until > unixepoch()
				)) AS stuck,
				count(*) FILTER (WHERE state = 'uncertain') AS uncertain
			FROM reminder_outbox o WHERE state <> 'sent'
		)
		SELECT due, lag, pending, sending, stuck, uncertain FROM jobs CROSS JOIN deliveries`).Scan(&q.Due, &q.OldestLagSeconds, &q.Pending, &q.Sending, &q.Stuck, &q.Uncertain)
	if err != nil {
		return nil, err
	}
	return &q, nil
}

// WALBytes reports physical file length without requesting a checkpoint.
func (s *Store) WALBytes() (int64, error) {
	dsn, err := url.Parse(s.readDSN)
	if err != nil || dsn.Scheme != "file" || dsn.Path == "" {
		return 0, errors.New("missing SQLite file path")
	}
	info, err := os.Stat(filepath.FromSlash(dsn.Path) + "-wal")
	if errors.Is(err, os.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return info.Size(), nil
}
