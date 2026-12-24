package store

import (
	"context"

	"database/sql"

	"errors"
	"net/url"
	"regexp"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

const BetaClosedMessage = "Закрытая бета. Для доступа откройте ссылку-приглашение в Telegram."

var (
	ErrBetaClosed         = errors.New("Telegram account has not joined the beta")
	ErrInviteInvalid      = errors.New("invitation is invalid or already used")
	ErrInviteRedeemed     = errors.New("invitation already redeemed")
	ErrInviteRevoked      = errors.New("invitation revoked")
	ErrInviteQuota        = errors.New("invitation quota exhausted")
	ErrInvitesUnavailable = errors.New("Telegram invitations unavailable")
	telegramUsername      = regexp.MustCompile(`^[a-zA-Z0-9_]{5,32}$`)
)

func (s *AccountRepo) AdmitTelegramUser(ctx context.Context, telegramID int64, name, code string) (domain.User, error) {
	if telegramID <= 0 {
		return domain.User{}, errInvalidTelegram
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.User{}, err
	}
	defer tx.Rollback()

	var id domain.UserID
	err = tx.QueryRowContext(ctx, `SELECT id FROM users WHERE telegram_id = ?`, telegramID).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		if code == "" {
			return domain.User{}, ErrBetaClosed
		}
		var unused bool
		cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
		if err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (SELECT 1 FROM beta_invites
			               WHERE code = ? AND redeemed_by IS NULL AND revoked_at IS NULL AND created_at > ?)`, linkDigest(code), cutoff).Scan(&unused); err != nil {
			return domain.User{}, err
		}
		if !unused {
			return domain.User{}, ErrInviteInvalid
		}
		id, err = s.ensureUser(ctx, tx, telegramID, strings.TrimSpace(name))
		if err != nil {
			return domain.User{}, err
		}
		res, err := tx.ExecContext(ctx, `
			UPDATE beta_invites
			SET redeemed_by = ?, redeemed_at = ?
			WHERE code = ? AND redeemed_by IS NULL AND revoked_at IS NULL AND created_at > ?`,
			id, domain.Timestamp(), linkDigest(code), cutoff)
		if err != nil {
			return domain.User{}, err
		}
		if n, err := res.RowsAffected(); err != nil {
			return domain.User{}, err
		} else if n == 0 {
			return domain.User{}, ErrInviteInvalid
		}
	} else if err != nil {
		return domain.User{}, err
	} else if name = strings.TrimSpace(name); name != "" {
		if _, err := tx.ExecContext(ctx, `UPDATE users SET display_name = ?, updated_at = ? WHERE id = ? AND display_name <> ?`, name, domain.Timestamp(), id, name); err != nil {
			return domain.User{}, err
		}
	}
	user, err := s.queryUser(ctx, tx, id)
	if err != nil {
		return domain.User{}, err
	}
	return user, tx.Commit()
}

type InviteStatus struct {
	Remaining *int `json:"remaining"`
	Quota     *int `json:"quota"`
}

type FriendInvite struct {
	ID         int64   `json:"id"`
	CreatedAt  string  `json:"createdAt"`
	RedeemedAt *string `json:"redeemedAt"`
	RevokedAt  *string `json:"revokedAt"`
}

type IssuedInvite struct {
	ID       int64  `json:"id"`
	URL      string `json:"url"`
	ShareURL string `json:"shareUrl"`
	InviteStatus
}

type Invitations struct {
	store           *Store
	adminTelegramID int64
	username        string
}

func NewInvitations(s *Store, adminTelegramID int64, username string) (*Invitations, error) {
	username = strings.TrimPrefix(strings.TrimSpace(username), "@")
	if username != "" && !telegramUsername.MatchString(username) {
		return nil, errors.New("TELEGRAM_BOT_USERNAME must be a Telegram username")
	}
	return &Invitations{store: s, adminTelegramID: adminTelegramID, username: username}, nil
}

func (s *Invitations) Available() bool { return s != nil && s.username != "" }

func (s *Invitations) Username() string {
	if s == nil {
		return ""
	}
	return s.username
}

const devGuestRequestKey = "dev-bypass"

func (s *Invitations) quota(ctx context.Context, db rowQuerier, id domain.UserID) (InviteStatus, error) {
	user, err := s.store.queryUser(ctx, db, id)
	if err != nil {
		return InviteStatus{}, err
	}
	if user.TelegramID == s.adminTelegramID {
		return InviteStatus{}, nil
	}
	return InviteStatus{Remaining: user.InvitesLeft, Quota: user.Access.InviteQuota()}, nil
}

// List returns the issuer's invitation history without codes or recipient data.
func (s *Invitations) List(ctx context.Context, id domain.UserID) ([]FriendInvite, error) {
	if !s.Available() {
		return nil, ErrInvitesUnavailable
	}
	return queryItems(ctx, s.store.DB, func(row scanner) (FriendInvite, error) {
		var item FriendInvite
		err := row.Scan(&item.ID, &item.CreatedAt, &item.RedeemedAt, &item.RevokedAt)
		return item, err
	}, `
		SELECT id, created_at, redeemed_at, revoked_at FROM beta_invites
		WHERE creator_id = ? AND request_key <> ? ORDER BY id DESC`, id, devGuestRequestKey)
}

func (s *Invitations) Status(ctx context.Context, id domain.UserID) (InviteStatus, error) {
	if !s.Available() {
		return InviteStatus{}, ErrInvitesUnavailable
	}
	return s.quota(ctx, s.store.DB, id)
}

func (s *Invitations) Create(ctx context.Context, id domain.UserID, key string) (IssuedInvite, error) {
	if !s.Available() {
		return IssuedInvite{}, ErrInvitesUnavailable
	}
	tx, err := s.store.DB.BeginTx(ctx, nil)
	if err != nil {
		return IssuedInvite{}, err
	}
	defer tx.Rollback()
	status, err := s.quota(ctx, tx, id)
	if err != nil {
		return IssuedInvite{}, err
	}
	if status.Quota != nil && *status.Quota == 0 {
		return IssuedInvite{}, ErrInviteQuota
	}
	var inviteID int64
	var stored, created string
	var revoked bool
	cutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	err = tx.QueryRowContext(ctx, `
		SELECT id, code, created_at, revoked_at IS NOT NULL OR created_at <= ?
		FROM beta_invites WHERE creator_id = ? AND request_key = ?`, cutoff, id, key).Scan(&inviteID, &stored, &created, &revoked)
	if err == nil {
		code := s.store.inviteCode(id, 0, key, created)
		if revoked || linkDigest(code) != stored {
			return IssuedInvite{}, ErrInviteRevoked
		}
		return s.link(inviteID, code, status), tx.Commit()
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return IssuedInvite{}, err
	}
	if status.Remaining != nil && *status.Remaining == 0 {
		return IssuedInvite{}, ErrInviteQuota
	}
	created = domain.Timestamp()
	code := s.store.inviteCode(id, 0, key, created)
	err = tx.QueryRowContext(ctx, `
		INSERT INTO beta_invites (code, creator_id, request_key, created_at)
		VALUES (?, ?, ?, ?) RETURNING id`, linkDigest(code), id, key, created).Scan(&inviteID)
	if err != nil {
		return IssuedInvite{}, err
	}
	if status.Remaining != nil {
		*status.Remaining = *status.Remaining - 1
	}
	if err := tx.Commit(); err != nil {
		return IssuedInvite{}, err
	}
	return s.link(inviteID, code, status), nil
}

func (s *Invitations) link(id int64, code string, status InviteStatus) IssuedInvite {
	link := "https://t.me/" + s.username + "?start=inv_" + code
	return IssuedInvite{ID: id, URL: link, ShareURL: "https://t.me/share/url?" + url.Values{"url": {link}}.Encode(), InviteStatus: status}
}
