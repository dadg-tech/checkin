package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

const claimedUserSQL = `(u.telegram_id IS NOT NULL OR EXISTS (SELECT 1 FROM dadg_identities d WHERE d.user_id = u.id))`

var errInvalidDADGIdentity = errors.New("DADG ID issuer and subject are required")

// FindDADGUser returns an existing account keyed strictly on exact (issuer, subject).
func (s *Store) FindDADGUser(ctx context.Context, issuer, subject string) (domain.User, error) {
	if strings.TrimSpace(issuer) == "" || strings.TrimSpace(subject) == "" {
		return domain.User{}, errInvalidDADGIdentity
	}
	var userID domain.UserID
	err := s.DB.QueryRowContext(ctx, `
		SELECT user_id FROM dadg_identities WHERE issuer = ? AND subject = ?`,
		issuer, subject).Scan(&userID)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.User{}, ErrNotFound
	}
	if err != nil {
		return domain.User{}, err
	}
	return s.User(ctx, userID)
}

// EnsureDADGUserWithDefaultCar looks up or creates a local account keyed strictly on exact (issuer, subject).
func (s *Store) EnsureDADGUserWithDefaultCar(ctx context.Context, issuer, subject, displayName string) (domain.User, error) {
	displayName = strings.TrimSpace(displayName)
	if strings.TrimSpace(issuer) == "" || strings.TrimSpace(subject) == "" {
		return domain.User{}, errInvalidDADGIdentity
	}

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.User{}, err
	}
	defer tx.Rollback()

	now := domain.Timestamp()
	var userID domain.UserID
	err = tx.QueryRowContext(ctx, `
		SELECT user_id FROM dadg_identities WHERE issuer = ? AND subject = ?`,
		issuer, subject).Scan(&userID)
	switch {
	case err == nil:
		if _, err := tx.ExecContext(ctx, `
			UPDATE dadg_identities SET updated_at = ? WHERE issuer = ? AND subject = ?`,
			now, issuer, subject); err != nil {
			return domain.User{}, err
		}
	case errors.Is(err, sql.ErrNoRows):
		if displayName == "" {
			displayName = "DADG ID"
		}
		if err := tx.QueryRowContext(ctx, `
			INSERT INTO users (telegram_id, display_name, created_at, updated_at)
			VALUES (NULL, ?, ?, ?)
			RETURNING id`, displayName, now, now).Scan(&userID); err != nil {
			return domain.User{}, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO dadg_identities (issuer, subject, user_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?)`, issuer, subject, userID, now, now); err != nil {
			return domain.User{}, err
		}
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO cars (user_id, name, created_at, updated_at, onboarding_state)
			VALUES (?, ?, ?, ?, 'pending')`, userID, defaultCarName, now, now); err != nil {
			return domain.User{}, err
		}
	default:
		return domain.User{}, err
	}

	user, err := s.queryUser(ctx, tx, userID)
	if err != nil {
		return domain.User{}, err
	}
	return user, tx.Commit()
}
