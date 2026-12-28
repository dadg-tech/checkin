package domain

import "errors"

// ErrAccessReadOnly is returned when a write is attempted without club or guest access.
var ErrAccessReadOnly = errors.New("access read only")

// AccessStatus describes permissions independently of how access was granted.
type AccessStatus string

const (
	AccessClubMember   AccessStatus = "club_member"
	AccessInvitedGuest AccessStatus = "invited_guest"
	AccessReadOnly     AccessStatus = "read_only"
)

type AccessTier string

const (
	TierClub     AccessTier = "club"
	TierGuest    AccessTier = "guest"
	TierReadOnly AccessTier = "read_only"
)

type AccessSource string

const (
	AccessSourceOwner     AccessSource = "owner"
	AccessSourceWhitelist AccessSource = "whitelist"
	AccessSourceChannel   AccessSource = "channel"
	AccessSourceInvite    AccessSource = "invite"
	AccessSourceNone      AccessSource = "none"
)

const (
	UnlimitedCarLimit = -1
	ClubCarLimit      = 5
	FleetCarLimit     = 20
	GuestCarLimit     = 1
	ClubInviteQuota   = 2
)

type Access struct {
	Status     AccessStatus `json:"status"`
	Tier       AccessTier   `json:"tier"`
	Source     AccessSource `json:"source"`
	ChatMember bool         `json:"chatMember,omitempty"`
	CheckedAt  *string      `json:"checkedAt"`
	TributeURL string       `json:"tributeUrl,omitempty"`
}

type AccessInput struct {
	TelegramID      int64
	OwnerTelegramID int64
	Whitelisted     bool
	ChannelMember   bool
	HasActiveInvite bool
	CheckedAt       *string
	TributeURL      string
}

func ResolveAccess(in AccessInput) Access {
	switch {
	case in.TelegramID > 0 && in.TelegramID == in.OwnerTelegramID:
		return clubAccess(AccessSourceOwner, in)
	case in.Whitelisted:
		return clubAccess(AccessSourceWhitelist, in)
	case in.ChannelMember:
		return clubAccess(AccessSourceChannel, in)
	case in.HasActiveInvite:
		return Access{
			Status: AccessInvitedGuest, Tier: TierGuest, Source: AccessSourceInvite,
			CheckedAt: in.CheckedAt, TributeURL: in.TributeURL,
		}
	default:
		return Access{
			Status: AccessReadOnly, Tier: TierReadOnly, Source: AccessSourceNone,
			CheckedAt: in.CheckedAt, TributeURL: in.TributeURL,
		}
	}
}

func clubAccess(source AccessSource, in AccessInput) Access {
	return Access{
		Status: AccessClubMember, Tier: TierClub, Source: source,
		ChatMember: in.ChannelMember,
		CheckedAt:  in.CheckedAt, TributeURL: in.TributeURL,
	}
}

func (a Access) AllowsWrite() bool {
	return a.Status == AccessClubMember || a.Status == AccessInvitedGuest
}

// Role distinguishes permanent grants from a subscription without changing
// the status used by existing garage clients.
func (a Access) Role() string {
	switch a.Source {
	case AccessSourceOwner, AccessSourceWhitelist:
		return string(a.Source)
	default:
		return string(a.Status)
	}
}

func (a Access) CarLimit() int {
	switch {
	case a.Source == AccessSourceOwner:
		return UnlimitedCarLimit
	case a.Status == AccessClubMember:
		return ClubCarLimit
	case a.Status == AccessInvitedGuest:
		return GuestCarLimit
	default:
		return 0
	}
}

// InviteQuota is the lifetime number of friend invitations. The owner is unlimited.
func (a Access) InviteQuota() *int {
	switch a.Source {
	case AccessSourceOwner:
		return nil
	case AccessSourceChannel:
		return new(ClubInviteQuota)
	default:
		return new(0)
	}
}
