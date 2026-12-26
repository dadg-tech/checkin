package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type AdminSummary struct {
	Users           int `json:"users"`
	ClubMembers     int `json:"clubMembers"`
	InvitedGuests   int `json:"invitedGuests"`
	ReadOnlyUsers   int `json:"readOnlyUsers"`
	ActiveInvites   int `json:"activeInvites"`
	RedeemedInvites int `json:"redeemedInvites"`
	RevokedInvites  int `json:"revokedInvites"`
}

type AdminUser struct {
	ID             domain.UserID       `json:"id"`
	TelegramID     int64               `json:"telegramId"`
	DisplayName    string              `json:"displayName"`
	Whitelisted    bool                `json:"whitelisted"`
	WhitelistNote  string              `json:"whitelistNote"`
	AccessStatus   domain.AccessStatus `json:"accessStatus"`
	AccessSource   domain.AccessSource `json:"accessSource"`
	ActiveCarCount int                 `json:"activeCarCount"`
	CreatedAt      string              `json:"createdAt"`
}

type AdminIdentity struct {
	TelegramID  int64  `json:"telegramId"`
	DisplayName string `json:"displayName"`
}

type AdminInvite struct {
	Expired    bool           `json:"expired,omitempty"`
	ID         int64          `json:"id"`
	Creator    AdminIdentity  `json:"creator"`
	RedeemedBy *AdminIdentity `json:"redeemedBy"`
	CreatedAt  string         `json:"createdAt"`
	RedeemedAt *string        `json:"redeemedAt"`
	RevokedAt  *string        `json:"revokedAt"`
}

func (s *OpsRepo) AdminSummary(ctx context.Context) (AdminSummary, error) {
	var summary AdminSummary
	clubIDs := make([]int64, 0, len(s.envWhitelist)+1)
	clubIDs = append(clubIDs, s.ownerTelegramID)
	for id := range s.envWhitelist {
		clubIDs = append(clubIDs, id)
	}
	pinned, err := json.Marshal(clubIDs)
	if err != nil {
		return summary, err
	}
	pinnedInSQL := `SELECT value FROM json_each(?)`
	if s.IsPostgres() {
		pinnedInSQL = `SELECT (value)::BIGINT FROM jsonb_array_elements_text((?)::jsonb) AS t(value)`
	}
	err = s.DB.QueryRowContext(ctx, `
		SELECT
		    COUNT(*),
		    COUNT(*) FILTER (WHERE club),
		    COUNT(*) FILTER (WHERE NOT club AND invited),
		    COUNT(*) FILTER (WHERE NOT club AND NOT invited)
		FROM (
		    SELECT (telegram_id IN (`+pinnedInSQL+`) OR whitelisted = 1 OR channel_member = 1) AS club,
		           `+activeGuestSQL+` AS invited
		    FROM users u WHERE telegram_id IS NOT NULL
		) AS summary_rows`, string(pinned)).Scan(&summary.Users, &summary.ClubMembers, &summary.InvitedGuests, &summary.ReadOnlyUsers)
	if err != nil {
		return summary, err
	}
	inviteCutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	err = s.DB.QueryRowContext(ctx, `
		SELECT COUNT(*) FILTER (WHERE redeemed_by IS NULL AND revoked_at IS NULL AND created_at > ?),
		       COUNT(redeemed_by), COUNT(revoked_at)
		FROM beta_invites WHERE request_key <> ?`, inviteCutoff, devGuestRequestKey).
		Scan(&summary.ActiveInvites, &summary.RedeemedInvites, &summary.RevokedInvites)
	return summary, err
}

func (s *OpsRepo) AdminUsers(ctx context.Context, search string, offset, limit int) ([]AdminUser, error) {
	query := `
		SELECT u.id, u.telegram_id, u.display_name, u.whitelisted, u.whitelist_note,
		       u.channel_member, u.created_at,
		       ` + activeGuestSQL + `,
		       (SELECT COUNT(*) FROM cars WHERE user_id = u.id AND archived_at IS NULL)
		FROM users u WHERE u.telegram_id IS NOT NULL ORDER BY u.id DESC`
	needle := strings.ToLower(strings.TrimSpace(search))
	var args []any
	if needle == "" {
		query += " LIMIT ? OFFSET ?"
		args = []any{limit, offset}
	}
	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	users := make([]AdminUser, 0)
	for len(users) < limit && rows.Next() {
		var user AdminUser
		var whitelisted, channel int
		var invited bool
		if err := rows.Scan(&user.ID, &user.TelegramID, &user.DisplayName, &whitelisted, &user.WhitelistNote,
			&channel, &user.CreatedAt, &invited, &user.ActiveCarCount); err != nil {
			return nil, err
		}
		isWhitelisted := whitelisted == 1 || s.envWhitelist[user.TelegramID]
		access := domain.ResolveAccess(domain.AccessInput{
			TelegramID: user.TelegramID, OwnerTelegramID: s.ownerTelegramID,
			Whitelisted: isWhitelisted, ChannelMember: channel == 1, HasActiveInvite: invited,
		})
		user.Whitelisted = isWhitelisted
		user.AccessStatus = access.Status
		user.AccessSource = access.Source
		// SQLite's built-in lower() is ASCII-only. Paginate after matching Cyrillic names.
		if needle != "" {
			if !strings.Contains(strings.ToLower(user.DisplayName), needle) &&
				!strings.Contains(strconv.FormatInt(user.TelegramID, 10), needle) {
				continue
			}
			if offset > 0 {
				offset--
				continue
			}
		}
		users = append(users, user)
	}
	return users, rows.Err()
}

func (s *OpsRepo) AdminInvites(ctx context.Context, offset, limit int) ([]AdminInvite, error) {
	inviteCutoff := time.Now().UTC().Add(-7 * 24 * time.Hour).Format(time.RFC3339Nano)
	rows, err := s.DB.QueryContext(ctx, `
		SELECT i.id, i.created_at, i.redeemed_at, i.revoked_at,
		       i.redeemed_at IS NULL AND i.revoked_at IS NULL AND i.created_at <= ?,
		       COALESCE(c.telegram_id, 0), COALESCE(c.display_name, 'Аккаунт удалён'),
		       r.telegram_id, COALESCE(r.display_name, '')
		FROM beta_invites i
		LEFT JOIN users c ON c.id = i.creator_id
		LEFT JOIN users r ON r.id = i.redeemed_by
		WHERE i.request_key <> ?
		ORDER BY i.id DESC LIMIT ? OFFSET ?`, inviteCutoff, devGuestRequestKey, limit, offset)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	invites := make([]AdminInvite, 0)
	for rows.Next() {
		var invite AdminInvite
		var telegramID *int64
		var name string
		if err := rows.Scan(&invite.ID, &invite.CreatedAt, &invite.RedeemedAt, &invite.RevokedAt, &invite.Expired,
			&invite.Creator.TelegramID, &invite.Creator.DisplayName, &telegramID, &name); err != nil {
			return nil, err
		}
		if telegramID != nil {
			invite.RedeemedBy = &AdminIdentity{TelegramID: *telegramID, DisplayName: name}
		}
		invites = append(invites, invite)
	}
	return invites, rows.Err()
}

func (s *OpsRepo) RevokeInvite(ctx context.Context, id int64) error {
	var redeemed bool
	err := s.DB.QueryRowContext(ctx, `
		UPDATE beta_invites
		SET revoked_at = CASE WHEN redeemed_by IS NULL THEN COALESCE(revoked_at, ?) END
		WHERE id = ? RETURNING redeemed_by IS NOT NULL`, domain.Timestamp(), id).Scan(&redeemed)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		return ErrNotFound
	case err != nil:
		return err
	case redeemed:
		return ErrInviteRedeemed
	default:
		return nil
	}
}
