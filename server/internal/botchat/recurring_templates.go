package botchat

import (
	"context"
	"encoding/hex"
	"errors"
	"log/slog"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func (s *chatSession) handleRecurringTemplate(ctx context.Context, cb *models.CallbackQuery, data string) {
	answer := func(text string) { _ = s.messenger.AnswerCallback(ctx, cb.ID, text) }
	if !s.active.WritesAllowed || !s.carWritable(ctx) {
		answer(s.readOnlyNotice())
		return
	}
	parts := strings.Split(data, ":")
	const changed = "Шаблон изменился после напоминания — проверьте его в гараже"
	if len(parts) == 4 {
		answer(changed)
		return
	}
	if len(parts) != 5 || (parts[1] != "save" && parts[1] != "skip") {
		answer("Кнопка недоступна.")
		return
	}
	id, err := strconv.ParseInt(parts[2], 36, 64)
	due, revision := parts[3], parts[4]
	if err != nil || id <= 0 || domain.ValidateDate("dueDate", due) != nil {
		answer("Кнопка недоступна.")
		return
	}
	if token, err := hex.DecodeString(revision); err != nil || len(token) != 7 {
		answer("Кнопка недоступна.")
		return
	}
	message := "Платёж записан."
	if parts[1] == "save" {
		if !s.allowRubleCallback(ctx, cb.ID) {
			return
		}
		_, _, err = s.finance.ConfirmRecurringTemplate(ctx, id, "telegram:"+due+":"+revision, due, revision, s.clock())
	} else {
		_, err = s.finance.SkipRecurringTemplate(ctx, id, due, revision, s.clock())
		message = "Платёж пропущен."
	}
	var match *store.RecurringPaymentMatchError
	switch {
	case err == nil:
		answer(message)
	case errors.Is(err, store.ErrTemplateRevisionChanged):
		answer(changed)
	case errors.Is(err, store.ErrTemplateOccurrenceUnavailable), errors.Is(err, store.ErrNotFound):
		answer("Этот платёж уже недоступен.")
	case errors.As(err, &match):
		answer("Проверьте расходы за эту дату в гараже. Выберите расход или запишите отдельный платёж.")
	case errors.Is(err, store.ErrRecordForbidden), errors.Is(err, store.ErrCarForbidden):
		answer("Можно менять только свои платежи.")
	default:
		slog.Error("process recurring payment button", "error", err)
		answer("Не удалось обработать платёж. Попробуйте позже.")
	}
}
