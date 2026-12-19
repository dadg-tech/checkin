package access

import (
	"context"

	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

type TelegramChecker struct {
	Bot    *bot.Bot
	ChatID int64
}

func (c TelegramChecker) Member(ctx context.Context, telegramID int64) (bool, error) {
	member, err := c.Bot.GetChatMember(ctx, &bot.GetChatMemberParams{ChatID: c.ChatID, UserID: telegramID})
	// An API error (including 400 on lost admin rights) is not proof of
	// departure. Only a recognized status for this user can change access.
	if err != nil || MemberTelegramID(member) != telegramID {
		return false, ErrMembershipUnavailable
	}
	return MemberAllowed(member), nil
}

// MemberTelegramID returns zero for missing or unknown ChatMember variants.
func MemberTelegramID(member *models.ChatMember) int64 {
	if member == nil {
		return 0
	}
	switch member.Type {
	case models.ChatMemberTypeOwner:
		if member.Owner != nil && member.Owner.User != nil {
			return member.Owner.User.ID
		}
	case models.ChatMemberTypeAdministrator:
		if member.Administrator != nil {
			return member.Administrator.User.ID
		}
	case models.ChatMemberTypeMember:
		if member.Member != nil && member.Member.User != nil {
			return member.Member.User.ID
		}
	case models.ChatMemberTypeRestricted:
		if member.Restricted != nil && member.Restricted.User != nil {
			return member.Restricted.User.ID
		}
	case models.ChatMemberTypeLeft:
		if member.Left != nil && member.Left.User != nil {
			return member.Left.User.ID
		}
	case models.ChatMemberTypeBanned:
		if member.Banned != nil && member.Banned.User != nil {
			return member.Banned.User.ID
		}
	}
	return 0
}

func MemberAllowed(member *models.ChatMember) bool {
	if member == nil {
		return false
	}
	switch member.Type {
	case models.ChatMemberTypeOwner, models.ChatMemberTypeAdministrator, models.ChatMemberTypeMember:
		return true
	case models.ChatMemberTypeRestricted:
		return member.Restricted != nil && member.Restricted.IsMember
	default:
		return false
	}
}
