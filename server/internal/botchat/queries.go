package botchat

import (
	"context"
	"fmt"
	"log/slog"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type garageQuery string

const (
	overview  garageQuery = "view:overview"
	thisMonth garageQuery = "view:month"
	lastMonth garageQuery = "view:previous"
	recent    garageQuery = "view:recent"
	mileage   garageQuery = "view:mileage"
	upcoming  garageQuery = "view:maintenance"
)

func (q garageQuery) button(label string) InlineButton {
	return InlineButton{Text: label, CallbackData: string(q)}
}

func chatPhrase(text string) string {
	return strings.TrimRight(strings.Join(strings.Fields(strings.ToLower(text)), " "), " ?!.,…")
}

func parseGarageQuery(phrase string) garageQuery {
	phrase = strings.TrimPrefix(phrase, "покажи ")
	phrase = strings.Replace(phrase, "сколько я ", "сколько ", 1)
	phrase = strings.Replace(phrase, "сколько потратила", "сколько потратил", 1)
	switch phrase {
	case "что по машине", "как машина", "сводка", "сводку", "сводку по машине", "сводка по машине", "что в гараже":
		return overview
	case "расходы", "траты", "расходы за месяц", "расходы за этот месяц", "сколько потратил",
		"сколько потратил за месяц", "сколько потратил за этот месяц", "сколько потратил в этом месяце":
		return thisMonth
	case "расходы за прошлый месяц", "сколько потратил за прошлый месяц", "сколько потратил в прошлом месяце":
		return lastMonth
	case "история", "журнал", "последние расходы", "последние записи":
		return recent
	case "пробег", "какой пробег", "какой сейчас пробег", "текущий пробег":
		return mileage
	case "дела", "ближайшие дела", "когда то", "когда следующее то", "что по то", "что по срокам", "сколько до то":
		return upcoming
	}
	return ""
}

// Handle requests before a number or a category can be merged into an expense draft.
func (s *chatSession) answerRequest(ctx context.Context, text string, messageID int) bool {
	trimmed := strings.TrimSpace(text)
	if !strings.HasPrefix(trimmed, "/") && !reminderPrefix.MatchString(trimmed) {
		if _, ok := parsePastedReceiptQR(text); ok {
			return false
		}
	}
	if command, args := splitCommand(text); command == "/"+commandAdd {
		text = args
	}
	car, rest, addressed := matchCarPrefix(s.allCars, text)
	if addressed {
		text = rest
	}
	text = strings.Join(strings.Fields(text), " ")
	phrase := strings.TrimPrefix(chatPhrase(text), "а ")
	query := parseGarageQuery(phrase)
	reminder := reminderPrefix.MatchString(text)
	toll, isToll := parseFreeFlowToll(text)
	isToll = isToll && !reminder && s.state.Mode == domain.ChatModeIdle
	question := strings.Contains(text, "?") || strings.Contains(phrase, "напомн") || strings.Contains(phrase, "напоминани")
	first, _, _ := strings.Cut(phrase, " ")
	switch strings.TrimSuffix(first, ",") {
	case "сколько", "когда", "какой", "какая", "какие", "какую", "какое", "почему", "зачем", "где", "что", "как",
		"покажи", "подскажи", "посчитай", "скажи", "расскажи", "расходы", "траты":
		question = true
	}
	if query == "" && !reminder && !isToll && !question {
		return false
	}
	switch {
	case addressed && car.ID != s.active.ID:
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Для этого запроса выберите машину через /cars."})
	case reminder:
		s.createReminder(ctx, text, messageID)
	case isToll:
		s.createTollReminder(ctx, toll, messageID)
	case query != "":
		s.showQuery(ctx, query, 0)
	default:
		msg := OutgoingMessage{
			HTML:    true,
			Text:    "🚘 <b>Чек-ин</b>\n<i>Пока могу показать сводку, расходы, пробег и сроки ТО. Примеры в /help.</i>",
			Buttons: [][]InlineButton{{overview.button("Сводка"), upcoming.button("Ближайшие дела")}},
		}
		s.publishAnswer(ctx, 0, msg)
	}
	return true
}

func (s *chatSession) showQuery(ctx context.Context, query garageQuery, messageID int) {
	now := s.clock()
	msg, err := s.queryCard(ctx, query, now)
	if err != nil {
		slog.Error("load telegram garage summary", "query", query, "error", err)
		msg = OutgoingMessage{
			HTML:    true,
			Text:    "📊 <b>Чек-ин</b>\n<i>Не удалось загрузить данные машины. Попробуйте ещё раз через минуту.</i>",
			Buttons: [][]InlineButton{{query.button("Попробовать ещё раз")}},
		}.withSupport(s.supportURL)
	}
	if s.publishAnswer(ctx, messageID, msg) == 0 || err != nil {
		return
	}
	switch query {
	case upcoming:
		s.trackRetention(ctx, store.RetentionMaintenanceViewed, "", "")
	case thisMonth, lastMonth:
		if query == lastMonth {
			now = time.Date(now.Year(), now.Month()-1, 1, 0, 0, 0, 0, now.Location())
		}
		s.trackRetention(ctx, store.RetentionMonthlySummary, "", now.Format("2006-01"))
	}
}

func (s *chatSession) publishAnswer(ctx context.Context, messageID int, msg OutgoingMessage) int {
	if !s.readOnly && s.state.Mode != domain.ChatModeIdle && s.state.ActiveCarID == s.active.ID {
		msg.Buttons = append(msg.Buttons, []InlineButton{resumeButton()})
	}
	return s.publish(ctx, s.state.ChatID, messageID, msg)
}

func (s *chatSession) queryCard(ctx context.Context, query garageQuery, now time.Time) (OutgoingMessage, error) {
	carName := escapeHTML(s.active.Name)
	msg := OutgoingMessage{HTML: true}
	switch query {
	case overview:
		return s.overviewCard(ctx, now)
	case thisMonth, lastMonth:
		month := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, now.Location())
		other := lastMonth.button("Прошлый месяц")
		if query == lastMonth {
			month = month.AddDate(0, -1, 0)
			other = thisMonth.button("Этот месяц")
		}
		summary, err := s.car.SummaryForPeriod(ctx, month.Format("2006-01"), domain.SummaryMonth)
		if err != nil {
			return msg, err
		}
		msg.Text = fmt.Sprintf("📊 <b>%s</b>\n<i>%s</i>\n", domain.FormatMonthRU(month), carName)
		if summary.EntryCount == 0 {
			msg.Text += quoteBlock("Расходов за месяц нет.")
			if !s.readOnly && query == thisMonth && s.state.Mode == domain.ChatModeIdle {
				msg.Text += "\n<i>Чтобы записать первый, отправьте <code>мойка 900</code>.</i>"
			}
		} else {
			block := []string{"<b>" + domain.FormatRublesTotalRU(summary.TotalKopecks) + "</b> за месяц"}
			for _, row := range summary.ByCategory {
				block = append(block, "• "+domain.CategoryLabelRU(row.Category)+" · "+domain.FormatRublesTotalRU(row.TotalKopecks))
			}
			msg.Text += quoteBlock(block...)
		}
		msg.Buttons = [][]InlineButton{{other}, {recent.button("Последние расходы")}}
	case recent:
		expenses, err := s.car.RecentExpenses(ctx, 5)
		if err != nil {
			return msg, err
		}
		msg.Text = "📊 <b>Последние расходы</b>\n<i>" + carName + "</i>"
		if len(expenses) == 0 {
			msg.Text += "\n" + quoteBlock("Расходов пока нет.")
			if !s.readOnly && s.state.Mode == domain.ChatModeIdle {
				msg.Text += "\n<i>Напишите <code>мойка 900</code> или пришлите чек.</i>"
			}
		} else {
			var rows []string
			for _, e := range expenses {
				line := "• " + domain.CategoryLabelRU(e.Category) + " · <b>" + domain.FormatRublesRU(e.Amount) + "</b> · " + expenseDateLabel(e)
				if e.Comment != "" {
					line += " · " + escapeHTML(truncateRunes(strings.Join(strings.Fields(e.Comment), " "), 38))
				}
				rows = append(rows, line)
			}
			msg.Text += "\n" + quoteBlock(rows...)
		}
		msg.Buttons = [][]InlineButton{{thisMonth.button("За месяц")}}
		if link := s.appLink("journal", ""); link != "" && len(expenses) > 0 {
			msg.Buttons[0] = append(msg.Buttons[0], appButton("Открыть журнал", link, ""))
		}
	case mileage:
		car, err := s.car.Car(ctx)
		if err != nil {
			return msg, err
		}
		msg.Text = "🚘 <b>Пробег</b>\n<i>" + carName + "</i>\n"
		if car.OdometerUpdatedAt == nil {
			msg.Text += quoteBlock("Замеров пока нет.")
		} else {
			msg.Text += quoteBlock("<b>" + odometerLabel(car.OdometerKm) + "</b> · " + dateLabel(*car.OdometerUpdatedAt))
		}
		if !s.readOnly {
			msg.Text += "\n<i>Для нового замера напишите <code>пробег 84 720</code>.</i>"
		}
		msg.Buttons = [][]InlineButton{{upcoming.button("Ближайшие дела")}}
	case upcoming:
		today := now.Format(time.DateOnly)
		car, items, err := s.car.Maintenance(ctx, today)
		if err != nil {
			return msg, err
		}
		items = nextTasks(items)
		msg.Text = "⏰ <b>ТО и документы</b>\n<i>" + carName + "</i>"
		if len(items) == 0 {
			msg.Text += "\n" + quoteBlock("Дел пока нет.")
			if !s.readOnly {
				msg.Text += "\n<i>Добавьте в гараже замену масла или срок действия ОСАГО.</i>"
			}
		} else {
			var rows []string
			for _, item := range items[:min(3, len(items))] {
				rows = append(rows, "• <b>"+escapeHTML(item.Title)+"</b>\n"+maintenanceDeadline(item, car, today))
			}
			if len(items) > 3 {
				rows = append(rows, fmt.Sprintf("Ещё в гараже · %d", len(items)-3))
			}
			msg.Text += "\n" + quoteBlock(rows...)
		}
		msg.Buttons = [][]InlineButton{{mileage.button("Пробег")}}
		if link := s.appLink("maintenance", ""); link != "" {
			msg.Buttons[0] = append(msg.Buttons[0], appButton("Все дела", link, ""))
		}
	default:
		msg.Text = "📊 <b>Чек-ин</b>\n<i>Данные по этой кнопке недоступны. Откройте /start.</i>"
	}
	return msg, nil
}

func nextTasks(items []domain.MaintenanceItem) []domain.MaintenanceItem {
	return slices.DeleteFunc(items, func(item domain.MaintenanceItem) bool {
		return item.DueDate == nil && item.DueOdometerKm == nil
	})
}

func currentMileage(car domain.Car, today string) bool {
	return car.OdometerUpdatedAt != nil && *car.OdometerUpdatedAt <= today && !domain.StaleMileage(car, today)
}

func maintenanceDeadline(item domain.MaintenanceItem, car domain.Car, today string) string {
	var details []string
	if item.Status == domain.MaintenanceOverdue {
		details = append(details, "Просрочено")
	}
	if item.DueDate != nil {
		if item.DaysRemaining != nil && *item.DaysRemaining == 0 {
			details = append(details, "Сегодня")
		} else {
			details = append(details, dateLabel(*item.DueDate))
		}
	}
	if item.DueOdometerKm != nil {
		switch {
		case !currentMileage(car, today) || item.KmRemaining == nil:
			details = append(details, "На "+odometerLabel(*item.DueOdometerKm))
		case *item.KmRemaining < 0:
			details = append(details, "Перепробег "+odometerLabel(-*item.KmRemaining))
		case *item.KmRemaining == 0:
			details = append(details, "Пора на ТО")
		default:
			details = append(details, "Осталось "+odometerLabel(*item.KmRemaining))
		}
	}
	return strings.Join(details, " · ")
}
