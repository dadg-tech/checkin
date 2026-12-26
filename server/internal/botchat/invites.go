package botchat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"unicode"

	"checkin/server/internal/app/invitations"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func splitCommand(text string) (string, string) {
	if end := strings.IndexFunc(text, unicode.IsSpace); end >= 0 {
		return strings.ToLower(text[:end]), strings.TrimSpace(text[end:])
	}
	return strings.ToLower(text), ""
}

func (s *chatSession) sendInvited(ctx context.Context, family bool) {
	msg := OutgoingMessage{
		HTML: true,
		Text: "🛡 <b>Добро пожаловать в Чек-ин!</b>\n" +
			quoteBlock("У вас есть доступ к личному гаражу на одну машину.\nПервый расход можно записать здесь: напишите <code>мойка 900</code> или пришлите фото чека.") +
			"\n<i>Другие примеры в /help.</i>",
	}
	if family {
		msg.Text = "🛡 <b>Семейный доступ открыт</b>\n" +
			quoteBlock("Выберите машину в /cars, чтобы записывать расходы. Менять можно только свои записи.")
	} else if s.user.Access.Status != domain.AccessInvitedGuest {
		msg.Text = "🛡 <b>Приглашение</b>\n<i>Приглашение для друга действует только для нового аккаунта. У вас уже есть аккаунт Чек-ина.</i>"
		if !s.user.Access.AllowsWrite() {
			msg.Text += "\n<i>" + escapeHTML(readOnlyText) + "</i>"
		}
	}
	if link := s.Service.appLink(0, "", ""); link != "" {
		msg.Buttons = [][]InlineButton{{appButton("Открыть гараж", link, "")}}
	}
	s.reply(ctx, s.state.ChatID, msg)
}

func (s *chatSession) sendInvite(ctx context.Context, messageID int) {
	invite, err := invitations.IssueFriend(ctx, s.invites, s.user.ID, "telegram", fmt.Sprint(messageID))
	var msg OutgoingMessage
	switch {
	case err == nil:
		remaining := "Приглашения без ограничений."
		if invite.Remaining != nil {
			remaining = fmt.Sprintf("Осталось приглашений: %d из %d.", *invite.Remaining, *invite.Quota)
		}
		msg = OutgoingMessage{
			DisablePreview: true,
			HTML:           true,
			Text: fmt.Sprintf("🛡 <b>Приглашение №%d в Чек-ин</b>\n<i>Одноразовое, на 7 дней.</i>\n%s",
				invite.ID, quoteBlock(escapeHTML(invite.URL), remaining)),
			Buttons: [][]InlineButton{{{Text: "Поделиться в Telegram", URL: invite.ShareURL}}},
		}
	case errors.Is(err, store.ErrInviteQuota):
		msg = OutgoingMessage{HTML: true, Text: "🛡 <b>Приглашения</b>\n<i>Приглашения закончились. Отзыв ссылки не восстанавливает лимит.</i>"}
		if quota := s.user.Access.InviteQuota(); quota != nil && *quota == 0 {
			msg.Text = "🛡 <b>Приглашения</b>\n<i>Приглашать друзей могут подписчики закрытого канала.</i>"
		}
	case errors.Is(err, store.ErrInviteRevoked):
		msg = OutgoingMessage{HTML: true, Text: "🛡 <b>Приглашения</b>\n<i>Это приглашение отозвано.</i>"}
	case errors.Is(err, store.ErrInvitesUnavailable):
		msg = OutgoingMessage{HTML: true, Text: "🛡 <b>Приглашения</b>\n<i>Приглашения сейчас недоступны.</i>"}
	default:
		slog.Error("create telegram invite", "error", err)
		msg = OutgoingMessage{HTML: true, Text: "🛡 <b>Приглашения</b>\n<i>Не удалось создать приглашение. Попробуйте ещё раз.</i>"}
	}
	s.reply(ctx, s.state.ChatID, msg)
}
