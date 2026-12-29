package main

import (
	"cmp"
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
	_ "time/tzdata"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/botchat"
	"checkin/server/internal/domain"
	"checkin/server/internal/ops"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
)

func main() {
	location, err := time.LoadLocation(cmp.Or(os.Getenv("TZ"), "Europe/Moscow"))
	if err != nil || location == nil {
		location = domain.MoscowLocation
	}
	time.Local = location
	domain.SetDefaultLocation(location)

	ops.ConfigureLogging(os.Stderr, env("LOG_FORMAT", "json"), env("LOG_LEVEL", "info"))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Getenv); err != nil {
		slog.Error("checkin server", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, getenv func(string) string) error {
	startup, err := parseCommand(args)
	if err != nil {
		return err
	}
	command, args, mode := startup.name, startup.args, startup.mode
	split := startup.service && command != "serve"

	if command == "sync-bot" {
		return syncBotProfile(ctx, startup.syncSkipPhoto, getenv)
	}
	if command == "migrate-db" {
		return runMigrateDB(ctx, args, os.Stdout)
	}

	dataDir := cmp.Or(getenv("DATA_DIR"), "./data")
	if startup.service || command == "migrate" || command == "account-deletion" {
		lock, err := lockDataDir(dataDir, split)
		if err != nil {
			return err
		}
		defer lock.Close()
	}
	if command == "bot" || command == "worker" {
		lock, err := lockRole(dataDir, command)
		if err != nil {
			return err
		}
		defer lock.Close()
	}
	if command == "restore" {
		return restoreBackup(ctx, args, dataDir, getenv)
	}
	if command == "backup" {
		return createBackup(ctx, args[0], dataDir, getenv)
	}

	files, err := configureMedia(dataDir, startup.service, getenv)
	if err != nil {
		return err
	}
	db, err := openRuntimeStore(ctx, startup, dataDir, split, getenv)
	if err != nil || db == nil {
		return err
	}
	defer db.Close()
	db.SetMediaFiles(files)
	db.SetMediaQuota(store.MediaQuota{
		MaxBytes: mediaQuotaLimit(getenv("CHECKIN_MAX_CAR_MEDIA_BYTES")),
		MaxFiles: mediaQuotaLimit(getenv("CHECKIN_MAX_CAR_MEDIA_FILES")),
	})
	if command == "pilot-status" {
		return pilotStatus(ctx, db, os.Stdout, getenv)
	}
	if !split {
		if err := db.Migrate(ctx); err != nil {
			return fmt.Errorf("migrate database: %w", err)
		}
	}
	if command == "migrate" {
		return nil
	}
	if command == "account-deletion" {
		return runAccountDeletion(ctx, db, dataDir, args[0], os.Stdin, os.Stdout)
	}
	if mode.http {
		if err := db.EnableSummaryReaders(ctx); err != nil {
			return fmt.Errorf("open summary readers: %w", err)
		}
		if err := db.EnableAnalyticsReader(ctx); err != nil {
			return fmt.Errorf("open analytics reader: %w", err)
		}
	}

	settings, err := configureRuntime(db, command, mode, getenv)
	if err != nil {
		return err
	}
	if err := prepareRuntimeStore(ctx, db, dataDir, split, settings.auth, settings.club); err != nil {
		return err
	}
	return runServices(ctx, db, files, dataDir, command, mode, settings, getenv)
}

func mediaQuotaLimit(raw string) int64 {
	value, err := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	if err != nil || value < 0 {
		return 0
	}
	return value
}

func serve(ctx context.Context, server *http.Server) error {
	result := make(chan error, 1)
	go func() {
		slog.Info("checkin server listening", "addr", server.Addr)
		result <- server.ListenAndServe()
	}()
	select {
	case err := <-result:
		return err
	case <-ctx.Done():
		shutdown, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		if err := server.Shutdown(shutdown); err != nil {
			_ = server.Close()
			return err
		}
		return nil
	}
}

func authConfig(getenv func(string) string) (auth.Config, error) {
	config := auth.Config{
		DevBypass:          getenv("DEV_ALLOW_BYPASS") == "1",
		Issuer:             cmp.Or(getenv("TELEGRAM_OIDC_ISSUER"), auth.DefaultIssuer),
		ClientID:           getenv("TELEGRAM_OIDC_CLIENT_ID"),
		ClientSecret:       getenv("TELEGRAM_OIDC_CLIENT_SECRET"),
		RedirectURL:        getenv("TELEGRAM_OIDC_REDIRECT_URL"),
		BotToken:           getenv("TELEGRAM_BOT_TOKEN"),
		BotUsername:        strings.TrimPrefix(strings.TrimSpace(getenv("TELEGRAM_BOT_USERNAME")), "@"),
		DADGIssuer:         getenv("DADG_ID_ISSUER"),
		DADGClientID:       getenv("DADG_ID_CLIENT_ID"),
		DADGRedirectURL:    getenv("DADG_ID_REDIRECT_URL"),
		DADGRequirePasskey: getenv("DADG_ID_REQUIRE_PASSKEY") == "1" || strings.EqualFold(getenv("DADG_ID_REQUIRE_PASSKEY"), "true"),
		AppEntryPath:       cmp.Or(getenv("APP_ENTRY_PATH"), "/"),
	}
	if keyFile := strings.TrimSpace(getenv("DADG_ID_PRIVATE_KEY_FILE")); keyFile != "" {
		data, readErr := os.ReadFile(keyFile)
		if readErr != nil {
			return auth.Config{}, errors.New("DADG_ID_PRIVATE_KEY_FILE could not be read")
		}
		config.DADGPrivateKey = strings.TrimSpace(string(data))
	} else {
		config.DADGPrivateKey = strings.TrimSpace(getenv("DADG_ID_PRIVATE_KEY"))
	}
	if err := auth.ValidateDADGPrivateKey(config.DADGPrivateKey); err != nil {
		return auth.Config{}, err
	}
	var err error
	config.CookieSecure, err = strconv.ParseBool(cmp.Or(getenv("COOKIE_SECURE"), "1"))
	if err != nil {
		return auth.Config{}, errors.New("COOKIE_SECURE must be a boolean (1 or 0)")
	}
	if owner := strings.TrimSpace(getenv("OWNER_TELEGRAM_ID")); owner != "" {
		config.OwnerTelegramID, err = strconv.ParseInt(owner, 10, 64)
		if err != nil || config.OwnerTelegramID <= 0 {
			return auth.Config{}, errors.New("OWNER_TELEGRAM_ID must be a positive integer")
		}
	}
	if key := getenv("LOCAL_LOGIN_KEY"); key != "" {
		if raw, err := hex.DecodeString(key); err != nil || len(raw) != 32 {
			return auth.Config{}, errors.New("LOCAL_LOGIN_KEY must be 64 hex characters generated from 32 random bytes")
		}
		if config.DevBypass || !config.CookieSecure || config.OwnerTelegramID != 0 || config.BotToken != "" || config.ClientID != "" || config.ClientSecret != "" || config.RedirectURL != "" || config.DADGClientID != "" || config.DADGRedirectURL != "" || strings.TrimSpace(getenv("WHITELIST_TELEGRAM_IDS")) != "" {
			return auth.Config{}, errors.New("LOCAL_LOGIN_KEY requires secure cookies, disabled dev bypass and no Telegram, DADG ID, owner or whitelist settings")
		}
		config.LocalLoginKey = key
	}
	return config, nil
}

type clubSettings struct {
	chatIDs    []int64
	ttl        time.Duration
	tributeURL string
	whitelist  []int64
}

func clubAccessConfig(getenv func(string) string) (clubSettings, error) {
	if strings.TrimSpace(getenv("PRO_TELEGRAM_IDS")) != "" {
		return clubSettings{}, errors.New("PRO_TELEGRAM_IDS was removed; set WHITELIST_TELEGRAM_IDS")
	}
	settings := clubSettings{ttl: access.DefaultTTL}
	raw := strings.TrimSpace(getenv("CLUB_CHANNEL_IDS"))
	if raw == "" {
		raw = strings.TrimSpace(getenv("ACCESS_CHAT_ID"))
	}
	if raw != "" {
		for field := range strings.SplitSeq(raw, ",") {
			id, err := strconv.ParseInt(strings.TrimSpace(field), 10, 64)
			if err != nil || id == 0 {
				return clubSettings{}, errors.New("CLUB_CHANNEL_IDS must be a comma-separated list of non-zero integers")
			}
			if !slices.Contains(settings.chatIDs, id) {
				settings.chatIDs = append(settings.chatIDs, id)
			}
		}
	}
	var err error
	if rawTTL := strings.TrimSpace(getenv("ACCESS_CACHE_TTL_SEC")); rawTTL != "" {
		seconds, parseErr := strconv.ParseInt(rawTTL, 10, 32)
		if parseErr != nil || seconds <= 0 {
			return clubSettings{}, errors.New("ACCESS_CACHE_TTL_SEC must be a positive number of seconds")
		}
		settings.ttl = time.Duration(seconds) * time.Second
	} else if legacyTTL := strings.TrimSpace(getenv("ACCESS_CHECK_TTL")); legacyTTL != "" {
		settings.ttl, err = time.ParseDuration(legacyTTL)
		if err != nil || settings.ttl <= 0 {
			return clubSettings{}, errors.New("ACCESS_CHECK_TTL must be a positive duration, for example 10m")
		}
	}
	tribute := strings.TrimSpace(getenv("TRIBUTE_SUBSCRIBE_URL"))
	if tribute == "" {
		tribute = strings.TrimSpace(getenv("TRIBUTE_URL"))
	}
	if tribute != "" {
		parsed, err := url.Parse(tribute)
		if err != nil || parsed.Scheme != "https" || parsed.Hostname() == "" || parsed.User != nil {
			return clubSettings{}, errors.New("TRIBUTE_SUBSCRIBE_URL must be an absolute HTTPS URL")
		}
		settings.tributeURL = tribute
	}
	settings.whitelist, err = positiveIDs(getenv("WHITELIST_TELEGRAM_IDS"))
	return settings, err
}

func positiveIDs(raw string) ([]int64, error) {
	if strings.TrimSpace(raw) == "" {
		return nil, nil
	}
	var ids []int64
	for field := range strings.SplitSeq(raw, ",") {
		id, err := strconv.ParseInt(strings.TrimSpace(field), 10, 64)
		if err != nil || id <= 0 {
			return nil, errors.New("WHITELIST_TELEGRAM_IDS must be a comma-separated list of positive integers")
		}
		ids = append(ids, id)
	}
	return ids, nil
}

func syncBotProfile(ctx context.Context, skipPhoto bool, getenv func(string) string) error {
	token := strings.TrimSpace(getenv("TELEGRAM_BOT_TOKEN"))
	if token == "" {
		return errors.New("TELEGRAM_BOT_TOKEN is required for sync-bot")
	}
	profile, err := botchat.DefaultBotProfile(getenv("APP_PUBLIC_URL"))
	if err != nil {
		return err
	}
	tgBot, err := bot.New(token, bot.WithSkipGetMe())
	if err != nil {
		return fmt.Errorf("configure Telegram bot: %w", err)
	}
	syncCtx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	report, err := botchat.SyncProfile(syncCtx, tgBot, profile, botchat.SyncProfileOptions{
		SkipPhoto: skipPhoto,
	})
	if err != nil {
		return err
	}
	slog.Info(
		"telegram bot profile synced",
		"name", report.NameSynced,
		"shortDescription", report.ShortDescriptionSynced,
		"description", report.DescriptionSynced,
		"photo", report.PhotoSynced,
		"menuButton", report.MenuButtonSynced,
		"settings", report.SettingsSynced,
	)
	for _, w := range report.Warnings {
		slog.Warn("telegram bot profile sync warning", "detail", w)
	}
	return nil
}

func superviseWorker(ctx context.Context, wd *ops.Watchdog, tracker *ops.ErrorTracker, name string, fn func(context.Context)) {
	backoff := 2 * time.Second
	for ctx.Err() == nil {
		iterCtx, cancel := context.WithCancel(ctx)
		wd.SetCancel(name, cancel)
		panicked := false
		func() {
			defer cancel()
			defer func() {
				if recovered := recover(); recovered != nil {
					panicked = true
					slog.Error("background worker panic recovered", "worker", name)
					if tracker != nil {
						_, _ = tracker.Capture(ctx, ops.ErrorEvent{
							Source: "server_panic", Level: "fatal", Code: "worker_panic", Route: "worker/" + name,
						})
					}
				}
			}()
			fn(iterCtx)
		}()
		if ctx.Err() != nil {
			wd.MarkExited(name, true)
			return
		}
		if !panicked {
			slog.Warn("background worker stopped unexpectedly; restarting", "worker", name, "backoffSeconds", int(backoff.Seconds()))
		}
		wd.MarkExited(name, false)
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			wd.MarkExited(name, true)
			return
		case <-timer.C:
		}
		wd.RecordRestart(name)
		backoff = min(backoff*2, 30*time.Second)
	}
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
