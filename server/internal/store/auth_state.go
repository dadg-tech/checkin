package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"

	"github.com/alexedwards/scs/postgresstore"
	"github.com/alexedwards/scs/sqlite3store"
	"github.com/alexedwards/scs/v2"
)

type SessionStore interface {
	scs.Store
	StopCleanup()
}

func (s *AccountRepo) NewSessionStore() SessionStore {
	if s.IsPostgres() {
		return postgresstore.New(s.DB)
	}
	return sqlite3store.New(s.DB)
}

type SessionAccount struct {
	Epoch      int64
	TelegramID int64
}

func (s *AccountRepo) SessionAccount(ctx context.Context, id domain.UserID) (SessionAccount, error) {
	var account SessionAccount
	err := s.DB.QueryRowContext(ctx, "SELECT session_epoch, COALESCE(telegram_id, 0) FROM users WHERE id = ?", id).
		Scan(&account.Epoch, &account.TelegramID)
	return account, authStateLookupError(err)
}

func (s *AccountRepo) IncrementSessionEpoch(ctx context.Context, id domain.UserID) error {
	_, err := s.DB.ExecContext(ctx, "UPDATE users SET session_epoch = session_epoch + 1 WHERE id = ?", id)
	return err
}

func (s *AccountRepo) ClaimMiniAppExchange(ctx context.Context, digest [sha256.Size]byte, now, expiresAt int64) (bool, error) {
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM miniapp_exchanges WHERE expires_at <= ?", now); err != nil {
		return false, err
	}
	res, err := s.DB.ExecContext(ctx, "INSERT INTO miniapp_exchanges VALUES (?, ?) ON CONFLICT DO NOTHING", digest[:], expiresAt)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n != 0, err
}

func (s *AccountRepo) ReleaseMiniAppExchange(ctx context.Context, digest [sha256.Size]byte) error {
	_, err := s.DB.ExecContext(context.WithoutCancel(ctx), "DELETE FROM miniapp_exchanges WHERE digest = ?", digest[:])
	return err
}

type DADGOIDCTransaction struct {
	Nonce         string
	Verifier      string
	StartedAt     int64
	ExpiresAt     int64
	Intent        string
	LinkUserID    domain.UserID
	ReturnTo      string
	LocalAuthTime int64
	SessionEpoch  int64
}

func (s *AccountRepo) CreateDADGOIDCTransaction(ctx context.Context, state, browserKey string, tx DADGOIDCTransaction) error {
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM dadg_oidc_transactions WHERE expires_at <= ?", tx.StartedAt); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO dadg_oidc_transactions
			(state, browser_key, nonce, verifier, started_at, expires_at, intent, link_user_id, return_to, local_auth_time, session_epoch)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		state, browserKey, tx.Nonce, tx.Verifier, tx.StartedAt, tx.ExpiresAt, tx.Intent, tx.LinkUserID, tx.ReturnTo, tx.LocalAuthTime, tx.SessionEpoch)
	return err
}

func (s *AccountRepo) ConsumeDADGOIDCTransaction(ctx context.Context, state, browserKey string) (DADGOIDCTransaction, error) {
	var tx DADGOIDCTransaction
	err := s.DB.QueryRowContext(ctx, `
		DELETE FROM dadg_oidc_transactions
		WHERE state = ? AND browser_key = ?
		RETURNING nonce, verifier, started_at, expires_at, intent, link_user_id, return_to, local_auth_time, session_epoch`,
		state, browserKey).Scan(&tx.Nonce, &tx.Verifier, &tx.StartedAt, &tx.ExpiresAt, &tx.Intent, &tx.LinkUserID, &tx.ReturnTo, &tx.LocalAuthTime, &tx.SessionEpoch)
	return tx, authStateLookupError(err)
}

type DADGLinkConfirmation struct {
	UserID       domain.UserID
	Issuer       string
	Subject      string
	ReturnTo     string
	FromHandoff  bool
	ExpiresAt    int64
	SessionEpoch int64
}

func (s *AccountRepo) CreateDADGLinkConfirmation(ctx context.Context, state, browserKey string, now int64, confirmation DADGLinkConfirmation) error {
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM dadg_link_confirmations WHERE expires_at <= ?", now); err != nil {
		return err
	}
	fromHandoff := 0
	if confirmation.FromHandoff {
		fromHandoff = 1
	}
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO dadg_link_confirmations
			(state, browser_key, user_id, issuer, subject, return_to, from_handoff, expires_at, session_epoch)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		state, browserKey, confirmation.UserID, confirmation.Issuer, confirmation.Subject, confirmation.ReturnTo,
		fromHandoff, confirmation.ExpiresAt, confirmation.SessionEpoch)
	return err
}

func (s *AccountRepo) ConsumeDADGLinkConfirmation(ctx context.Context, state, browserKey string) (DADGLinkConfirmation, error) {
	var confirmation DADGLinkConfirmation
	var fromHandoff int
	err := s.DB.QueryRowContext(ctx, `
		DELETE FROM dadg_link_confirmations WHERE state = ? AND browser_key = ?
		RETURNING user_id, issuer, subject, return_to, from_handoff, expires_at, session_epoch`,
		state, browserKey).Scan(&confirmation.UserID, &confirmation.Issuer, &confirmation.Subject, &confirmation.ReturnTo,
		&fromHandoff, &confirmation.ExpiresAt, &confirmation.SessionEpoch)
	confirmation.FromHandoff = fromHandoff != 0
	return confirmation, authStateLookupError(err)
}

type DADGLinkHandoff struct {
	UserID        domain.UserID
	ReturnTo      string
	LocalAuthTime int64
	ExpiresAt     int64
	SessionEpoch  int64
}

func (s *AccountRepo) CreateDADGLinkHandoff(ctx context.Context, tokenHash string, now int64, handoff DADGLinkHandoff) error {
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM dadg_link_handoffs WHERE expires_at <= ?", now); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `
		INSERT INTO dadg_link_handoffs (token_hash, user_id, return_to, local_auth_time, expires_at, session_epoch)
		VALUES (?, ?, ?, ?, ?, ?)`,
		tokenHash, handoff.UserID, handoff.ReturnTo, handoff.LocalAuthTime, handoff.ExpiresAt, handoff.SessionEpoch)
	return err
}

// PeekDADGLinkHandoff reads a handoff for the consent page without using it up.
func (s *AccountRepo) PeekDADGLinkHandoff(ctx context.Context, tokenHash string) (DADGLinkHandoff, error) {
	var handoff DADGLinkHandoff
	err := s.DB.QueryRowContext(ctx, `
		SELECT user_id, return_to, local_auth_time, expires_at, session_epoch
		FROM dadg_link_handoffs WHERE token_hash = ?`,
		tokenHash).Scan(&handoff.UserID, &handoff.ReturnTo, &handoff.LocalAuthTime, &handoff.ExpiresAt, &handoff.SessionEpoch)
	return handoff, authStateLookupError(err)
}

func (s *AccountRepo) ConsumeDADGLinkHandoff(ctx context.Context, tokenHash string) (DADGLinkHandoff, error) {
	var handoff DADGLinkHandoff
	err := s.DB.QueryRowContext(ctx, `
		DELETE FROM dadg_link_handoffs WHERE token_hash = ?
		RETURNING user_id, return_to, local_auth_time, expires_at, session_epoch`,
		tokenHash).Scan(&handoff.UserID, &handoff.ReturnTo, &handoff.LocalAuthTime, &handoff.ExpiresAt, &handoff.SessionEpoch)
	return handoff, authStateLookupError(err)
}

func (s *AccountRepo) ClaimDADGLinkProofJTI(ctx context.Context, issuer, jti string, now, expiresAt int64) (bool, error) {
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM dadg_link_proof_jtis WHERE expires_at <= ?", now); err != nil {
		return false, err
	}
	res, err := s.DB.ExecContext(ctx, `
		INSERT INTO dadg_link_proof_jtis (issuer, jti, expires_at) VALUES (?, ?, ?)
		ON CONFLICT DO NOTHING`, issuer, jti, expiresAt)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func authStateLookupError(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}
