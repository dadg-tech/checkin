package botchat

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"regexp"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

var fuelAmount = regexp.MustCompile(`(?i)^` + domain.RublesPattern + `(?:\p{Zs}*(?:₽|руб(?:лей|ля|\.)?|р\.?))?$`)

func (s *chatSession) fuelReminderCar(car domain.CarOption) (*chatSession, bool) {
	if car.ID == 0 || car.AccessRole == domain.RoleEditor || (s.access != nil && !car.WritesAllowed) {
		return nil, false
	}
	routed := *s
	routed.active = car
	routed.car = s.store.ForCar(domain.CarScope{UserID: s.user.ID, CarID: car.ID})
	return &routed, true
}

func fuelReminderError(err error) string {
	if errors.Is(err, store.ErrStaleReminder) || errors.Is(err, store.ErrNotFound) {
		return "Напоминание устарело. Проверьте журнал заправок."
	}
	slog.Error("handle missed fuel reminder", "error", err)
	return "Не удалось обновить заправку. Попробуйте ещё раз."
}

func (s *chatSession) handleFuelReminder(ctx context.Context, cb *models.CallbackQuery, data string) {
	answer := func(text string) { _ = s.messenger.AnswerCallback(ctx, cb.ID, text) }
	action, raw, _ := strings.Cut(strings.TrimPrefix(data, "fuelgap:"), ":")
	id, err := strconv.ParseInt(raw, 36, 64)
	if err != nil || id <= 0 || strconv.FormatInt(id, 36) != raw {
		answer("Кнопка недоступна.")
		return
	}
	if (action == "save" || action == "other") && !s.allowRubleCallback(ctx, cb.ID) {
		return
	}
	chatID, prompt := s.state.ChatID, cb.Message.Message.ID
	ctx = s.store.RecordRetentionNotificationOpened(ctx, s.user.ID, s.active.ID, "", int64(prompt), s.clock())
	switch action {
	case "other":
		reminder, err := s.car.MissedFuel(ctx, id)
		if err != nil {
			answer(fuelReminderError(err))
			return
		}
		draft := domain.MissedFuelDraft{CarID: s.active.ID, ReminderID: id, PromptMessageID: prompt}
		if current, _ := s.state.MissedFuelDraft(); s.state.Mode != domain.ChatModeIdle && current != draft {
			answer("Завершите открытый черновик или закройте его через /cancel.")
			return
		}
		raw, _ := json.Marshal(draft)
		state := s.state
		if state.ActiveCarID == 0 {
			state.ActiveCarID, state.UserID = s.active.ID, s.user.ID
		}
		state.Mode, state.DraftJSON = domain.ChatModeClarifyExpense, string(raw)
		if err := s.store.SaveTelegramState(ctx, state); err != nil {
			answer(fuelReminderError(err))
			return
		}
		answer("")
		s.reply(ctx, chatID, OutgoingMessage{
			HTML: true,
			Text: "⛽ <b>Заправка за " + dateLabel(reminder.Date) + "</b>\n<i>" + escapeHTML(reminder.CarName) + "</i>\n" +
				quoteBlock("Напишите сумму в рублях, например <code>2 450,50</code>. Для отмены нажмите /cancel."),
		})
	case "no":
		if err := s.car.DismissMissedFuel(ctx, id, s.clock()); err != nil {
			answer(fuelReminderError(err))
			return
		}
		answer("")
		s.publish(ctx, chatID, prompt, OutgoingMessage{
			HTML: true,
			Text: "⛽ <b>Пропущенная заправка</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
				quoteBlock("Сегодня заправки не было. Следующие 7 дней не буду напоминать о пропущенной заправке этой машины."),
		})
	case "save":
		expense, created, err := s.car.SaveMissedFuel(ctx, id, nil, chatID, 0)
		if err != nil {
			answer(fuelReminderError(err))
			return
		}
		if !created {
			answer("Заправка уже записана.")
			return
		}
		answer("")
		s.publish(ctx, chatID, prompt, s.expenseSaved(ctx, expense))
	default:
		answer("Кнопка недоступна.")
	}
}

func (s *chatSession) handleFuelAmount(ctx context.Context, msg *models.Message, draft domain.MissedFuelDraft) {
	chatID := s.state.ChatID
	cancel := func(text string) {
		if err := s.car.SaveTelegramDraft(ctx, s.state.WithoutDraft(), msg.ID); err != nil {
			text = fuelReminderError(err)
		}
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "⛽ <b>Заправка</b>\n<i>" + escapeHTML(text) + "</i>"})
	}
	routed, ok := s.fuelReminderCar(s.activeCar(draft.CarID))
	if !ok {
		cancel("Машина недоступна. Ничего не записал.")
		return
	}
	if !routed.allowRubleInput(ctx) {
		return
	}
	match := fuelAmount.FindStringSubmatch(strings.TrimSpace(msg.Text))
	var amount domain.Kopecks
	if match != nil {
		amount, _ = domain.ParseRublesToKopecks(match[1])
	}
	if amount <= 0 {
		s.reply(ctx, chatID, OutgoingMessage{
			HTML: true,
			Text: "⛽ <b>Сумма заправки</b>\n" +
				quoteBlock("Укажите только сумму заправки в рублях, например <code>2450</code> или <code>2450,50</code>. Выйти из ввода можно через /cancel."),
		})
		return
	}
	ctx = s.store.RecordRetentionNotificationOpened(ctx, s.user.ID, routed.active.ID, "", int64(draft.PromptMessageID), s.clock())
	expense, created, err := routed.car.SaveMissedFuel(ctx, draft.ReminderID, &amount, chatID, msg.ID)
	switch {
	case errors.Is(err, store.ErrTelegramMessageProcessed):
	case errors.Is(err, store.ErrStaleReminder), errors.Is(err, store.ErrNotFound):
		cancel(fuelReminderError(err))
	case err != nil:
		s.reply(ctx, chatID, OutgoingMessage{Text: fuelReminderError(err)})
	case !created:
		cancel("Заправка уже записана.")
	default:
		routed.publish(ctx, chatID, draft.PromptMessageID, routed.expenseSaved(ctx, expense))
	}
}
