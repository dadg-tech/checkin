package main

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ops"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

// A link is an operator assertion that the product grants the first channel.
// Telegram can verify the channel and both bots, not the Tribute product.
type pollingStatus interface {
	Snapshot() ops.PollerHealth
}

func monitorCheckout(ctx context.Context, client *bot.Bot, club clubSettings, poller pollingStatus, wd *ops.Watchdog, tracker *ops.ErrorTracker, workers *sync.WaitGroup) func() bool {
	if club.tributeURL == "" {
		return nil
	}
	if len(club.chatIDs) == 0 || client == nil || !poller.Snapshot().Enabled {
		slog.Warn("Tribute checkout hidden: missing channel or Telegram poller")
		return func() bool { return false }
	}
	var ready atomic.Bool
	startSupervisedWorker(ctx, workers, wd, tracker, workerSpec{
		Name: "checkout_probe",
		Run: func(runCtx context.Context) {
			ticker := time.NewTicker(time.Minute)
			defer ticker.Stop()
			first := true
			for {
				probe, cancel := context.WithTimeout(runCtx, 10*time.Second)
				ok := checkoutAvailable(probe, client, club.chatIDs[0])
				cancel()
				if ready.Swap(ok) != ok || first {
					slog.Info("Tribute channel check", "available", ok)
					first = false
				}
				select {
				case <-runCtx.Done():
					return
				case <-ticker.C:
				}
			}
		},
	})
	return func() bool {
		state := poller.Snapshot()
		return ready.Load() && state.Running && state.LastPollAt != "" && !state.Stale && state.ConsecutiveErrors == 0
	}
}

func checkoutAvailable(ctx context.Context, client *bot.Bot, id int64) bool {
	chat, err := client.GetChat(ctx, &bot.GetChatParams{ChatID: id})
	if err != nil || chat == nil || chat.ID != id || chat.Type != models.ChatTypeChannel || chat.Username != "" || len(chat.ActiveUsernames) > 0 {
		return false
	}
	admins, err := client.GetChatAdministrators(ctx, &bot.GetChatAdministratorsParams{ChatID: id, ReturnBots: new(true)})
	if err != nil {
		return false
	}
	var checkin bool
	var tributeID int64
	for _, member := range admins {
		admin := member.Administrator
		if admin == nil || !admin.User.IsBot {
			continue
		}
		if admin.User.ID == client.ID() {
			checkin = true
			continue
		}
		if strings.EqualFold(admin.User.Username, "tribute") && admin.CanInviteUsers && admin.CanRestrictMembers &&
			admin.CanPostMessages && admin.CanEditMessages && admin.CanDeleteMessages {
			tributeID = admin.User.ID
		}
	}
	if !checkin || tributeID <= 0 {
		return false
	}
	// Check the same API and parser that a subscriber's login will use.
	ok, err := (access.TelegramChecker{Bot: client, ChatID: id}).Member(ctx, tributeID)
	return err == nil && ok
}
