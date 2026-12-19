package reminders

import (
	"context"
	"errors"
	"fmt"
	"html"
	"math/big"
	"strings"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (s *Service) sendWeeklyDigest(ctx context.Context, scope domain.CarScope) error {
	now := s.clock()
	car := s.store.ForCar(scope)
	currency, err := car.Currency(ctx)
	if err != nil {
		return err
	}
	digest, err := car.ClaimWeeklyDigest(ctx, now)
	if err != nil || digest == nil {
		return err
	}

	text := weeklyDigestText(digest, s.weatherTriggers(digest.User, now), currency)
	var insight string
	if currency == "RUB" {
		insight = s.digestInsight(ctx, scope, "weekly", digest.WeekKey, func() ai.DigestInsightInput {
			return weeklyInsightInput(digest)
		})
	}
	sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
	id, err := s.dispatch(sendCtx, digest.TelegramID, deliveryMessage{
		Text: appendDigestInsight(text, insight), HTML: true, Silent: true,
	})
	cancelSend()

	saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelSave()
	if err == nil && id <= 0 {
		err = errMissingMessageID
	}
	if err != nil {
		if id == 0 && rejectedReminder(s.sender, err) {
			return errors.Join(err, car.FinishWeeklyDigest(saveCtx, digest, nil))
		}
		return err
	}
	return car.FinishWeeklyDigest(saveCtx, digest, &id)
}

func weeklyDigestText(d *store.WeeklyDigest, weather []domain.WeatherTrigger, currency string) string {
	mileage := "Пробег · для расчёта нужны два замера за неделю"
	if d.DistanceKm != nil {
		mileage = fmt.Sprintf("Пробег за неделю · %d км", *d.DistanceKm)
	}
	spend := "Траты · " + formatTotal(d.WeekSpendKopecks, currency)
	if norm := d.WeeklyNormKopecks; norm != nil && norm.Sign() > 0 {
		spend += " · норма ~" + formatTotal(norm, currency) + "/нед"
		delta := new(big.Int).Sub(d.WeekSpendKopecks, norm)
		if pct := domain.ExactDeltaPercent(delta, norm); pct != nil {
			spend += fmt.Sprintf(" (%+d%%)", pct)
		}
	}

	var events []string
	for _, trigger := range weather {
		events = append(events, "• "+html.EscapeString(trigger.Title()))
	}
	for _, event := range d.UpcomingInsurance {
		events = append(events, "• "+html.EscapeString(event.Title)+" · истекает "+html.EscapeString(shortDate(event.Date)))
	}
	for _, event := range d.UpcomingMaintenance {
		line := "• " + html.EscapeString(event.Title)
		switch {
		case event.Status == domain.MaintenanceOverdue:
			line += " · просрочено"
		case event.Date != "":
			line += " · " + html.EscapeString(shortDate(event.Date))
		default:
			line += " · скоро по пробегу"
		}
		events = append(events, line)
	}
	const maxEvents = 8
	if len(events) > maxEvents {
		remaining := len(events) - maxEvents
		events = append(events[:maxEvents], fmt.Sprintf("Ещё событий · %d", remaining))
	}
	if len(events) == 0 {
		events = append(events, "Спокойная неделя — плановых событий нет")
	}
	return titleCard("🚘", "Пульс гаража", d.CarName) + "\n\n<blockquote>" + mileage + "\n" + spend +
		"</blockquote>\n\n<b>На следующей неделе</b>\n<blockquote>" + strings.Join(events, "\n") + "</blockquote>"
}
