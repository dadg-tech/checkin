package reminders

import (
	"context"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

func (s *Service) RunParkingTimers(ctx context.Context, interval time.Duration) {
	if interval <= 0 || s == nil || s.sender == nil {
		return
	}
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if _, err := s.CheckDueParkingTimers(ctx); err != nil && ctx.Err() == nil {
			slog.Warn("check parking timers", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (s *Service) CheckDueParkingTimers(ctx context.Context) (int, error) {
	if s == nil || s.sender == nil {
		return 0, ErrUnavailable
	}
	now := s.clock()
	warnings, err := s.store.ClaimDueParkingWarnings(ctx, now, 25)
	if err != nil {
		return 0, err
	}
	var sent int
	var problems error
	for _, warning := range warnings {
		delivered, err := s.sendParkingWarning(ctx, warning, now)
		if delivered {
			sent++
		}
		problems = errors.Join(problems, err)
	}
	return sent, problems
}

func (s *Service) sendParkingWarning(ctx context.Context, w store.DueParkingWarning, now time.Time) (bool, error) {
	release := func(err error) (bool, error) {
		retryCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return false, errors.Join(err, s.store.ReleaseParkingWarning(retryCtx, w.Session.ID, w.ClaimToken))
	}
	readOnly, err := s.readOnly(ctx, w.OwnerID)
	if err != nil {
		return release(err)
	}
	if readOnly {
		return false, nil
	}
	scope, err := s.store.AuthorizeCar(ctx, w.UserID, w.Session.CarID, store.PermRecord)
	if errors.Is(err, store.ErrNotFound) || errors.Is(err, domain.ErrAccessReadOnly) {
		return false, nil
	}
	if err != nil {
		return release(err)
	}
	active, err := s.forCar(scope).ClaimedParkingWarning(ctx, w.Session.ID, w.ClaimToken)
	if errors.Is(err, store.ErrNotFound) {
		return false, nil
	}
	if err != nil {
		return release(err)
	}
	currency, err := s.forCar(scope).Currency(ctx)
	if err != nil {
		return release(err)
	}
	w.Session = active
	if ctx.Err() != nil {
		return release(ctx.Err())
	}
	cfg, err := s.garage.NotificationConfig(ctx, w.UserID, now)
	recipient := domain.User{TelegramID: cfg.TelegramID}
	if err != nil || !cfg.State.Telegram.Enabled || !recipient.HasTelegramChat() {
		return release(err)
	}
	_, err = s.dispatch(ctx, recipient.TelegramID, s.parkingWarning(w, now, currency))
	if err == nil {
		confirmCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return true, s.store.ConfirmParkingWarningSent(confirmCtx, w.Session.ID, w.ClaimToken, s.clock())
	}
	if rejectedReminder(s.sender, err) && !errors.Is(err, bot.ErrorBadRequest) &&
		!errors.Is(err, bot.ErrorForbidden) && !errors.Is(err, bot.ErrorUnauthorized) && !errors.Is(err, bot.ErrorNotFound) {
		return release(err)
	}
	return false, err
}

func (s *Service) parkingWarning(w store.DueParkingWarning, now time.Time, currency string) deliveryMessage {
	p := w.Session
	expiry, _ := time.Parse(time.RFC3339, *p.ExpiresAt)
	title := "Парковка скоро закончится"
	if remaining := expiry.Sub(now); remaining > 0 {
		title = fmt.Sprintf("Парковка заканчивается через ~%d мин", (remaining+time.Minute-1)/time.Minute)
	}
	text := "🅿️ <b>" + title + "</b>\n" + html.EscapeString(w.CarName)
	if p.SpotNote != "" {
		text += "\n" + html.EscapeString(p.SpotNote)
	}
	if p.ZoneCode != "" {
		text += "\nЗона " + html.EscapeString(p.ZoneCode)
	}
	text += "\nДо " + expiry.In(domain.MoscowLocation).Format("15:04") + " МСК"
	if p.HourlyRateKopecks != nil && currency == "RUB" {
		start, _ := time.Parse(time.RFC3339, p.StartedAt)
		cost := domain.EstimateParkingCostKopecks(start, expiry, *p.HourlyRateKopecks)
		text += fmt.Sprintf("\nПримерная стоимость — %d ₽", cost/100)
	}
	key := fmt.Sprintf("%d:%d", p.CarID, p.ID)
	msg := deliveryMessage{Text: text, HTML: true, LinkURL: domain.ParkingAppURL(s.publicURL, p.CarID), LinkLabel: "Открыть парковку"}
	msg.Buttons = [][]models.InlineKeyboardButton{
		{{Text: "+30 мин", CallbackData: "pk_ext:" + key + ":30"}, {Text: "+1 час", CallbackData: "pk_ext:" + key + ":60"}},
		{{Text: "Уехал", CallbackData: "pk_end:" + key}},
	}
	if _, extend := domain.FormatParkingSMS(p.CityCode, "", "", 1, "extend"); extend != "" {
		_, stop := domain.FormatParkingSMS(p.CityCode, "", "", 0, "stop")
		msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{
			{Text: "SMS продлить (" + extend + ")", CopyText: &models.CopyTextButton{Text: extend}},
			{Text: "SMS стоп (" + stop + ")", CopyText: &models.CopyTextButton{Text: stop}},
		})
	}
	if currency == "RUB" {
		msg.Buttons[1] = append([]models.InlineKeyboardButton{{Text: "Записать в расходы", CallbackData: "pk_exp:" + key}}, msg.Buttons[1]...)
	}
	return msg
}
