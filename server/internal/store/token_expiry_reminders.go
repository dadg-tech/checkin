package store

import (
	"context"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

const (
	TokenExpiryWarningLead         = 7 * 24 * time.Hour
	TokenExpiryActiveWindow        = 30 * 24 * time.Hour
	tokenExpiryWarningTargetPrefix = "token_expiry:"
	tokenExpiryWarningEventPrefix  = "warning:" + tokenExpiryWarningTargetPrefix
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

// DueTokenExpiryWarnings finds unwarned, recently used keys nearing expiry.
func (s *IntegrationRepo) DueTokenExpiryWarnings(ctx context.Context, now time.Time) ([]TokenExpiryWarning, error) {
	now = now.UTC()
	activeSince := now.Add(-TokenExpiryActiveWindow).Unix()
	dueUntil := now.Add(TokenExpiryWarningLead).Unix()
	rows, err := s.DB.QueryContext(ctx, `
		WITH due AS (
			SELECT u.id AS user_id, u.telegram_id, t.car_id, 'automation' AS kind, t.id AS token_id, t.name, t.expires_at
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
		)
		SELECT user_id, telegram_id, car_id, kind, token_id, name, expires_at
		FROM due
		WHERE NOT EXISTS (
			SELECT 1 FROM retention_events e
			WHERE e.event_key = '`+tokenExpiryWarningEventPrefix+`' || due.kind || ':' || CAST(due.token_id AS TEXT) || ':' || CAST(due.expires_at AS TEXT)
		)
		ORDER BY expires_at, kind, token_id`, now.Unix(), dueUntil, activeSince)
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

// RecordTokenExpiryWarningSent records a successful Telegram delivery.
func (s *IntegrationRepo) RecordTokenExpiryWarningSent(ctx context.Context, w TokenExpiryWarning, now time.Time) error {
	ref := fmt.Sprintf("%s:%d:%d", w.Kind, w.TokenID, w.ExpiresAt.Unix())
	var carID any
	if w.CarID > 0 {
		carID = w.CarID
	}
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO retention_events
			(event_key, user_id, car_id, event, surface, occurred_at, target)
		VALUES (?, ?, ?, 'token_expiry_warning', 'telegram', ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		tokenExpiryWarningEventPrefix+ref, w.UserID, carID, retentionTimestamp(now), tokenExpiryWarningTargetPrefix+ref)
	return err
}
