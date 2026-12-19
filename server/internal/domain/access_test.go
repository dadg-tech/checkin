package domain

import "testing"

func TestResolveAccess(t *testing.T) {
	t.Parallel()
	checked := "2026-12-12T12:00:00Z"
	base := AccessInput{TelegramID: 42, CheckedAt: &checked, TributeURL: "https://tribute.example/club"}

	owner := base
	owner.OwnerTelegramID = 42
	owner.Whitelisted = true
	got := ResolveAccess(owner)
	if got.Status != AccessClubMember || got.Tier != TierClub || got.Source != AccessSourceOwner ||
		got.CarLimit() != UnlimitedCarLimit || got.ChatMember || got.Role() != "owner" || got.InviteQuota() != nil {
		t.Fatalf("owner = %+v", got)
	}

	whitelisted := base
	whitelisted.Whitelisted = true
	whitelisted.ChannelMember = true
	got = ResolveAccess(whitelisted)
	if got.Status != AccessClubMember || got.Source != AccessSourceWhitelist || got.Role() != "whitelist" ||
		got.TributeURL != base.TributeURL || got.CheckedAt == nil || *got.CheckedAt != checked || !got.ChatMember {
		t.Fatalf("whitelist = %+v", got)
	}

	channel := base
	channel.ChannelMember = true
	channel.HasActiveInvite = true
	got = ResolveAccess(channel)
	if got.Status != AccessClubMember || got.Source != AccessSourceChannel || !got.ChatMember || got.Role() != "club_member" {
		t.Fatalf("channel beats invite: %+v", got)
	}

	guest := base
	guest.HasActiveInvite = true
	got = ResolveAccess(guest)
	if got.Status != AccessInvitedGuest || got.Tier != TierGuest || got.Source != AccessSourceInvite ||
		got.CarLimit() != GuestCarLimit || !got.AllowsWrite() || got.Role() != "invited_guest" {
		t.Fatalf("guest = %+v", got)
	}

	readonly := base
	got = ResolveAccess(readonly)
	if got.Status != AccessReadOnly || got.Tier != TierReadOnly || got.Source != AccessSourceNone ||
		got.AllowsWrite() || got.Role() != "read_only" || got.CarLimit() != 0 {
		t.Fatalf("read only = %+v", got)
	}

	// Leaving the club does not depend on who issued the invite.
	former := base
	former.HasActiveInvite = true
	former.ChannelMember = false
	former.Whitelisted = false
	if got = ResolveAccess(former); got.Status != AccessInvitedGuest {
		t.Fatalf("invited guest stays after the inviter leaves the channel: %+v", got)
	}
}
