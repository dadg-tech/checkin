package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"strconv"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/ops"
	"checkin/server/internal/partnerbot"
	"checkin/server/internal/pilot"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
	"checkin/server/internal/weather"
)

type pilotRuntime struct {
	partners []pilot.Partner
	forecast pilot.Forecast
	workers  sync.WaitGroup
	stop     context.CancelFunc
}

type pilotConfig struct {
	disabled bool
	token    string
	botID    int64
	partners []pilot.Partner
}

func readPilotConfig(ownerToken string, getenv func(string) string) (pilotConfig, error) {
	var cfg pilotConfig
	token := strings.TrimSpace(getenv("PARTNER_BOT_TOKEN"))
	raw := strings.TrimSpace(getenv("PILOT_PARTNERS"))
	if token != "" && raw != "" && strings.TrimSpace(ownerToken) == "" {
		return cfg, errors.New("PARTNER_BOT_TOKEN and PILOT_PARTNERS require TELEGRAM_BOT_TOKEN")
	}
	enabled, err := moduleFlag(getenv, "ENABLE_PILOT", true)
	if err != nil {
		return cfg, err
	}
	if !enabled {
		return pilotConfig{disabled: true}, nil
	}
	if token == "" || raw == "" {
		return cfg, nil
	}
	prefix, secret, _ := strings.Cut(token, ":")
	ownerID, _, _ := strings.Cut(strings.TrimSpace(ownerToken), ":")
	id, err := strconv.ParseInt(prefix, 10, 64)
	if err != nil || id <= 0 || prefix != strconv.FormatInt(id, 10) || prefix == ownerID || secret == "" || strings.ContainsAny(secret, ": \n\t\r") {
		return cfg, errors.New("set PARTNER_BOT_TOKEN to a separate Telegram bot token")
	}
	partners, err := pilot.ParsePartners(raw)
	if err != nil {
		return cfg, err
	}
	return pilotConfig{token: token, botID: id, partners: partners}, nil
}

// Local readiness check. Do not poll Telegram, send messages or mutate bindings.
func pilotStatus(ctx context.Context, db *store.Store, w io.Writer, getenv func(string) string) error {
	cfg, err := readPilotConfig(getenv("TELEGRAM_BOT_TOKEN"), getenv)
	if err != nil {
		return err
	}
	if len(cfg.partners) == 0 {
		return errors.New("pilot disabled: configure PARTNER_BOT_TOKEN and PILOT_PARTNERS")
	}
	var available bool
	for _, p := range cfg.partners {
		accepting, pending, err := db.PilotRecipientStatus(ctx, p.ID, p.Kind, p.TelegramID, cfg.botID)
		if err != nil {
			return fmt.Errorf("check pilot binding for %s after server start: %w", p.ID, err)
		}
		status := "awaiting /ready"
		if accepting {
			status = "accepting"
			available = available || p.Kind != "shop"
		}
		if _, err := fmt.Fprintf(w, "%s (%s): %s, notifications retrying: %d\n", p.ID, p.Kind, status, pending); err != nil {
			return err
		}
	}
	if !available {
		return errors.New("no service or care partner accepting new requests")
	}
	return nil
}

func startPilot(ctx context.Context, db *store.Store, ownerToken string, sender reminders.Sender, mode processMode, weatherClient *weather.Client, watchdog *ops.Watchdog, errorTracker *ops.ErrorTracker, getenv func(string) string) (*pilotRuntime, error) {
	runtime := &pilotRuntime{}
	cfg, err := readPilotConfig(ownerToken, getenv)
	if err != nil {
		return nil, err
	}
	if cfg.disabled {
		return runtime, nil
	}
	partners := cfg.partners
	if len(partners) == 0 {
		return runtime, db.BindPartners(ctx, nil, 0)
	}
	b, err := partnerbot.New(cfg.token, partners, db)
	if err != nil {
		return nil, err
	}
	if err = db.BindPartners(ctx, partners, cfg.botID); err != nil {
		return nil, err
	}
	runtime.partners = partners
	ctx, runtime.stop = context.WithCancel(ctx)
	if mode.polling {
		startSupervisedWorker(ctx, &runtime.workers, watchdog, errorTracker, workerSpec{
			Name: "partner_bot",
			Run: func(runCtx context.Context) {
				b.Start(runCtx)
			},
		})
	}
	if mode.jobs {
		startSupervisedWorker(ctx, &runtime.workers, watchdog, errorTracker, workerSpec{
			Name: "pilot_notices",
			Run: func(runCtx context.Context) {
				runPilotNotices(runCtx, db, partners, b.Send, sender)
			},
		})
	}
	if mode.http && weatherClient != nil && weatherClient.Enabled() {
		// Shares one Open-Meteo client with the weather cache, but polls the
		// distinct precipitation_probability_max field used for WashDay.
		startSupervisedWorker(ctx, &runtime.workers, watchdog, errorTracker, workerSpec{
			Name: "pilot_weather_forecast",
			Run: func(runCtx context.Context) {
				runtime.forecast.Run(runCtx, weatherClient)
			},
		})
	}
	return runtime, nil
}

func (p *pilotRuntime) close() {
	if p.stop != nil {
		p.stop()
		p.workers.Wait()
	}
}

type sendPartner func(context.Context, int64, string) error

func runPilotNotices(ctx context.Context, db *store.Store, partners []pilot.Partner, send sendPartner, sender reminders.Sender) {
	chats := map[string]int64{}
	for _, p := range partners {
		chats[p.ID] = p.TelegramID
	}
	ticker := time.NewTicker(5 * time.Second)
	defer ticker.Stop()
	for {
		batch, err := db.PilotNotices(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Warn("cannot load pilot notifications")
		}
		for _, n := range batch {
			if ctx.Err() != nil {
				return
			}
			err := sendPilotNotice(ctx, n, chats, send, sender)
			if err = db.FinishPilotNotice(ctx, n.ID, err != nil); err != nil && ctx.Err() == nil {
				slog.Warn("cannot acknowledge pilot notification")
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func sendPilotNotice(ctx context.Context, n store.PilotNotice, chats map[string]int64, send sendPartner, sender reminders.Sender) error {
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	line := fmt.Sprintf("Заявка №%d. ", n.RequestID)
	if n.Partner == "" {
		if sender == nil {
			return errors.New("owner Telegram sender is unavailable for pilot notice")
		}
		if n.ChatID == 0 {
			return nil
		}
		switch {
		case n.Event == "offer" && n.State == "open":
			line += "Получено предложение. Сравните цены в разделе ТО."
		case n.Event == "declined" && n.State == "open":
			line += "Партнёр отказался от заявки. Проверьте остальные предложения в разделе ТО."
		case n.Event == "partner_cancelled" && n.State == "cancelled":
			line += "Партнёр отказался от записи. Визит отменён."
		case n.Event == "revision" && n.State == "booked":
			line += "СТО предложила изменения. Проверьте состав работ и стоимость в разделе ТО."
		case n.Event == "reported" && n.State == "reported":
			line += "Проверьте заказ-наряд в разделе ТО и подтвердите расходы."
		default:
			return nil
		}
		_, err := sender.SendReminder(ctx, n.ChatID, line, "")
		return err
	}
	expected := n.Event
	if expected == "rejected" || expected == "agreed" {
		expected = "booked"
	}
	if n.State != expected || chats[n.Partner] == 0 {
		return nil
	}
	switch n.Event {
	case "open":
		line += "Новая заявка в Казани. Посмотреть и ответить /requests"
	case "booked":
		line += "Клиент выбрал ваше предложение. Подробности /requests"
	case "cancelled":
		line += "Запись отменена."
	case "agreed":
		line += "Владелец согласовал изменения. Сверьте условия в /requests"
	case "confirmed":
		line += "Владелец подтвердил заказ-наряд."
	case "rejected":
		line += "Владелец вернул наряд на исправление. Проверьте /requests"
	default:
		return nil
	}
	return send(ctx, chats[n.Partner], line)
}
