package store

import (
	"context"
	"database/sql"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

type AutomationToken struct {
	ID        int64                  `json:"id"`
	Name      string                 `json:"name"`
	Scope     domain.AutomationScope `json:"scope"`
	CreatedAt time.Time              `json:"createdAt"`
	ExpiresAt time.Time              `json:"expiresAt"`
}

type AutomationTokenAuth struct {
	TokenID    int64
	Scope      domain.CarScope
	TokenScope domain.AutomationScope
}

func (s *IntegrationRepo) IssueAutomationToken(ctx context.Context, scope domain.CarScope, name string, tokenScope domain.AutomationScope, digest []byte, now time.Time) (AutomationToken, error) {
	item := AutomationToken{
		Name:      name,
		Scope:     tokenScope,
		CreatedAt: now.UTC().Truncate(time.Second),
	}
	item.ExpiresAt = item.CreatedAt.Add(90 * 24 * time.Hour)
	err := s.DB.QueryRowContext(ctx, `
		INSERT INTO automation_tokens (user_id, car_id, name, scope, digest, created_at, expires_at)
		SELECT user_id, id, ?, ?, ?, ?, ? FROM cars
		WHERE user_id = ? AND id = ? AND archived_at IS NULL RETURNING id`,
		name, tokenScope, digest, item.CreatedAt.Unix(), item.ExpiresAt.Unix(), scope.UserID, scope.CarID).Scan(&item.ID)
	if errors.Is(err, sql.ErrNoRows) {
		return AutomationToken{}, ErrNotFound
	}
	return item, err
}

func (s *IntegrationRepo) AutomationTokens(ctx context.Context, scope domain.CarScope, now time.Time) ([]AutomationToken, error) {
	return queryItems(ctx, s.DB, func(row scanner) (AutomationToken, error) {
		var item AutomationToken
		var created, expires int64
		if err := row.Scan(&item.ID, &item.Name, &item.Scope, &created, &expires); err != nil {
			return item, err
		}
		item.CreatedAt = time.Unix(created, 0).UTC()
		item.ExpiresAt = time.Unix(expires, 0).UTC()
		return item, nil
	}, `
		SELECT id, name, scope, created_at, expires_at
		FROM automation_tokens
		WHERE user_id = ? AND car_id = ? AND expires_at > ?
		ORDER BY id DESC`, scope.UserID, scope.CarID, now.Unix())
}

func (s *IntegrationRepo) RevokeAutomationToken(ctx context.Context, scope domain.CarScope, id int64) error {
	_, err := s.DB.ExecContext(ctx, `
		DELETE FROM automation_tokens WHERE user_id = ? AND car_id = ? AND id = ?`,
		scope.UserID, scope.CarID, id)
	return err
}

func (s *IntegrationRepo) AuthenticateAutomationToken(ctx context.Context, digest []byte, now time.Time) (AutomationTokenAuth, error) {
	var auth AutomationTokenAuth
	err := s.DB.QueryRowContext(ctx, `
		SELECT t.id, t.user_id, t.car_id, t.scope
		FROM automation_tokens AS t
		JOIN cars AS c ON c.id = t.car_id AND c.user_id = t.user_id
		JOIN users AS u ON u.id = t.user_id
		WHERE t.digest = ? AND t.expires_at > ? AND c.archived_at IS NULL AND u.telegram_id > 0`,
		digest, now.Unix()).Scan(&auth.TokenID, &auth.Scope.UserID, &auth.Scope.CarID, &auth.TokenScope)
	if errors.Is(err, sql.ErrNoRows) {
		return AutomationTokenAuth{}, ErrNotFound
	}
	if err == nil {
		_, err = s.DB.ExecContext(ctx, `UPDATE automation_tokens SET last_used_at = ?
			WHERE digest = ? AND (last_used_at IS NULL OR last_used_at <= ?)`, now.Unix(), digest, now.Unix()-60)
	}
	return auth, err
}
