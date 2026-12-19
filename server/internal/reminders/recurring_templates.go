package reminders

import (
	"fmt"
	"html"
	"strconv"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot/models"
)

func recurringTemplateMessage(car domain.Car, template domain.ExpenseTemplate, interactive bool) deliveryMessage {
	due := *template.NextDueDate
	msg := deliveryMessage{
		HTML: true,
		Text: fmt.Sprintf("<b>Регулярный платёж · %s</b>\n%s · %s · %s", html.EscapeString(car.Name),
			html.EscapeString(template.Name), formatAmount(*template.Amount, car.Currency), domain.FormatDateRU(due)),
	}
	if interactive {
		prefix := "c" + strconv.FormatInt(car.ID, 36) + ":pay:"
		suffix := ":" + strconv.FormatInt(template.ID, 36) + ":" + due + ":" + template.RecurringRevision()
		buttons := []models.InlineKeyboardButton{{Text: "Пропустить", CallbackData: prefix + "skip" + suffix}}
		if domain.LedgerCurrency(car.Currency) == "RUB" {
			buttons = append([]models.InlineKeyboardButton{{Text: "Записать", CallbackData: prefix + "save" + suffix}}, buttons...)
		} else {
			msg.Text += "\nЗапишите платёж в приложении."
		}
		msg.Buttons = [][]models.InlineKeyboardButton{buttons}
	}
	return msg
}
