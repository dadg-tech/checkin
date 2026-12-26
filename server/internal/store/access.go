package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/base64"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

// An invitation or history transfer grants guest access until the recipient
// first subscribes. The inviter's current membership never affects the guest.
const activeGuestSQL = `u.has_joined_channel = 0 AND (
	u.history_guest_at IS NOT NULL OR EXISTS (
		SELECT 1 FROM beta_invites WHERE redeemed_by = u.id AND revoked_at IS NULL
	)
)`

func (s *AccountRepo) GrantWhitelist(ctx context.Context, telegramID int64) error {
	if telegramID <= 0 {
		return errInvalidTelegram
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	id, err := s.ensureUser(ctx, tx, telegramID, "")
	if err != nil {
		return err
	}
	if _, err = tx.ExecContext(ctx, `
		UPDATE users SET whitelisted = 1, updated_at = ? WHERE id = ?`, domain.Timestamp(), id); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *AccountRepo) SetWhitelist(ctx context.Context, id domain.UserID, on bool, note *string) error {
	flag := 0
	if on {
		flag = 1
	}
	noteSQL := "whitelist_note"
	args := []any{flag, domain.Timestamp(), id}
	if note != nil {
		noteSQL = "?"
		args = []any{flag, strings.TrimSpace(*note), domain.Timestamp(), id}
	}
	result, err := s.DB.ExecContext(ctx, `
		UPDATE users SET whitelisted = ?, whitelist_note = `+noteSQL+`, updated_at = ?
		WHERE id = ? AND telegram_id IS NOT NULL`, args...)
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func (s *AccountRepo) UserByTelegram(ctx context.Context, telegramID int64) (domain.User, error) {
	var id domain.UserID
	err := s.DB.QueryRowContext(ctx, `SELECT id FROM users WHERE telegram_id = ?`, telegramID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return domain.User{}, ErrNotFound
	}
	if err != nil {
		return domain.User{}, err
	}
	return s.queryUser(ctx, s.DB, id)
}

type ChannelCache struct {
	Exists    bool
	Member    bool
	CheckedAt string
}

func (s *AccountRepo) ChannelCache(ctx context.Context, telegramID int64) (ChannelCache, error) {
	var member int
	var checked sql.NullString
	err := s.DB.QueryRowContext(ctx, `
		SELECT channel_member, channel_checked_at FROM users WHERE telegram_id = ?`, telegramID).
		Scan(&member, &checked)
	if errors.Is(err, sql.ErrNoRows) {
		return ChannelCache{}, nil
	}
	if err != nil {
		return ChannelCache{}, err
	}
	return ChannelCache{Exists: true, Member: member == 1, CheckedAt: checked.String}, nil
}

const saveChannelMemberSQL = `
	UPDATE users SET channel_member = ?1, has_joined_channel = CASE WHEN CAST(?1 AS BIGINT) = 1 THEN 1 ELSE has_joined_channel END,
	                 channel_checked_at = ?2, updated_at = ?2
	WHERE telegram_id = ?3`

func (s *AccountRepo) SaveChannelMember(ctx context.Context, telegramID int64, member bool, checkedAt string) error {
	_, err := s.DB.ExecContext(ctx, saveChannelMemberSQL, flagInt(member), checkedAt, telegramID)
	return err
}

// SaveChannelMemberIfUnchanged discards a slow lookup if a Telegram event
// changed the cache while the request was in flight.
func (s *AccountRepo) SaveChannelMemberIfUnchanged(ctx context.Context, telegramID int64, member bool, checkedAt string, previous ChannelCache) (bool, error) {
	result, err := s.DB.ExecContext(ctx, saveChannelMemberSQL+`
		AND channel_member = ?4 AND COALESCE(channel_checked_at, '') = ?5`,
		flagInt(member), checkedAt, telegramID, flagInt(previous.Member), previous.CheckedAt)
	if err != nil {
		return false, err
	}
	count, err := result.RowsAffected()
	return count == 1, err
}

// EnsureDevGuest creates a local-only account that can record one car.
// Production Telegram login does not call it.
func (s *AccountRepo) EnsureDevGuest(ctx context.Context, telegramID int64, name string) (domain.User, error) {
	user, err := s.owner.EnsureUserWithDefaultCar(ctx, telegramID, name)
	if err != nil || user.Access.AllowsWrite() {
		return user, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.User{}, err
	}
	defer tx.Rollback()
	var random [8]byte
	if _, err = rand.Read(random[:]); err != nil {
		return domain.User{}, err
	}
	code := base64.RawURLEncoding.EncodeToString(random[:])[:10]
	now := domain.Timestamp()
	if _, err = tx.ExecContext(ctx, `
		INSERT INTO beta_invites (code, creator_id, request_key, redeemed_by, created_at, redeemed_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (creator_id, request_key) DO NOTHING`,
		linkDigest(code), user.ID, devGuestRequestKey, user.ID, now, now); err != nil {
		return domain.User{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.User{}, err
	}
	return s.queryUser(ctx, s.DB, user.ID)
}

// HasDevGuestGrant identifies the self-issued invite created by local login.
func (s *AccountRepo) HasDevGuestGrant(ctx context.Context, userID domain.UserID) (bool, error) {
	var granted bool
	err := s.DB.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM beta_invites WHERE creator_id = ? AND redeemed_by = creator_id
		AND request_key = ? AND revoked_at IS NULL)`, userID, devGuestRequestKey).Scan(&granted)
	return granted, err
}
