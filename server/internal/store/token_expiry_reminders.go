package store

import (
	"context"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

const (
	TokenExpiryWarningLead  = 7 * 24 * time.Hour
	TokenExpiryActiveWindow = 30 * 24 * time.Hour
)

// TokenExpiryWarning identifies one active API token close to expiry.
type TokenExpiryWarning struct {
	UserID     domain.UserID
	TelegramID int64
	CarID      domain.CarID
	Kind       string
	TokenID    int64
	Name       string
	ExpiresAt  time.Time
}

func tokenExpiryWarningKey(w TokenExpiryWarning) string {
	return fmt.Sprintf("token_expiry:%s:%d:%d", w.Kind, w.TokenID, w.ExpiresAt.Unix())
}

func tokenExpiryWarningEventKey(w TokenExpiryWarning) string {
	return "warning:" + tokenExpiryWarningKey(w)
}

// DueTokenExpiryWarnings finds warnings for recently used keys nearing expiry.
func (s *IntegrationRepo) DueTokenExpiryWarnings(ctx context.Context, now time.Time) ([]TokenExpiryWarning, error) {
	now = now.UTC()
	activeSince := now.Add(-TokenExpiryActiveWindow).Unix()
	dueUntil := now.Add(TokenExpiryWarningLead).Unix()
	rows, err := s.DB.QueryContext(ctx, `
		SELECT u.id, u.telegram_id, t.car_id, 'automation', t.id, t.name, t.expires_at
		FROM automation_tokens t
		JOIN users u ON u.id = t.user_id
		JOIN cars c ON c.id = t.car_id AND c.user_id = t.user_id AND c.archived_at IS NULL
		WHERE u.telegram_id > 0
		  AND t.expires_at > ?1 AND t.expires_at <= ?2
		  AND t.last_used_at IS NOT NULL AND t.last_used_at >= ?3 AND t.last_used_at <= ?1
		UNION ALL
		SELECT u.id, u.telegram_id, CAST(0 AS BIGINT), 'mcp', t.id, t.name, t.expires_at
		FROM mcp_tokens t
		JOIN users u ON u.id = t.user_id
		WHERE t.user_id IS NOT NULL AND u.telegram_id > 0
		  AND t.expires_at > ?1 AND t.expires_at <= ?2
		  AND t.last_used_at IS NOT NULL AND t.last_used_at >= ?3 AND t.last_used_at <= ?1
		ORDER BY 7, 4, 5`, now.Unix(), dueUntil, activeSince)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var candidates []TokenExpiryWarning
	for rows.Next() {
		var w TokenExpiryWarning
		var expires int64
		if err := rows.Scan(&w.UserID, &w.TelegramID, &w.CarID, &w.Kind, &w.TokenID, &w.Name, &expires); err != nil {
			return nil, err
		}
		w.ExpiresAt = time.Unix(expires, 0).UTC()
		candidates = append(candidates, w)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return candidates, nil
}

// DeliverTokenExpiryWarning serializes check, send and recording across runners.
// A failed send leaves the warning due. SQLite starts an immediate transaction;
// PostgreSQL locks only the current warning.
func (s *IntegrationRepo) DeliverTokenExpiryWarning(ctx context.Context, w TokenExpiryWarning, now time.Time, send func(context.Context) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	key := tokenExpiryWarningEventKey(w)
	if s.IsPostgres() {
		if _, err := tx.ExecContext(ctx, `SELECT pg_advisory_xact_lock(hashtext('token_expiry_warning'), hashtext(?))`, key); err != nil {
			return err
		}
	}
	var delivered bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM retention_events WHERE event_key = ?)`, key).Scan(&delivered); err != nil || delivered {
		return err
	}
	if err := send(ctx); err != nil {
		return err
	}
	var carID any
	if w.CarID > 0 {
		carID = w.CarID
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO retention_events
			(event_key, user_id, car_id, event, surface, occurred_at, target)
		VALUES (?, ?, ?, 'token_expiry_warning', 'telegram', ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		key, w.UserID, carID, retentionTimestamp(now), tokenExpiryWarningKey(w)); err != nil {
		return err
	}
	return tx.Commit()
}
