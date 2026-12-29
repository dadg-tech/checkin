package botchat

import (
	"context"
	"errors"
	"log/slog"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

// InboundEmailNotifier sends the single short notice for an email receipt.
type InboundEmailNotifier struct {
	messenger Messenger
}

func NewInboundEmailNotifier(messenger Messenger) *InboundEmailNotifier {
	return &InboundEmailNotifier{messenger: messenger}
}

func inboundDraftNotice(carName string, draft store.InboundEmailDraft) string {
	merchant := strings.TrimSpace(draft.Merchant)
	if merchant == "" {
		merchant = strings.TrimSpace(draft.SourceLabel)
	}
	if merchant == "" {
		merchant = "Электронный чек"
	}
	block := []string{
		escapeHTML(domain.CategoryLabelRU(draft.Category)) + " · <b>" + domain.FormatRublesRU(draft.AmountKopecks) + "</b>",
		dateLabel(draft.Date),
		escapeHTML(truncateRunes(merchant, 80)),
	}
	if draft.LitersMilli != nil {
		block[1] += " · " + litersLabel(draft.LitersMilli)
	}
	heading := "🧾 <b>Новый чек по почте</b>"
	if strings.TrimSpace(draft.SourceLabel) == "Уведомление банка" {
		heading = "📊 <b>Покупка из банка</b>"
	}
	lines := []string{heading, "<i>" + escapeHTML(carName) + "</i>", quoteBlock(block...)}
	return strings.Join(lines, "\n")
}

func (n *InboundEmailNotifier) NotifyInboundEmailDraft(ctx context.Context, chatID int64, carID domain.CarID, carName string, draft store.InboundEmailDraft) error {
	if n == nil || n.messenger == nil || chatID <= 0 || draft.ID <= 0 || draft.CallbackToken == "" {
		return nil
	}
	prefix := callbackCarKey(carID) + ":"
	msg := OutgoingMessage{
		HTML: true,
		Text: inboundDraftNotice(carName, draft),
		Buttons: [][]InlineButton{{
			{Text: "Сохранить", Style: "primary", CallbackData: prefix + "ied_save:" + draft.CallbackToken},
			{Text: "Скрыть", CallbackData: prefix + "ied_hide:" + draft.CallbackToken},
		}},
	}
	_, err := n.messenger.Send(ctx, chatID, msg)
	return err
}

func (n *InboundEmailNotifier) NotifyInboundEmailConfirmation(ctx context.Context, chatID int64, _ domain.CarID, carName, code string) error {
	if n == nil || n.messenger == nil || chatID <= 0 {
		return nil
	}
	lines := []string{"✉️ <b>Подтверждение пересылки Gmail</b>", "<i>" + escapeHTML(carName) + "</i>"}
	code = truncateRunes(strings.TrimSpace(code), 64)
	if code != "" {
		lines = append(lines, quoteBlock("Код подтверждения: <code>"+escapeHTML(code)+"</code>"))
	} else {
		lines = append(lines, quoteBlock("Введите код из письма в настройках пересылки Gmail."))
	}
	_, err := n.messenger.Send(ctx, chatID, OutgoingMessage{HTML: true, Text: strings.Join(lines, "\n")})
	return err
}

func validInboundCallbackToken(value string) bool {
	if len(value) != 32 {
		return false
	}
	return strings.Trim(value, "0123456789abcdef") == ""
}

func (s *chatSession) handleInboundDraftCallback(ctx context.Context, cb *models.CallbackQuery, data string) {
	answer := func(text string) { _ = s.messenger.AnswerCallback(ctx, cb.ID, text) }
	if !s.carWritable(ctx) {
		answer(truncateRunes(s.readOnlyNotice(), 200))
		return
	}
	action, raw, ok := strings.Cut(data, ":")
	if !ok || !validInboundCallbackToken(raw) {
		answer("Кнопка недоступна.")
		return
	}
	switch action {
	case "ied_save":
		if !s.allowRubleCallback(ctx, cb.ID) {
			return
		}
		expense, created, err := s.intake.ConfirmInboundDraftByToken(ctx, raw)
		switch {
		case errors.Is(err, store.ErrNotFound):
			answer("Чек уже скрыт или недоступен.")
		case errors.Is(err, store.ErrInboundDraftClosed):
			answer("Чек уже обработан.")
		case err != nil:
			slog.Error("confirm inbound email draft", "error", err)
			answer("Не удалось сохранить чек. Попробуйте ещё раз.")
		default:
			answer("")
			if !created {
				s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, OutgoingMessage{
					HTML: true, Text: "🧾 <b>Чек уже сохранён</b>\n<i>" + escapeHTML(s.active.Name) + "</i>",
				})
				return
			}
			s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, s.expenseSaved(ctx, expense))
		}
	case "ied_hide":
		err := s.intake.DismissInboundDraftByToken(ctx, raw)
		switch {
		case errors.Is(err, store.ErrNotFound):
			answer("Чек уже обработан или недоступен.")
		case err != nil:
			slog.Error("dismiss inbound email draft", "error", err)
			answer("Не удалось скрыть чек. Попробуйте ещё раз.")
		default:
			answer("")
			s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, OutgoingMessage{
				HTML: true,
				Text: "🧾 <b>Чек скрыт</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" + quoteBlock("Расход не записан."),
			})
		}
	default:
		answer("Кнопка недоступна.")
	}
}
