package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

func newShareToken() (string, error) {
	var raw [32]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(raw[:]), nil
}

func (s *DossierRepo) DossierActive(ctx context.Context) (bool, error) {
	if err := s.requireOwner(ctx); err != nil {
		return false, err
	}
	var active bool
	cutoff := time.Now().UTC().Add(-30 * 24 * time.Hour).Format(time.RFC3339Nano)
	err := s.DB.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM dossier_shares d WHERE d.car_id = c.id
			AND d.created_at > ?)
		FROM cars c WHERE c.id = ? AND c.user_id = ?`, cutoff, s.scope.CarID, s.scope.UserID).Scan(&active)
	if errors.Is(err, sql.ErrNoRows) {
		return false, ErrNotFound
	}
	return active, err
}

// Pricing is an opt-in capability encoded in the token before hashing.
const pricedDossierPrefix = "priced_"

func (s *DossierRepo) ShareDossier(ctx context.Context) (string, error) {
	return s.ShareDossierWithAmounts(ctx, false)
}

func (s *DossierRepo) ShareDossierWithAmounts(ctx context.Context, showAmounts bool) (string, error) {
	if err := s.requireOwner(ctx); err != nil {
		return "", err
	}
	token, err := newShareToken()
	if err != nil {
		return "", err
	}
	if showAmounts {
		token = pricedDossierPrefix + token
	}
	var carID domain.CarID
	err = s.DB.QueryRowContext(ctx, `
        INSERT INTO dossier_shares (car_id, token, created_at)
        SELECT id, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
        ON CONFLICT (car_id) DO UPDATE SET token = excluded.token, created_at = excluded.created_at
        RETURNING car_id`, linkDigest(token), domain.Timestamp(), s.scope.CarID, s.scope.UserID).Scan(&carID)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return token, nil
}

func (s *DossierRepo) RevokeDossier(ctx context.Context) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
        DELETE FROM dossier_shares WHERE car_id = (SELECT id FROM cars WHERE id = ? AND user_id = ?)`,
		s.scope.CarID, s.scope.UserID)
	return err
}
