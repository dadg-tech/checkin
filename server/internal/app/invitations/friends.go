package invitations

import (
	"context"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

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

type HistoryReader interface {
	Status(context.Context, domain.UserID) (InviteStatus, error)
	List(context.Context, domain.UserID) ([]FriendInvite, error)
}

type History struct {
	InviteStatus
	Invites []FriendInvite `json:"invites"`
}

func FriendHistory(ctx context.Context, repo HistoryReader, user domain.UserID) (History, error) {
	status, err := repo.Status(ctx, user)
	if err != nil {
		return History{}, err
	}
	items, err := repo.List(ctx, user)
	if err != nil {
		return History{}, err
	}
	return History{InviteStatus: status, Invites: items}, nil
}

type Issuer interface {
	Create(context.Context, domain.UserID, string) (IssuedInvite, error)
}

var ErrMissingKey = errors.New("invitation key required")

func IssueFriend(ctx context.Context, repo Issuer, user domain.UserID, channel, key string) (IssuedInvite, error) {
	if strings.TrimSpace(key) == "" {
		return IssuedInvite{}, ErrMissingKey
	}
	return repo.Create(ctx, user, channel+":"+key)
}
