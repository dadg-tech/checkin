package botchat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

var (
	reminderPrefix = regexp.MustCompile(`(?i)^(?:пожалуйста[,\s]+)?напомни(?:те)?(?:[,\s]+мне)?(?:[,\s:]+|$)`)
	reminderDate   = regexp.MustCompile(`(?i)(?:^|[ ,])(?:на )?(сегодня|завтра|\d{4}-\d{2}-\d{2}|через (?:(\d{1,4}) )?(день|дня|дней|недел[юиь]|месяц(?:а|ев)?))(?:[ ,]|$)`)
	reminderTime   = regexp.MustCompile(`(?i)(?:^|[ ,])(?:в \d{1,2}|\d{1,2}:\d{2}|\d+ (?:час(?:а|ов)?|минут[уы]?))(?:[ ,]|$)`)
)

func parseReminder(text, today string) (title, date string) {
	text = strings.Join(strings.Fields(text), " ")
	body := strings.Trim(reminderPrefix.ReplaceAllString(text, ""), " ?!.,…")
	match := reminderDate.FindStringSubmatch(body)
	if match == nil || reminderTime.MatchString(body) {
		return "", ""
	}
	title = strings.Trim(strings.Replace(body, match[0], " ", 1), " ,")
	if title == "" || reminderDate.MatchString(title) {
		return "", ""
	}
	switch strings.ToLower(match[1]) {
	case "завтра":
		date = domain.AddCalendarDays(today, 1)
	case "сегодня":
		date = today
	default:
		if match[3] == "" {
			return title, match[1] // The store validates the calendar date.
		}
		count := int64(1)
		if match[2] != "" {
			count, _ = strconv.ParseInt(match[2], 10, 64)
			if count == 0 {
				return "", ""
			}
		}
		switch strings.ToLower(match[3]) {
		case "день", "дня", "дней":
			date = domain.AddCalendarDays(today, count)
		case "неделю", "недели", "недель":
			date = domain.AddCalendarDays(today, 7*count)
		default:
			date = domain.AddCalendarMonths(today, count)
		}
	}
	return title, date
}

func (s *chatSession) createReminder(ctx context.Context, text string, messageID int) {
	today := s.clock().Format(time.DateOnly)
	title, date := parseReminder(text, today)
	msg := OutgoingMessage{HTML: true}
	if title == "" {
		msg.Text = "⏰ <b>Напоминание не создано</b>\n<i>Укажите дело и одну дату без времени.</i>\n" +
			quoteBlock("Например, <code>напомни завтра проверить шины</code> или <code>напомни про ОСАГО через 2 недели</code>.")
		s.publishAnswer(ctx, 0, msg)
		return
	}
	err := s.telegram.CreateTelegramReminder(ctx, s.state.ChatID, messageID, title, date, today)
	var validation *domain.ValidationError
	switch {
	case err == nil:
		msg.Text = "⏰ <b>Напоминание на " + dateLabel(date) + "</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock(escapeHTML(title))
		if date == today {
			msg.Text += "\n<i>Пришлю при ближайшей проверке напоминаний.</i>"
		}
	case errors.Is(err, store.ErrTelegramMessageProcessed), s.replyFuelOnly(ctx, err):
		return
	case errors.As(err, &validation):
		msg.Text = "⏰ <b>Напоминание не создано</b>\n<i>" + escapeHTML(validation.Message) + "</i>"
	default:
		slog.Error("save telegram reminder", "error", err)
		msg.Text = "⏰ <b>Не удалось сохранить напоминание</b>\n<i>Попробуйте ещё раз.</i>"
	}
	s.publishAnswer(ctx, 0, msg)
}

func (s *chatSession) snoozeWeek(ctx context.Context, cb *models.CallbackQuery) {
	today := s.clock().Format(time.DateOnly)
	result, err := s.telegram.SnoozeDeliveredReminders(ctx, int64(cb.Message.Message.ID), today)
	switch {
	case errors.Is(err, store.ErrCarForbidden):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Перенести напоминание может только владелец.")
	case errors.Is(err, store.ErrNotFound), errors.Is(err, store.ErrStaleReminder):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела.")
	case err != nil:
		slog.Error("snooze telegram reminder", "error", err)
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось перенести напоминание. Попробуйте ещё раз.")
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		title := "Напомню через неделю"
		if result.Already {
			title = "Уже перенесено"
		}
		msg := OutgoingMessage{HTML: true, Text: "⏰ <b>" + title + "</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock("Следующее напоминание <b>"+dateLabel(result.RemindOn)+"</b>.")}
		s.publishAnswer(ctx, cb.Message.Message.ID, msg)
	}
}

func (s *chatSession) handleTaskCallback(ctx context.Context, cb *models.CallbackQuery, data string) {
	ctx = s.store.RecordRetentionNotificationOpened(ctx, s.user.ID, s.active.ID, "", int64(cb.Message.Message.ID), s.clock())
	msg, err := s.taskCard(ctx, data)
	switch {
	case errors.Is(err, store.ErrCarForbidden):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, fuelOnlyText)
	case errors.Is(err, store.ErrRecordForbidden):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Можно менять только свои дела.")
	case errors.Is(err, store.ErrStaleReminder), errors.Is(err, store.ErrNotFound):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Дело уже изменилось. Проверьте сроки в /start.")
	case err != nil:
		slog.Error("handle telegram reminder", "error", err)
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось обновить напоминание. Попробуйте ещё раз.")
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishAnswer(ctx, cb.Message.Message.ID, msg)
	}
}

// The car has already been checked by handleCallback. Both write methods check
// the version again inside the transaction in case the Mini App changed the task.
func (s *chatSession) taskCard(ctx context.Context, data string) (OutgoingMessage, error) {
	var msg OutgoingMessage
	action, target, _ := strings.Cut(strings.TrimPrefix(data, "task:"), ":")
	rawID, version, _ := strings.Cut(target, ":")
	id, err := strconv.ParseInt(rawID, 36, 64)
	if err != nil || id <= 0 || version == "" {
		return msg, store.ErrStaleReminder
	}
	today := s.clock().Format(time.DateOnly)
	car, items, err := s.service.Maintenance(ctx, today)
	if err != nil {
		return msg, err
	}
	var item domain.MaintenanceItem
	for _, candidate := range items {
		if candidate.ID == id {
			item = candidate
			break
		}
	}
	if item.ID == 0 || domain.MaintenanceVersion(item) != version || (item.DueDate == nil && item.DueOdometerKm == nil) {
		return msg, store.ErrStaleReminder
	}

	button := func(label, action string) InlineButton {
		return InlineButton{Text: label, CallbackData: domain.TaskCallback(action, item)}
	}
	back := button("Назад", "back")
	msg.HTML = true
	msg.Text = "⏰ <b>" + escapeHTML(item.Title) + "</b>\n<i>" + escapeHTML(car.Name) + "</i>"
	if (action == "done" || action == "ok"+today) && item.IntervalKm != nil && !currentMileage(car, today) {
		action = "mileage"
	}
	switch action {
	case "back":
		msg.Text += "\n" + quoteBlock(maintenanceDeadline(item, car, today))
		msg.Buttons = [][]InlineButton{{button("Выполнено", "done"), button("Напомнить позже", "later")}}
	case "later":
		msg.Text += "\n<i>Когда напомнить ещё раз? Срок дела останется прежним.</i>"
		msg.Buttons = [][]InlineButton{{button("Завтра", "day"), button("Через неделю", "week")}, {back}}
	case "day", "week":
		days := int64(1)
		if action == "week" {
			days = 7
		}
		date := domain.AddCalendarDays(today, days)
		if err := s.telegram.SnoozeReminder(ctx, id, version, date); err != nil {
			return msg, err
		}
		msg.Text += "\n" + quoteBlock("Напомню <b>"+dateLabel(date)+"</b>. Срок дела остался прежним.")
	case "mileage":
		msg.Text += "\n" + quoteBlock("Сначала обновите пробег в гараже, чтобы рассчитать следующее ТО.")
		if s.active.ID == s.state.ActiveCarID {
			msg.Text += "\n<i>Или пришлите его сюда, например <code>пробег 84 720</code>.</i>"
		}
		msg.Buttons = [][]InlineButton{{back}}
	case "done":
		msg.Text += "\n" + quoteBlock("Отметить выполнение <b>"+dateLabel(today)+"</b> без записи расхода?")
		if item.IntervalKm != nil {
			msg.Text += "\n<i>Следующий срок рассчитаю по пробегу в гараже · " + odometerLabel(car.OdometerKm) + "</i>"
		}
		msg.Buttons = [][]InlineButton{{button("Подтвердить", "ok"+today), back}}
	case "ok" + today:
		input := domain.CompleteMaintenanceInput{WorkInput: domain.WorkInput{DoneDate: today}}
		key := fmt.Sprintf("telegram:done:%d:%s", id, version)
		result, _, err := s.service.CompleteMaintenanceVersion(ctx, id, input, key, version)
		if err != nil {
			return msg, err
		}
		msg.Text += "\n" + quoteBlock("✅ Выполнено <b>"+dateLabel(result.Log.DoneDate)+"</b>")
		if result.Item.DueDate != nil || result.Item.DueOdometerKm != nil {
			msg.Text += "\n<i>Следующий срок · " + maintenanceDeadline(result.Item, result.Car, today) + "</i>"
		}
	default:
		return msg, store.ErrStaleReminder
	}
	if link := s.appLink("maintenance", strconv.FormatInt(item.ID, 10)); link != "" {
		msg.Buttons = append(msg.Buttons, []InlineButton{appButton("Открыть дело", link, "")})
	}
	return msg, nil
}
