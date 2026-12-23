package store

import (
	"context"
	"database/sql"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

const claimedUserSQL = `(u.telegram_id IS NOT NULL OR EXISTS (SELECT 1 FROM dadg_identities d WHERE d.user_id = u.id))`

var (
	errInvalidDADGIdentity = errors.New("DADG ID issuer and subject are required")
	// ErrDADGIdentityTaken means the DADG identity is already linked to another account.
	ErrDADGIdentityTaken = errors.New("DADG ID identity already linked to another account")
	// ErrDADGAlreadyLinked means the account already has a different DADG identity for the issuer.
	ErrDADGAlreadyLinked = errors.New("account already linked to another DADG ID identity")
)

// HasDADGIdentity reports whether the account already linked a DADG identity for the issuer.
func (s *Store) HasDADGIdentity(ctx context.Context, userID domain.UserID, issuer string) (bool, error) {
	var one int
	err := s.DB.QueryRowContext(ctx, `
		SELECT 1 FROM dadg_identities WHERE user_id = ? AND issuer = ? LIMIT 1`,
		userID, issuer).Scan(&one)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil && strings.Contains(err.Error(), "dadg_identities") {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// LinkDADGIdentity links a DADG identity to an existing account. Relinking the
// same (issuer, subject) to the same account is idempotent.
func (s *Store) LinkDADGIdentity(ctx context.Context, userID domain.UserID, issuer, subject string) error {
	if strings.TrimSpace(issuer) == "" || strings.TrimSpace(subject) == "" {
		return errInvalidDADGIdentity
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	now := domain.Timestamp()
	res, err := tx.ExecContext(ctx, `
		INSERT INTO dadg_identities (issuer, subject, user_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?)
		ON CONFLICT DO NOTHING`, issuer, subject, userID, now, now)
	if err != nil {
		return err
	}
	inserted, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if inserted == 1 {
		return tx.Commit()
	}

	var existingUserID domain.UserID
	err = tx.QueryRowContext(ctx, `
		SELECT user_id FROM dadg_identities WHERE issuer = ? AND subject = ?`,
		issuer, subject).Scan(&existingUserID)
	switch {
	case err == nil:
		if existingUserID != userID {
			return ErrDADGIdentityTaken
		}
		if _, err := tx.ExecContext(ctx, `
			UPDATE dadg_identities SET updated_at = ? WHERE issuer = ? AND subject = ?`,
			now, issuer, subject); err != nil {
			return err
		}
		return tx.Commit()
	case !errors.Is(err, sql.ErrNoRows):
		return err
	}

	var existingSubject string
	err = tx.QueryRowContext(ctx, `
		SELECT subject FROM dadg_identities WHERE user_id = ? AND issuer = ?`,
		userID, issuer).Scan(&existingSubject)
	switch {
	case err == nil:
		return ErrDADGAlreadyLinked
	case !errors.Is(err, sql.ErrNoRows):
		return err
	}
	return ErrDADGIdentityTaken
}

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
