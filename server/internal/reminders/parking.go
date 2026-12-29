package reminders

import (
	"context"
	"errors"
	"fmt"
	"html"
	"log/slog"
	"net/url"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

func (s *Service) parkingChannels() []domain.NotificationChannel {
	if s == nil {
		return nil
	}
	var channels []domain.NotificationChannel
	if s.sender != nil {
		channels = append(channels, domain.ChannelTelegram)
	}
	if s.channels != nil && s.channels.push != nil {
		channels = append(channels, domain.ChannelWebPush)
	}
	return channels
}

func (s *Service) RunParkingTimers(ctx context.Context, interval time.Duration) {
	if interval <= 0 || len(s.parkingChannels()) == 0 {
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
	channels := s.parkingChannels()
	if len(channels) == 0 {
		return 0, ErrUnavailable
	}
	now := s.clock()
	warnings, err := s.store.ClaimDueParkingWarnings(ctx, now, 25, channels...)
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
	delivered := w.TelegramSent || w.WebPushSent
	var problems error
	var uncertain bool
	for _, channel := range s.parkingChannels() {
		if channel == domain.ChannelTelegram && w.TelegramSent || channel == domain.ChannelWebPush && w.WebPushSent {
			continue
		}
		err := s.deliverParkingChannel(ctx, w, channel, now)
		if errors.Is(err, store.ErrNotFound) || errors.Is(err, domain.ErrAccessReadOnly) {
			return false, problems
		}
		if errors.Is(err, ErrChannelNotReady) {
			continue
		}
		if err != nil {
			problems = errors.Join(problems, err)
			uncertain = uncertain || errors.Is(err, errChannelUncertain)
			continue
		}
		delivered = true
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		err = s.store.RecordParkingDelivery(saveCtx, w, channel)
		cancel()
		if err != nil {
			problems = errors.Join(problems, err)
			uncertain = true
		}
	}
	finishCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if delivered && problems == nil {
		return true, s.store.ConfirmParkingWarningSent(finishCtx, w.Session.ID, w.ClaimToken, s.clock())
	}
	if !uncertain {
		problems = errors.Join(problems, s.store.ReleaseParkingWarning(finishCtx, w.Session.ID, w.ClaimToken))
	}
	return false, problems
}

func (s *Service) deliverParkingChannel(ctx context.Context, w store.DueParkingWarning, channel domain.NotificationChannel, now time.Time) error {
	readOnly, err := s.readOnly(ctx, w.OwnerID)
	if err != nil {
		return err
	}
	if readOnly {
		return domain.ErrAccessReadOnly
	}
	scope, err := s.store.AuthorizeCar(ctx, w.UserID, w.Session.CarID, store.PermRecord)
	if err != nil {
		return err
	}
	repo := s.forCar(scope)
	w.Session, err = repo.ClaimedParkingWarning(ctx, w.Session.ID, w.ClaimToken)
	if err != nil {
		return err
	}
	if channel == domain.ChannelWebPush {
		msg, err := s.parkingPush(w, s.clock())
		if err != nil {
			return err
		}
		return s.channels.send(ctx, w.UserID, channel, msg, false, now)
	}
	cfg, err := s.garage.NotificationConfig(ctx, w.UserID, now)
	if err != nil {
		return err
	}
	recipient := domain.User{TelegramID: cfg.TelegramID}
	if !cfg.State.Telegram.Enabled || !recipient.HasTelegramChat() {
		return ErrChannelNotReady
	}
	currency, err := repo.Currency(ctx)
	if err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	_, err = s.dispatch(ctx, cfg.TelegramID, s.parkingWarning(w, now, currency))
	if err != nil && (!rejectedReminder(s.sender, err) || errors.Is(err, bot.ErrorBadRequest) ||
		errors.Is(err, bot.ErrorForbidden) || errors.Is(err, bot.ErrorUnauthorized) || errors.Is(err, bot.ErrorNotFound)) {
		return errors.Join(err, errChannelUncertain)
	}
	return err
}

func (s *Service) parkingPush(w store.DueParkingWarning, now time.Time) (ChannelMessage, error) {
	expiry, err := time.Parse(time.RFC3339, *w.Session.ExpiresAt)
	if err != nil {
		return ChannelMessage{}, err
	}
	if !expiry.After(now) {
		return ChannelMessage{}, ErrChannelNotReady
	}
	base := s.publicURL
	if base == nil {
		base = &url.URL{}
	}
	return ChannelMessage{
		Title:   "Парковка скоро закончится",
		Body:    w.CarName + " · до " + expiry.In(domain.MoscowLocation).Format("15:04") + " МСК",
		LinkURL: domain.ParkingAppURL(base, w.Session.CarID),
		Tag:     fmt.Sprintf("checkin-parking-%d", w.Session.ID),
		ttl:     expiry.Sub(now),
	}, nil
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
