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

// ClaimTokenExpiryWarnings atomically reserves each due warning in
// retention_events, so concurrent or repeated checks send it only once.
func (s *IntegrationRepo) ClaimTokenExpiryWarnings(ctx context.Context, now time.Time) ([]TokenExpiryWarning, error) {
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
	claimed := make([]TokenExpiryWarning, 0, len(candidates))
	for _, w := range candidates {
		var carID any
		if w.CarID > 0 {
			carID = w.CarID
		}
		result, err := s.DB.ExecContext(ctx, `
			INSERT INTO retention_events
				(event_key, user_id, car_id, event, surface, occurred_at, target)
			VALUES (?, ?, ?, 'token_expiry_warning', 'telegram', ?, ?)
			ON CONFLICT(event_key) DO NOTHING`,
			tokenExpiryWarningEventKey(w), w.UserID, carID, retentionTimestamp(now), tokenExpiryWarningKey(w))
		if err != nil {
			return nil, err
		}
		affected, err := result.RowsAffected()
		if err != nil {
			return nil, err
		}
		if affected == 1 {
			claimed = append(claimed, w)
		}
	}
	return claimed, nil
}

// ReleaseTokenExpiryWarning lets a failed Telegram delivery retry on the next check.
func (s *IntegrationRepo) ReleaseTokenExpiryWarning(ctx context.Context, w TokenExpiryWarning) error {
	_, err := s.DB.ExecContext(ctx, `
		DELETE FROM retention_events WHERE event_key = ? AND event = 'token_expiry_warning'`,
		tokenExpiryWarningEventKey(w))
	return err
}
