package botchat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type freeFlowToll struct {
	Name         string
	RemindDays   int64
	DeadlineDays int64
	PayURL       string
}

var freeFlowTolls = map[string]freeFlowToll{
	"цкад":                {Name: "ЦКАД", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"ckad":                {Name: "ЦКАД", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"tskad":               {Name: "ЦКАД", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"м12":                 {Name: "М-12", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"м-12":                {Name: "М-12", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"m12":                 {Name: "М-12", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"m-12":                {Name: "М-12", RemindDays: 3, DeadlineDays: 5, PayURL: "https://avtodor-tr.ru/pay/"},
	"мсд":                 {Name: "МСД", RemindDays: 3, DeadlineDays: 5, PayURL: "https://msd.mos.ru/"},
	"msd":                 {Name: "МСД", RemindDays: 3, DeadlineDays: 5, PayURL: "https://msd.mos.ru/"},
	"багратиона":          {Name: "Проспект Багратиона", RemindDays: 3, DeadlineDays: 5, PayURL: "https://m-road.ru/"},
	"проспект багратиона": {Name: "Проспект Багратиона", RemindDays: 3, DeadlineDays: 5, PayURL: "https://m-road.ru/"},
	"пр багратиона":       {Name: "Проспект Багратиона", RemindDays: 3, DeadlineDays: 5, PayURL: "https://m-road.ru/"},
	"пр-т багратиона":     {Name: "Проспект Багратиона", RemindDays: 3, DeadlineDays: 5, PayURL: "https://m-road.ru/"},
}

var tollPrefixes = []string{"проезд ", "проехал ", "проехала ", "платка ", "оплатить "}

func parseFreeFlowToll(text string) (freeFlowToll, bool) {
	text = strings.Join(strings.Fields(text), " ")
	text = strings.ToLower(text)
	text = strings.ReplaceAll(text, "ё", "е")
	text = strings.TrimRight(text, " ?!.,…")
	for _, prefix := range tollPrefixes {
		if rest, ok := strings.CutPrefix(text, prefix); ok {
			text = strings.TrimRight(strings.TrimSpace(rest), " ?!.,…")
			break
		}
	}
	toll, ok := freeFlowTolls[text]
	return toll, ok
}

func (s *chatSession) createTollReminder(ctx context.Context, toll freeFlowToll, messageID int) {
	today := s.clock().Format(time.DateOnly)
	remindDate := domain.AddCalendarDays(today, toll.RemindDays)
	deadlineDate := domain.AddCalendarDays(today, toll.DeadlineDays)
	title := fmt.Sprintf("Оплатить проезд %s (для поездки %s — без штрафа до %s)", toll.Name, dateLabel(today), dateLabel(deadlineDate))
	msg := OutgoingMessage{HTML: true}
	err := s.telegram.CreateTelegramReminder(ctx, s.state.ChatID, messageID, title, remindDate, today)
	var validation *domain.ValidationError
	switch {
	case err == nil:
		msg.Text = "🛣 <b>Напомню оплатить проезд · " + escapeHTML(toll.Name) + "</b>\n<i>" + escapeHTML(s.active.Name) + "</i>\n" +
			quoteBlock("Для поездки сегодня оплата без штрафа до <b>"+dateLabel(deadlineDate)+"</b> ("+strconv.FormatInt(toll.DeadlineDays, 10)+" дн.). Напомню <b>"+dateLabel(remindDate)+"</b>.")
		msg.Buttons = [][]InlineButton{{{Text: "Проверить и оплатить", URL: toll.PayURL}}}
	case errors.Is(err, store.ErrTelegramMessageProcessed), s.replyFuelOnly(ctx, err):
		return
	case errors.As(err, &validation):
		msg.Text = "🛣 <b>Напоминание не создано</b>\n<i>" + escapeHTML(validation.Message) + "</i>"
	default:
		slog.Error("save toll reminder", "error", err)
		msg.Text = "🛣 <b>Не удалось сохранить напоминание</b>\n<i>Попробуйте ещё раз.</i>"
	}
	s.publishAnswer(ctx, 0, msg)
}
