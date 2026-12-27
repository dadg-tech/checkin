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
	var link, insight string
	if currency == "RUB" {
		link = s.bankLink(scope.CarID, report.Month, ref)
		insight = s.digestInsight(ctx, scope, "monthly", report.Month.Format("2006-01"), func() ai.DigestInsightInput {
			return monthlyInsightInput(report)
		})
	}
	msg := deliveryMessage{Text: appendDigestInsight(monthlyReportText(report, currency), insight), HTML: true, Silent: true}
	if _, ok := s.sender.(richSender); ok {
		if link != "" {
			msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{linkButton("Сверить месяц", link)})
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

func monthlyReportText(r *store.MonthlyReport, currency string) string {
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
	} else {
		cost := domain.CostPerUnit(r.Current.TotalKopecks, *r.DistanceKm)
		summary = append(summary, fmt.Sprintf("Пробег · %d км · %s/км", *r.DistanceKm, formatTotal(cost, currency)))
	}
	if r.Norm != nil {
		if replay := r.Norm.Backtest; replay != nil && replay.LastMonth == r.Month.Format("2006-01") {
			summary = append(summary, fmt.Sprintf("Поездки · по истории %s, по записям %s",
				formatTotal(replay.ExpectedKopecks, currency), formatTotal(replay.ActualKopecks, currency)))
		}
	}
	text.WriteString(strings.Join(summary, "\n"))
	text.WriteString("</blockquote>")
	writeMonthlyPlan(&text, r.Plan, currency)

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

func writeMonthlyPlan(text *strings.Builder, plan domain.MonthlyPlan, currency string) {
	if len(plan.Items) == 0 {
		return
	}
	text.WriteString("\n\n<b>План на следующий месяц</b>\n<blockquote>")
	lines := make([]string, 0, len(plan.Items)+1)
	for _, item := range plan.Items {
		line := "• " + planWhen(item, plan.AsOf) + " · " + html.EscapeString(item.Title)
		if item.Amount != nil && *item.Amount > 0 {
			line += " · " + formatAmount(*item.Amount, currency)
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
