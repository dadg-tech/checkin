package botchat

import (
	"context"
	"errors"
	"log/slog"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) renewInsurance(ctx context.Context, cb *models.CallbackQuery, data string) {
	id, end, ok := parseInsuranceCallback(data)
	if !ok {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела.")
		return
	}
	policy, err := s.finance.RenewInsurancePolicy(ctx, id, end)
	switch {
	case errors.Is(err, store.ErrCarForbidden):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Продлить полис может только владелец.")
	case errors.Is(err, store.ErrNotFound):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Полис не найден.")
	case errors.Is(err, store.ErrStaleReminder):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishAnswer(ctx, cb.Message.Message.ID, s.insuranceRenewedMessage(policy, true))
	case err != nil:
		slog.Error("renew insurance policy", "error", err)
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось обновить полис. Попробуйте ещё раз.")
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishAnswer(ctx, cb.Message.Message.ID, s.insuranceRenewedMessage(policy, false))
	}
}

func parseInsuranceCallback(data string) (int64, string, bool) {
	rest, ok := strings.CutPrefix(data, "insurance:")
	if !ok {
		return 0, "", false
	}
	rawID, end, ok := strings.Cut(rest, ":")
	if !ok {
		return 0, "", false
	}
	id, err := strconv.ParseInt(rawID, 10, 64)
	if err != nil || id <= 0 || domain.ValidateDate("endDate", end) != nil {
		return 0, "", false
	}
	return id, end, true
}

func (s *chatSession) insuranceRenewedMessage(policy domain.InsurancePolicy, already bool) OutgoingMessage {
	title := "Полис продлён"
	if already {
		title = "Полис уже продлён"
	}
	line := escapeHTML(policy.Kind.LabelRU() + " · " + policy.Company + " · " + policy.PolicyNumber)
	msg := OutgoingMessage{HTML: true, Text: "📄 <b>" + title + "</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
		quoteBlock(line, "до <b>"+dateLabel(policy.EndDate)+"</b>") +
		"\n<i>Если номер или даты другие, поправьте полис в гараже.</i>"}
	if link := s.appActionLink("", "passport"); link != "" {
		msg.Buttons = [][]InlineButton{{appButton("Изменить в гараже", link, "")}}
	}
	return msg
}
