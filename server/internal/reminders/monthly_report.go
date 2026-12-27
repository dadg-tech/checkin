package reminders

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"html"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf16"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

var moscow = time.FixedZone("MSK", 3*60*60)

func monthlyReportTime(now time.Time) time.Time {
	local := now.In(moscow)
	return time.Date(local.Year(), local.Month(), 1, 10, 0, 0, 0, moscow)
}

type monthlyReportLinks struct {
	month       string
	expense     func(int64) string
	maintenance func(int64) string
	insurance   string
	tires       string
}

func (s *Service) sendMonthlyReport(ctx context.Context, scope domain.CarScope) error {
	now := s.clock().In(moscow)
	if now.Before(monthlyReportTime(now)) {
		return nil
	}
	car := s.forCar(scope)
	currency, err := car.Currency(ctx)
	if err != nil {
		return err
	}
	report, err := car.ClaimMonthlyReport(ctx, now)
	if err != nil || report == nil {
		return err
	}

	ref := rand.Text()
	links := monthlyReportLinks{
		month: s.monthLink(scope.CarID, report.Month, ref),
		expense: func(id int64) string {
			return s.appLink(scope.CarID, "journal", strconv.FormatInt(id, 10))
		},
		maintenance: func(id int64) string {
			return s.appLink(scope.CarID, "maintenance", strconv.FormatInt(id, 10))
		},
		insurance: s.actionLink(scope.CarID, "passport"),
		tires:     s.actionLink(scope.CarID, "tires"),
	}
	var link, insight string
	if currency == "RUB" {
		link = s.bankLink(scope.CarID, report.Month, ref)
		insight = s.digestInsight(ctx, scope, "monthly", report.Month.Format("2006-01"), func() ai.DigestInsightInput {
			return monthlyInsightInput(report)
		})
	} else {
		link = links.month
	}
	msg := deliveryMessage{Text: appendDigestInsight(monthlyReportHTML(report, currency, links), insight), HTML: true, Silent: true}
	if _, ok := s.sender.(richSender); ok {
		if link != "" {
			label := "Открыть отчёт"
			if currency == "RUB" {
				label = "Сверить месяц"
			}
			msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{linkButton(label, link)})
		}
		if s.pollingEnabled() {
			msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{{Text: "Уведомления", CallbackData: "notif:menu"}})
		}
	} else {
		msg.LinkURL = link
	}
	sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
	id, err := s.dispatch(sendCtx, report.TelegramID, msg)
	cancelSend()

	saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelSave()
	if err != nil {
		return errors.Join(err, car.FinishMonthlyReport(saveCtx, report, nil))
	}
	if err := car.FinishMonthlyReport(saveCtx, report, &id); err != nil {
		return err
	}
	s.store.RecordRetentionNotificationSent(saveCtx, scope.UserID, scope.CarID, store.RetentionMonthlyReport,
		ref, report.Month.Format("2006-01"), id, s.clock())
	return nil
}

func (s *Service) monthLink(carID domain.CarID, month time.Time, notification string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("tab", "expenses")
	query.Set("month", month.Format("2006-01"))
	if notification != "" {
		query.Set("notification", notification)
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) bankLink(carID domain.CarID, month time.Time, notification string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("tab", "expenses")
	query.Set("bank", "1")
	query.Set("month", month.Format("2006-01"))
	query.Set("notification", notification)
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) appLink(carID domain.CarID, tab, id string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	if tab != "" {
		query.Del("item")
		query.Del("expense")
		query.Set("tab", tab)
		switch tab {
		case "journal":
			if id != "" {
				query.Set("expense", id)
			}
		case "maintenance":
			if id != "" {
				query.Set("item", id)
			}
		}
	}
	link.RawQuery = query.Encode()
	return link.String()
}

func (s *Service) actionLink(carID domain.CarID, action string) string {
	if s.publicURL == nil {
		return ""
	}
	link := *s.publicURL
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("action", action)
	link.RawQuery = query.Encode()
	return link.String()
}

func monthlyReportText(r *store.MonthlyReport, currency string) string {
	return monthlyReportHTML(r, currency, monthlyReportLinks{})
}

func monthlyReportHTML(r *store.MonthlyReport, currency string, links monthlyReportLinks) string {
	for _, limit := range []int{min(len(r.Plan.Items), 100), 10, 5, 3, 1, 0} {
		text := renderMonthlyReport(r, currency, links, limit)
		if utf16Length(text) <= maxMonthlyReportUnits {
			return text
		}
	}
	return renderMonthlyReport(r, currency, links, 0)
}

const maxMonthlyReportUnits = 3800

func renderMonthlyReport(r *store.MonthlyReport, currency string, links monthlyReportLinks, maxPlanItems int) string {
	month := func(offset int) string {
		return strings.ToLower(domain.FormatMonthRU(r.Month.AddDate(0, offset, 0)))
	}
	var text strings.Builder
	text.WriteString(titleCard("📊", "Итоги за "+month(0), r.CarName))
	text.WriteString("\n\n<blockquote>")
	var summary []string
	if r.Current.EntryCount == 0 {
		summary = append(summary, "Расходов не записано")
	} else {
		summary = append(summary, fmt.Sprintf("Расходы · %s · операций %d", formatTotal(r.Current.TotalKopecks, currency), r.Current.EntryCount))
	}
	if r.Previous.EntryCount == 0 {
		summary = append(summary, fmt.Sprintf("За %s нет расходов для сравнения", month(-1)))
	} else {
		summary = append(summary, fmt.Sprintf("За %s · %s", month(-1), formatTotal(r.Previous.TotalKopecks, currency)))
		delta := new(big.Int).Sub(r.Current.TotalKopecks, r.Previous.TotalKopecks)
		if delta.Sign() == 0 {
			summary = append(summary, "Расходы не изменились")
		} else {
			change := formatTotal(delta, currency)
			if delta.Sign() > 0 {
				change = "+" + change
			}
			line := fmt.Sprintf("Изменение · %s", change)
			if pct := domain.ExactDeltaPercent(delta, r.Previous.TotalKopecks); pct != nil && pct.Sign() != 0 {
				line += fmt.Sprintf(" (%+d%%)", pct)
			}
			summary = append(summary, line)
		}
	}
	if r.DistanceKm == nil {
		summary = append(summary, "Для расчёта "+currencySymbol(currency)+"/км не хватает замеров пробега")
	} else if r.DistanceCoverage.Complete {
		cost := domain.CostPerUnit(r.Current.TotalKopecks, *r.DistanceKm)
		summary = append(summary, fmt.Sprintf("Пробег · %d км · %s/км", *r.DistanceKm, formatTotal(cost, currency)))
	} else {
		coverage := ""
		if r.DistanceCoverage.FromDate != "" || r.DistanceCoverage.ToDate != "" {
			coverage = fmt.Sprintf(" (%s — %s)", shortDate(r.DistanceCoverage.FromDate), shortDate(r.DistanceCoverage.ToDate))
		}
		summary = append(summary, fmt.Sprintf("Пробег · %d км · неполное покрытие замеров%s — стоимость километра не рассчитана", *r.DistanceKm, coverage))
	}
	if r.Fuel.TotalLiters > 0 || r.Fuel.ConsumptionLitersPer100Km != nil || r.Fuel.FillCount > 0 {
		line := "Топливо · " + formatVolumeRU(r.Fuel.TotalLiters) + " л"
		if r.Fuel.FillCount > 0 {
			line += fmt.Sprintf(" · заправок %d", r.Fuel.FillCount)
		}
		if r.Fuel.MissingVolumeCount > 0 {
			line += fmt.Sprintf(" · объём не указан у %d", r.Fuel.MissingVolumeCount)
		}
		if r.Fuel.ConsumptionLitersPer100Km != nil {
			line += " · расход " + formatDecimalRU(*r.Fuel.ConsumptionLitersPer100Km, 1) + " л/100 км"
			if r.Fuel.ConsumptionIntervals > 0 {
				line += fmt.Sprintf(" (полных интервалов: %d)", r.Fuel.ConsumptionIntervals)
			}
		} else {
			line += " · расход не рассчитан: нужны полные заправки с одометром"
		}
		summary = append(summary, line)
	} else if r.Fuel.FillCount > 0 {
		summary = append(summary, fmt.Sprintf("Заправок · %d · объём не указан — расход не рассчитан", r.Fuel.FillCount))
	}
	if r.Norm != nil {
		if replay := r.Norm.Backtest; replay != nil && replay.LastMonth == r.Month.Format("2006-01") {
			summary = append(summary, fmt.Sprintf("Поездки · по истории %s, по записям %s",
				formatTotal(replay.ExpectedKopecks, currency), formatTotal(replay.ActualKopecks, currency)))
		}
	}
	text.WriteString(strings.Join(summary, "\n"))
	text.WriteString("</blockquote>")
	writeMonthlyCategories(&text, r.CategoryChanges, currency)
	writeLargestExpenses(&text, r.Largest, currency, links)
	writeMonthlyPlan(&text, r.Plan, currency, links, maxPlanItems)

	text.WriteString("\n\n<b>Копилка авто · ")
	text.WriteString(html.EscapeString(month(1)))
	text.WriteString("</b>\n<blockquote>")
	var planLines []string
	plan := r.Forecast
	if n := r.Norm; n != nil && n.RecurringKopecks.Sign() >= 0 {
		monthly := new(big.Int).Add(n.RecurringKopecks, plan.MonthlyReserveKopecks)
		planLines = append(planLines, fmt.Sprintf("Ориентир с резервом · %s, из них на топливо, мойку и парковку · %s",
			formatTotal(monthly, currency), formatTotal(n.RecurringKopecks, currency)))
	}
	if plan.MonthlyReserveKopecks.Sign() > 0 {
		planLines = append(planLines, fmt.Sprintf("Отложите в этом месяце %s на ТО и документы", formatTotal(plan.MonthlyReserveKopecks, currency)))
		planLines = append(planLines, fmt.Sprintf("Среднее за 3 месяца по плану до %s", domain.FormatDateRU(plan.Until)))
	} else if !plan.Incomplete {
		planLines = append(planLines, "На ближайшие 3 месяца трат по плану нет")
	} else {
		planLines = append(planLines, "Для расчёта резерва не хватает данных")
	}
	if plan.UnknownCount > 0 {
		planLines = append(planLines, fmt.Sprintf("Без оценки · %d", plan.UnknownCount))
	}
	if len(plan.MissingTarget) > 0 {
		planLines = append(planLines, fmt.Sprintf("Без срока · %d", len(plan.MissingTarget)))
	}
	if len(plan.Unscheduled)+len(plan.CalendarOnly) > 0 {
		planLines = append(planLines, "Для части дел не хватает замеров пробега")
	}
	upcoming := plan.Entries[:min(len(plan.Entries), 3)]
	for _, item := range upcoming {
		price := "цена неизвестна"
		if item.AmountKopecks != nil {
			price = formatAmount(*item.AmountKopecks, currency)
		}
		date := item.Date[8:] + "." + item.Date[5:7]
		switch item.Reason {
		case "mileage":
			date += " по пробегу"
		case "overdue":
			date = "Просрочено"
		}
		planLines = append(planLines, fmt.Sprintf("• %s · %s · %s", date, html.EscapeString(item.Title), price))
	}
	if remaining := len(plan.Entries) - len(upcoming); remaining > 0 {
		planLines = append(planLines, fmt.Sprintf("Ещё в плане · %d", remaining))
	}
	text.WriteString(strings.Join(planLines, "\n"))
	text.WriteString("</blockquote>")
	return text.String()
}

func writeMonthlyCategories(text *strings.Builder, categories []domain.CategoryComparison, currency string) {
	lines := make([]string, 0, len(categories))
	for _, c := range categories {
		if c.CurrentKopecks.Sign() == 0 && c.PreviousKopecks.Sign() == 0 {
			continue
		}
		line := "• " + domain.CategoryLabelRU(c.Category) + " · " + formatTotal(c.CurrentKopecks, currency)
		if c.DeltaPercent != nil && c.PreviousKopecks.Sign() > 0 && *c.DeltaPercent != 0 {
			line += fmt.Sprintf(" (%+d%%)", *c.DeltaPercent)
		}
		lines = append(lines, line)
	}
	if len(lines) == 0 {
		return
	}
	text.WriteString("\n\n<b>По категориям</b>\n<blockquote>")
	text.WriteString(strings.Join(lines, "\n"))
	text.WriteString("</blockquote>")
}

func writeLargestExpenses(text *strings.Builder, items []domain.MonthlyExpenseItem, currency string, links monthlyReportLinks) {
	if len(items) == 0 {
		return
	}
	lines := make([]string, 0, min(len(items), 3))
	for _, item := range items[:min(len(items), 3)] {
		date := item.Date
		if len(date) >= 10 {
			date = date[8:10] + "." + date[5:7]
		}
		label := html.EscapeString(domain.CategoryLabelRU(item.Category))
		if links.expense != nil {
			if link := links.expense(item.ExpenseID); link != "" {
				label = "<a href=\"" + html.EscapeString(link) + "\">" + label + "</a>"
			}
		}
		// Expense comments are private journal text and never enter Telegram.
		lines = append(lines, "• "+date+" · "+label+" · "+formatAmount(item.AmountKopecks, currency))
	}
	text.WriteString("\n\n<b>Крупнейшие расходы</b>\n<blockquote>")
	text.WriteString(strings.Join(lines, "\n"))
	text.WriteString("</blockquote>")
}

func writeMonthlyPlan(text *strings.Builder, plan domain.MonthlyPlan, currency string, links monthlyReportLinks, maxItems int) {
	if len(plan.Items) == 0 || maxItems <= 0 {
		return
	}
	text.WriteString("\n\n<b>План на следующий месяц</b>\n<blockquote>")
	lines := make([]string, 0, min(len(plan.Items), maxItems)+2)
	for i, item := range plan.Items {
		if i >= maxItems {
			lines = append(lines, fmt.Sprintf("Ещё в плане · %d", len(plan.Items)-maxItems))
			break
		}
		title := html.EscapeString(item.Title)
		link := ""
		switch item.TargetType {
		case "maintenance":
			if links.maintenance != nil {
				link = links.maintenance(item.TargetID)
			}
		case "insurance":
			link = links.insurance
		case "tires":
			link = links.tires
		}
		line := "• " + planWhen(item, plan.AsOf) + " · " + title
		if item.Amount != nil && *item.Amount > 0 {
			line += " · " + formatAmount(*item.Amount, currency)
		}
		if link != "" {
			line += " · <a href=\"" + html.EscapeString(link) + "\">Открыть</a>"
		}
		lines = append(lines, line)
	}
	if plan.KnownKopecks != nil && plan.KnownKopecks.Sign() > 0 {
		label := "Итого"
		if plan.UnknownCount > 0 {
			label = "Итого по известным ценам"
		}
		lines = append(lines, label+" · "+formatTotal(plan.KnownKopecks, currency))
	}
	text.WriteString(strings.Join(lines, "\n"))
	text.WriteString("</blockquote>")
}

func planWhen(item domain.MonthlyPlanItem, today string) string {
	if item.End != "" {
		if item.Date < today {
			return "до " + shortDate(item.End)
		}
		return shortDate(item.Date) + "–" + shortDate(item.End)
	}
	return shortDate(item.Date)
}

func shortDate(iso string) string {
	if len(iso) < 10 {
		return iso
	}
	return iso[8:10] + "." + iso[5:7]
}

func formatVolumeRU(value float64) string {
	return strings.TrimRight(strings.TrimRight(formatDecimalRU(value, 1), "0"), ",.")
}

func formatDecimalRU(value float64, digits int) string {
	return strings.Replace(strconv.FormatFloat(value, 'f', digits, 64), ".", ",", 1)
}

func utf16Length(s string) int {
	return len(utf16.Encode([]rune(s)))
}
