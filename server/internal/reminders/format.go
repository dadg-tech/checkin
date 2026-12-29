package reminders

import (
	"context"
	"fmt"
	"html"
	"regexp"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

type deliveryMessage struct {
	Text      string
	HTML      bool
	Silent    bool
	LinkURL   string
	LinkLabel string
	Buttons   [][]models.InlineKeyboardButton
}

type richSender interface {
	sendDelivery(ctx context.Context, chatID int64, msg deliveryMessage) (int64, error)
}

var htmlTagRE = regexp.MustCompile(`(?s)<[^>]*>`)

// plainText strips Telegram HTML tags and decodes entities so plain Sender
// implementations receive the same copy without markup.
func plainText(htmlStr string) string {
	return html.UnescapeString(htmlTagRE.ReplaceAllString(htmlStr, ""))
}

func isUrgentMaintenance(item domain.MaintenanceItem) bool {
	return item.Status == domain.MaintenanceOverdue ||
		(item.DaysRemaining != nil && *item.DaysRemaining <= 1) ||
		(item.KmRemaining != nil && *item.KmRemaining <= 100)
}

func titleCard(icon, title, carName string) string {
	card := icon + " <b>" + html.EscapeString(title) + "</b>"
	if name := strings.TrimSpace(carName); name != "" {
		card += "\n<i>" + html.EscapeString(name) + "</i>"
	}
	return card
}

// maintenanceDetails returns the deadline, mileage forecast and budget lines.
func maintenanceDetails(item domain.MaintenanceItem, car domain.Car, today string) []string {
	var lines []string
	if item.DueDate != nil && item.DaysRemaining != nil {
		date := domain.FormatDateRU(*item.DueDate)
		switch days := *item.DaysRemaining; {
		case days < 0:
			lines = append(lines, "Срок истёк "+date)
		case days == 0:
			lines = append(lines, "Срок сегодня")
		case days == 1:
			lines = append(lines, "Срок завтра, "+date)
		default:
			lines = append(lines, "Через "+daysLabel(days)+", "+date)
		}
	}
	if item.DueOdometerKm != nil {
		switch {
		case car.OdometerUpdatedAt == nil || *car.OdometerUpdatedAt > today || domain.StaleMileage(car, today) || item.KmRemaining == nil:
			lines = append(lines, "ТО на "+domain.FormatOdometerRU(*item.DueOdometerKm))
		case *item.KmRemaining < 0:
			lines = append(lines, "Перепробег "+domain.FormatOdometerRU(-*item.KmRemaining))
		case *item.KmRemaining == 0:
			lines = append(lines, "Пора на ТО по пробегу")
		default:
			remaining := "Осталось " + domain.FormatOdometerRU(*item.KmRemaining)
			if item.EstimatedDueDate != nil && (item.DueDate == nil || *item.EstimatedDueDate < *item.DueDate) {
				remaining += " · ориентировочно " + domain.FormatDateRU(*item.EstimatedDueDate)
			}
			lines = append(lines, remaining)
		}
	}
	if item.ExpectedAmountKopecks != nil {
		lines = append(lines, "По плану "+formatAmount(*item.ExpectedAmountKopecks, car.Currency))
	} else if item.LastAmountKopecks != nil {
		lines = append(lines, "В прошлый раз "+formatAmount(*item.LastAmountKopecks, car.Currency))
	}
	return lines
}

func maintenanceItemText(item domain.MaintenanceItem, car domain.Car, today, supply, mileageNote string) string {
	icon := "🔔"
	if isUrgentMaintenance(item) {
		icon = "⚠️"
	}
	var text strings.Builder
	text.WriteString(titleCard(icon, item.Title, car.Name))
	var blocks []string
	if details := maintenanceDetails(item, car, today); len(details) > 0 {
		blocks = append(blocks, html.EscapeString(strings.Join(details, "\n")))
	}
	if supply != "" {
		blocks = append(blocks, supply)
	}
	if mileageNote != "" {
		blocks = append(blocks, "<i>"+html.EscapeString(mileageNote)+"</i>")
	}
	if len(blocks) > 0 {
		text.WriteString("\n\n<blockquote>")
		text.WriteString(strings.Join(blocks, "\n\n"))
		text.WriteString("</blockquote>")
	}
	return text.String()
}

func reminderText(item domain.MaintenanceItem, car domain.Car, today string) string {
	return maintenanceItemText(item, car, today, "", "")
}

type digestLine struct {
	Title  string
	Detail string
}

func maintenanceDigestLine(item domain.MaintenanceItem, car domain.Car, today string) digestLine {
	return digestLine{Title: item.Title, Detail: strings.Join(maintenanceDetails(item, car, today), " · ")}
}

func insuranceDigestLine(policy domain.InsurancePolicy, daysLeft int) digestLine {
	when := "через " + daysLabel(int64(daysLeft)) + ", " + domain.FormatDateRU(policy.EndDate)
	switch daysLeft {
	case 0:
		when = "срок сегодня, " + domain.FormatDateRU(policy.EndDate)
	case 1:
		when = "завтра, " + domain.FormatDateRU(policy.EndDate)
	}
	title := policy.Kind.LabelRU() + " · " + policy.Company + " · " + policy.PolicyNumber
	return digestLine{Title: title, Detail: when}
}

func mileageDigestLine(prompt string) digestLine {
	return digestLine{Title: "Обновите пробег для ТО", Detail: prompt}
}

func combinedDigestText(car domain.Car, lines []digestLine, urgent bool, mileageNote string) string {
	icon := "🔔"
	if urgent {
		icon = "⚠️"
	}
	var text strings.Builder
	text.WriteString(icon)
	text.WriteString(" <b>Дела по машине</b>")
	if name := strings.TrimSpace(car.Name); name != "" {
		text.WriteString(" · ")
		text.WriteString(html.EscapeString(name))
	}
	text.WriteString("\n\n<blockquote>")
	for i, line := range lines {
		if i > 0 {
			text.WriteByte('\n')
		}
		text.WriteString("• <b>")
		text.WriteString(html.EscapeString(line.Title))
		text.WriteString("</b>")
		if line.Detail != "" {
			text.WriteString(" — ")
			text.WriteString(html.EscapeString(line.Detail))
		}
	}
	text.WriteString("</blockquote>")
	if mileageNote != "" {
		text.WriteString("\n\n<i>")
		text.WriteString(html.EscapeString(mileageNote))
		text.WriteString("</i>")
	}
	return text.String()
}

func maintenanceDigestText(car domain.Car, items []domain.MaintenanceItem, today string, mileageNote string) string {
	overdue := false
	for _, item := range items {
		if item.Status == domain.MaintenanceOverdue {
			overdue = true
			break
		}
	}
	icon := "🔔"
	if overdue {
		icon = "⚠️"
	}
	var text strings.Builder
	text.WriteString(icon)
	text.WriteString(" <b>Дела по машине</b>")
	if name := strings.TrimSpace(car.Name); name != "" {
		text.WriteString(" · ")
		text.WriteString(html.EscapeString(name))
	}
	text.WriteString("\n\n<blockquote>")
	for i, item := range items {
		if i > 0 {
			text.WriteByte('\n')
		}
		text.WriteString("• <b>")
		text.WriteString(html.EscapeString(item.Title))
		text.WriteString("</b>")
		if summary := strings.Join(maintenanceDetails(item, car, today), " · "); summary != "" {
			text.WriteString(" — ")
			text.WriteString(html.EscapeString(summary))
		}
	}
	text.WriteString("</blockquote>")
	if mileageNote != "" {
		text.WriteString("\n\n<i>")
		text.WriteString(html.EscapeString(mileageNote))
		text.WriteString("</i>")
	}
	return text.String()
}

func supplyHintHTML(items []domain.Supply) string {
	if len(items) == 0 {
		return ""
	}
	lines := []string{"<b>В запасе</b>"}
	for i, item := range items {
		if i == 3 {
			lines = append(lines, fmt.Sprintf("Ещё в запасе · %d", len(items)-i))
			break
		}
		quantity := fmt.Sprintf("%d шт.", item.Quantity)
		if item.Unit == domain.SupplyMilliliters {
			quantity = strings.Replace(domain.FormatLitersCSV(&item.Quantity), ".", ",", 1) + " л"
		}
		name := html.EscapeString(strings.Join(strings.Fields(item.Name), " "))
		lines = append(lines, "• "+name+" · "+quantity)
	}
	return strings.Join(lines, "\n")
}

func warrantyText(car domain.Car, w domain.Warranty) string {
	body := html.EscapeString(w.Description())
	if w.EstimatedDate != nil {
		body += "\nПо прогнозу лимит пробега будет достигнут " + html.EscapeString(domain.FormatDateRU(*w.EstimatedDate)) + "."
	}
	followUp := "Найдите чек или заказ-наряд и проверьте срок обращения."
	if w.AttachmentCount > 0 {
		followUp = "Проверьте срок и условия обращения в приложенных документах."
	}
	return titleCard("🛡", "Заканчивается гарантия", car.Name) + "\n\n<blockquote>" + body + "</blockquote>\n" + followUp + "\nВсё ок или записать симптом на диагностику?"
}

func insuranceReminderText(car domain.Car, policy domain.InsurancePolicy, daysLeft int) string {
	line := policy.Kind.LabelRU() + " · " + policy.Company + " · " + policy.PolicyNumber
	when := "через " + daysLabel(int64(daysLeft)) + ", " + domain.FormatDateRU(policy.EndDate)
	switch daysLeft {
	case 0:
		when = "срок сегодня, " + domain.FormatDateRU(policy.EndDate)
	case 1:
		when = "завтра, " + domain.FormatDateRU(policy.EndDate)
	}
	body := html.EscapeString(line) + "\n" + html.EscapeString(when)
	return titleCard("📄", "Заканчивается полис", car.Name) + "\n\n<blockquote>" + body + "</blockquote>"
}

func scheduledReminderText(carName, title string) string {
	return titleCard("⏰", "Напоминание", carName) + "\n\n<blockquote>" + html.EscapeString(title) + "</blockquote>"
}

func staleMileageText(carName, prompt string) string {
	return titleCard("🛣", "Обновите пробег для ТО", carName) + "\n\n<blockquote>" + html.EscapeString(prompt) + "</blockquote>"
}

func missedFuelText(r *store.MissedFuelReminder) string {
	date := domain.FormatDateRU(r.LastDate)
	since := "с " + date
	if strings.HasPrefix(date, "2 ") {
		since = "со " + date
	}
	evidence := since + " нет записей о заправках"
	if r.DistanceKm > 0 {
		evidence = "+" + domain.FormatOdometerRU(r.DistanceKm) + " " + since
	}
	carLine := html.EscapeString(evidence)
	if name := strings.TrimSpace(r.CarName); name != "" {
		carLine = html.EscapeString(name) + " · " + carLine
	}
	amount := html.EscapeString(domain.FormatRublesRU(r.Amount))
	return "⛽ <b>Похоже, была заправка</b>\n<i>" + carLine + "</i>\n\nЗаписать примерно <b>" + amount + "</b>?"
}
