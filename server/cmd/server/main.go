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
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/botchat"
	"checkin/server/internal/documenttool"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/intake"
	"checkin/server/internal/ops"
	"checkin/server/internal/pilot"
	"checkin/server/internal/processhealth"
	"checkin/server/internal/receipts"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
	"checkin/server/internal/weather"
	"checkin/server/internal/webhooks"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

func main() {
	ops.ConfigureLogging(os.Stderr, env("LOG_FORMAT", "json"), env("LOG_LEVEL", "info"))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if err := run(ctx, os.Args[1:], os.Getenv); err != nil {
		slog.Error("checkin server", "error", err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string, getenv func(string) string) error {
	command := "serve"
	if len(args) > 0 {
		command, args = args[0], args[1:]
	}
	mode, service := processModes[command]
	split := service && command != "serve"
	var syncSkipPhoto bool
	switch {
	case service && len(args) == 0:
	case command == "pilot-status" && len(args) == 0:
	case command == "migrate" && len(args) == 0:
	case command == "migrate-db":
	case command == "sync-bot" && len(args) == 0:
	case command == "sync-bot" && len(args) == 1 && args[0] == "--skip-photo":
		syncSkipPhoto = true
	case command == "backup" && len(args) == 1 && args[0] != "":
	case command == "restore":
	case command == "account-deletion" && len(args) == 1 && slices.Contains([]string{"init", "confirm", "retry"}, args[0]):
	default:
		return errors.New("usage: server [serve | api | worker | bot | migrate | migrate-db --from <src> --to <dst> [--force] [--verify-only] | pilot-status | sync-bot [--skip-photo] | backup <out-path> | restore [--new-instance | --force] [--legacy-plaintext] [--deletion-registry path] [--legacy-owner id] <archive-path|-> | account-deletion <init|confirm|retry>]")
	}

	if command == "sync-bot" {
		return syncBotProfile(ctx, syncSkipPhoto)
	}
	if command == "migrate-db" {
		return runMigrateDB(ctx, args, os.Stdout)
	}

	dataDir := cmp.Or(getenv("DATA_DIR"), "./data")
	if service || command == "migrate" || command == "account-deletion" {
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

	var files uploads.Store
	if service {
		ring, err := uploads.LoadKeyRing(getenv("UPLOAD_ENCRYPTION_KEYS"), getenv("UPLOAD_ENCRYPTION_KEYS_FILE"))
		if err != nil {
			return err
		}
		uploadsDir := filepath.Join(dataDir, "uploads")
		if err := uploads.CheckEncryptionConfig(uploadsDir, ring); err != nil {
			if errors.Is(err, uploads.ErrMissingKey) {
				return fmt.Errorf("configure UPLOAD_ENCRYPTION_KEYS_FILE or UPLOAD_ENCRYPTION_KEYS: %w", err)
			}
			return fmt.Errorf("check uploads encryption: %w", err)
		}
		files = uploads.WrapEncrypted(uploads.NewLocal(uploadsDir), ring)
	}
	dbTarget := store.ResolveTarget(dataDir, getenv("DATABASE_URL"))
	usePostgres := store.IsPostgresDSN(dbTarget)
	if !usePostgres && command == "account-deletion" && args[0] == "init" {
		if _, err := os.Stat(dbTarget); errors.Is(err, os.ErrNotExist) {
			registry, err := loadLocalRegistry(dataDir)
			if err != nil || registry != nil {
				return err
			}
			return accountdeletion.NewRegistry().Save(filepath.Join(dataDir, accountdeletion.RegistryName))
		}
	}
	if !usePostgres && (split || command == "pilot-status" || command == "account-deletion" && args[0] != "init") {
		if _, err := os.Stat(dbTarget); err != nil {
			if split {
				return fmt.Errorf("run migrate before starting separate processes: %w", err)
			}
			return fmt.Errorf("open existing database: %w", err)
		}
	} else if err := os.MkdirAll(dataDir, 0700); err != nil {
		return err
	}

	db, err := store.Open(ctx, dbTarget)
	if err != nil {
		return err
	}
	defer db.Close()
	if command == "pilot-status" {
		return pilotStatus(ctx, db, os.Stdout, getenv)
	}
	if !split {
		if err = db.Migrate(ctx); err != nil {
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
		if err = db.EnableSummaryReaders(ctx); err != nil {
			return fmt.Errorf("open summary readers: %w", err)
		}
		if err = db.EnableAnalyticsReader(ctx); err != nil {
			return fmt.Errorf("open analytics reader: %w", err)
		}
	}
	config, err := authConfig(getenv)
	if err != nil {
		return err
	}
	dadgPay, err := httpapi.DADGPayFromEnv(getenv)
	if err != nil {
		return err
	}
	dadgPay.ConfigureStore(db)
	shopLinks := shopLinksConfig(getenv)
	features, err := moduleFeatures(getenv)
	if err != nil {
		return err
	}
	clubEnv := func(key string) string {
		if !features.Club {
			switch key {
			case "CLUB_CHANNEL_IDS", "ACCESS_CHAT_ID", "TRIBUTE_SUBSCRIBE_URL", "TRIBUTE_URL",
				"ACCESS_CACHE_TTL_SEC", "ACCESS_CHECK_TTL":
				return ""
			}
		}
		return getenv(key)
	}
	club, err := clubAccessConfig(clubEnv)
	if err != nil {
		return err
	}
	if len(club.chatIDs) > 0 && config.BotToken == "" {
		return errors.New("CLUB_CHANNEL_IDS requires TELEGRAM_BOT_TOKEN")
	}
	if command == "worker" && strings.TrimSpace(config.BotToken) == "" {
		return errors.New("worker requires TELEGRAM_BOT_TOKEN to deliver notifications")
	}
	interactive, err := pollingConfig(command, config.BotToken)
	if err != nil {
		return err
	}
	botPolling := mode.polling && interactive
	var jobs reminderSettings
	if mode.jobs {
		jobs, err = reminderConfig()
		if err != nil {
			return err
		}
	}
	var clubDirectory []store.ClubService
	if mode.http && features.Club {
		clubDirectory, err = parseClubServices(getenv("CLUB_SERVICES"))
		if err != nil {
			return err
		}
	}
	registry, err := loadLocalRegistry(dataDir)
	if err != nil {
		if split {
			return errors.New("cannot load deletion registry: check permissions and restore the current registry before startup")
		}
		return err
	}
	if split {
		if err := db.LoadAppliedDeletionRegistry(ctx, registry); err != nil {
			return fmt.Errorf("check migration and deletion registry before startup (stop services, run migrate, restore current registry if needed, then account-deletion retry): %w", err)
		}
	} else if err := db.RequireDeletionRegistry(ctx, registry); err != nil {
		return err
	}
	if err = db.ClaimBootstrapOwner(ctx, config.OwnerTelegramID); err != nil {
		return fmt.Errorf("claim legacy garage: %w", err)
	}
	if !split {
		deletion, err := db.ApplyAccountDeletions(ctx, registry, filepath.Join(dataDir, "uploads"))
		if err != nil {
			return fmt.Errorf("apply account deletions: %w", err)
		}
		if deletion.FilesPending > 0 {
			slog.Warn("account deletion files pending", "count", deletion.FilesPending)
		}
	}
	db.SetOwnerTelegramID(config.OwnerTelegramID)
	if config.LocalLoginKey != "" {
		db.SetWhitelistTelegramIDs([]int64{auth.LocalAccountID})
	} else {
		db.SetWhitelistTelegramIDs(club.whitelist)
	}
	for _, id := range club.whitelist {
		if _, err := db.EnsureUserWithDefaultCar(ctx, id, ""); err != nil {
			return fmt.Errorf("ensure whitelist user: %w", err)
		}
	}
	exitOnHang, err := strconv.ParseBool(env("WATCHDOG_EXIT_ON_HANG", "0"))
	if err != nil {
		return errors.New("WATCHDOG_EXIT_ON_HANG must be a boolean (1 or 0)")
	}
	ctx, stopServices := context.WithCancel(ctx)
	var workers sync.WaitGroup
	defer func() {
		stopServices()
		workers.Wait()
	}()
	metrics := ops.NewMetrics(nil)
	alerter := ops.NewAlerter(ops.AlertConfig{
		WebhookURL:     os.Getenv("OPS_ALERT_WEBHOOK_URL"),
		WebhookAuth:    os.Getenv("OPS_ALERT_WEBHOOK_AUTH"),
		TelegramToken:  os.Getenv("OPS_ALERT_TELEGRAM_BOT_TOKEN"),
		TelegramChatID: os.Getenv("OPS_ALERT_TELEGRAM_CHAT_ID"),
		ServiceName:    "checkin-app",
	})
	errorTracker := ops.NewErrorTracker(db, alerter, metrics, nil)
	if mode.http {
		workers.Go(func() { errorTracker.RunDelivery(ctx) })
	}
	watchdog := ops.NewWatchdog(ops.WatchdogConfig{
		CheckInterval: 30 * time.Second,
		ExitOnHang:    exitOnHang,
		Alerter:       alerter,
		OnError: func(worker, code string) {
			_, _ = errorTracker.Capture(ctx, ops.ErrorEvent{
				Source: "server_worker", Level: "fatal", Code: code, Route: "worker/" + worker,
			})
		},
		OnFatalHang: func(worker string, age time.Duration) {
			if exitOnHang {
				slog.Error("exiting process due to unrecoverable worker hang", "worker", worker, "ageSeconds", int64(age.Seconds()))
				os.Exit(2)
			}
		},
	})
	poller := ops.NewPollerMonitor(botPolling, 4*time.Minute, watchdog, metrics, errorTracker, nil)
	sharedHealth, err := strconv.ParseBool(env("CHECKIN_SPLIT_HEALTH", "0"))
	if err != nil {
		return errors.New("CHECKIN_SPLIT_HEALTH must be a boolean (1 or 0)")
	}
	var checkoutPoller pollingStatus = poller
	var remoteHealth httpapi.ProcessHealth
	if command == "api" && sharedHealth {
		remote := processhealth.New(db.OpsRepo)
		workers.Go(func() { remote.Run(ctx) })
		checkoutPoller = remote
		remoteHealth = remote
	}

	var receiptRecognizer *receipts.Scanner
	var intakeEngine *intake.Engine
	if mode.http || botPolling {
		documentLimit, err := strconv.Atoi(env("DOCUMENT_MAX_CONCURRENCY", "1"))
		if err != nil || documentLimit < 1 || documentLimit > 3 {
			return errors.New("DOCUMENT_MAX_CONCURRENCY must be between 1 and 3")
		}
		documenttool.ConfigureConcurrency(documentLimit)

		var ocr receipts.Recognizer
		var intakeOCR intake.TextRecognizer
		if tesseract, err := receipts.NewTesseract(ctx); err != nil {
			slog.Info("receipt OCR unavailable; QR recognition remains enabled", "reason", err)
		} else {
			ocr = tesseract
			intakeOCR = tesseract
		}
		receiptRecognizer = receipts.NewScanner(ocr)
		var transcriber intake.Transcriber
		var externalVoice *intake.OpenAI
		if sttURL := strings.TrimSpace(os.Getenv("LOCAL_STT_URL")); sttURL != "" {
			local, err := intake.NewLocalHTTPTranscriber(sttURL, nil)
			if err != nil {
				return fmt.Errorf("configure local stt: %w", err)
			}
			transcriber = local
		} else if modelPath := strings.TrimSpace(os.Getenv("WHISPER_MODEL_PATH")); modelPath != "" {
			local, err := intake.NewWhisperCLI(modelPath)
			if err != nil {
				return fmt.Errorf("configure whisper: %w", err)
			}
			transcriber = local
		} else if model := strings.TrimSpace(os.Getenv("OPENAI_TRANSCRIBE_MODEL")); model != "" {
			externalVoice, err = intake.NewOpenAI(intake.OpenAIConfig{
				BaseURL: os.Getenv("OPENAI_BASE_URL"), APIKey: os.Getenv("OPENAI_API_KEY"),
				TranscribeModel: model,
			})
			if err != nil {
				return err
			}
		}
		intakeEngine = intake.NewEngine(intakeOCR, transcriber, externalVoice)
	}

	var sender reminders.Sender
	var tgBot *bot.Bot
	var chatService *botchat.Service
	var inboundNotifier httpapi.InboundEmailNotifier
	var username string
	assistantAI := ai.NewFromEnv(os.Getenv, db, db)
	if config.BotToken != "" {
		botOptions := []bot.Option{
			bot.WithSkipGetMe(),
			bot.WithHTTPClient(60*time.Second, poller.WrapHTTPClient(&http.Client{Timeout: 75 * time.Second})),
			bot.WithErrorsHandler(func(pollErr error) {
				// WrapHTTPClient accounts for each poll, including transport and decoding errors.
				// SDK errors may contain a token or response body.
				if !strings.HasPrefix(pollErr.Error(), "error get updates,") {
					slog.Warn("Telegram SDK handler error")
				}
			}),
			bot.WithDefaultHandler(func(updateCtx context.Context, _ *bot.Bot, update *models.Update) {
				poller.RecordUpdate()
				defer func() {
					if recovered := recover(); recovered != nil {
						slog.Error("telegram update handler panic recovered")
						_, _ = errorTracker.Capture(updateCtx, ops.ErrorEvent{
							Source: "server_panic", Level: "fatal", Code: "telegram_handler_panic", Route: "telegram/update",
						})
					}
				}()
				if chatService != nil {
					chatService.HandleUpdate(updateCtx, update)
				}
			}),
		}
		if len(club.chatIDs) > 0 {
			botOptions = append(botOptions, bot.WithAllowedUpdates(bot.AllowedUpdates{
				models.AllowedUpdateMessage,
				models.AllowedUpdateCallbackQuery,
				models.AllowedUpdateChatMember,
			}))
		}
		tgBot, err = bot.New(config.BotToken, botOptions...)
		if err != nil {
			return fmt.Errorf("configure Telegram bot: %w", err)
		}
		if interactive && (mode.http || botPolling) {
			username = strings.TrimSpace(os.Getenv("TELEGRAM_BOT_USERNAME"))
			if username == "" {
				meCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
				identity, err := tgBot.GetMeLegacy(meCtx)
				cancel()
				if err != nil {
					slog.Warn("Telegram invitations unavailable; set TELEGRAM_BOT_USERNAME or restart when Telegram is reachable")
				} else {
					username = identity.Username
				}
			}
		}
		tgSender := reminders.NewTelegramSenderWithBot(tgBot)
		tgSender.SetPollingEnabled(interactive)
		sender = tgSender
		inboundNotifier = botchat.NewInboundEmailNotifier(botchat.NewTelegramMessenger(tgBot))
		if botPolling {
			chatService, err = botchat.NewWithFiles(
				db,
				filepath.Join(dataDir, "uploads"),
				os.Getenv("APP_PUBLIC_URL"),
				botchat.NewTelegramMessenger(tgBot),
				nil,
				receiptRecognizer,
				files,
				botchat.Config{AI: assistantAI, SupportBotURL: os.Getenv("SUPPORT_BOT_URL")},
			)
			if err != nil {
				return fmt.Errorf("configure Telegram chat handler: %w", err)
			}
			defer chatService.Close()
			chatService.SetPartsAppURL(shopLinks.PartsAppURL)
			chatService.SetIntake(intakeEngine)
		}
	}

	if config.BotToken != "" || (config.ClientID != "" && config.ClientSecret != "" && config.RedirectURL != "") {
		if config.OwnerTelegramID <= 0 {
			return errors.New("OWNER_TELEGRAM_ID is required for Telegram beta")
		}
		if _, err := db.EnsureUserWithDefaultCar(ctx, config.OwnerTelegramID, ""); err != nil {
			return fmt.Errorf("register beta administrator: %w", err)
		}
		db.SetInviteKey(config.BotToken)
		config.Invitations, err = store.NewInvitations(db, config.OwnerTelegramID, username)
		if err != nil {
			return err
		}
		if chatService != nil {
			chatService.SetInvitations(config.Invitations)
		}
		channels := make(map[int64]access.MemberChecker, len(club.chatIDs))
		for _, id := range club.chatIDs {
			channels[id] = access.TelegramChecker{Bot: tgBot, ChatID: id}
		}
		config.Access = access.NewGate(db, access.Config{
			Channels: channels, OwnerTelegramID: config.OwnerTelegramID,
			TributeURL: club.tributeURL, TTL: club.ttl,
			CheckoutReady: monitorCheckout(ctx, tgBot, club, checkoutPoller, &workers),
		})
		if chatService != nil {
			chatService.SetAccess(config.Access)
		}
	} else if config.DevBypass && config.OwnerTelegramID > 0 {
		if devBot := strings.TrimSpace(os.Getenv("TELEGRAM_BOT_USERNAME")); devBot != "" {
			config.Invitations, err = store.NewInvitations(db, config.OwnerTelegramID, devBot)
			if err != nil {
				return err
			}
		}
	}
	if username != "" {
		config.BotUsername = strings.TrimPrefix(strings.TrimSpace(username), "@")
	}
	var authService *auth.Service
	if mode.http {
		authService = auth.New(db, config)
		defer authService.Close()
	}
	reminderService, err := reminders.New(db, sender, os.Getenv("APP_PUBLIC_URL"), nil)
	if err != nil {
		return err
	}
	if mode.http && !mode.jobs {
		jobs.hours, err = reminderSendHours()
		if err != nil {
			return err
		}
	}
	if mode.http {
		reminderService.SetSendHours(jobs.hours)
	}
	reminderService.SetAI(assistantAI)
	reminderService.SetAccess(config.Access)
	pilotRuntime, err := startPilot(ctx, db, config.BotToken, sender, mode, getenv)
	if err != nil {
		return err
	}
	defer pilotRuntime.close()
	if len(pilotRuntime.partners) > 0 {
		reminderService.SetPilotAvailability(func(ctx context.Context) bool {
			partners, err := db.AvailablePartners(ctx, pilotRuntime.partners)
			if err != nil {
				slog.Warn("cannot check partner availability")
				return false
			}
			for _, p := range partners {
				if p.Kind == "service" {
					return true
				}
			}
			return false
		})
	}
	webhookCipher, err := webhooks.ParseKey(getenv("WEBHOOK_SECRET_KEY"))
	if err != nil {
		return err
	}
	runReminders := jobs.interval > 0 && reminderService.Available()
	runWebhooks := mode.jobs && webhookCipher != nil
	if command == "worker" && !runReminders && len(pilotRuntime.partners) == 0 && !runWebhooks {
		return errors.New("worker has no jobs: configure a positive REMINDER_CHECK_INTERVAL, enable partner notifications or configure WEBHOOK_SECRET_KEY")
	}
	if runReminders {
		workers.Go(func() {
			reminderService.RunParkingTimers(ctx, 30*time.Second)
		})
		weatherClient := weather.NewClient(os.Getenv("OPEN_METEO_API_KEY"))
		if weatherClient.Enabled() {
			forecasts := weather.NewCache(weatherClient)
			reminderService.SetWeatherForecast(forecasts)
			workers.Go(func() {
				forecasts.Run(ctx, db.ActiveWeatherCities, db.WakeWeatherReminders)
			})
		}
		heartbeatClient := &http.Client{Timeout: 5 * time.Second}
		watchdog.Register("reminder_loop", true, 15*time.Minute, 25*time.Minute)
		reminderService.SetRunHooks(reminders.RunHooks{
			OnBeat: func() {
				watchdog.Beat("reminder_loop")
			},
			OnHealthyPing: func(pingCtx context.Context) {
				if jobs.heartbeatURL == "" {
					return
				}
				if err := ops.PingHeartbeat(pingCtx, heartbeatClient, jobs.heartbeatURL); err != nil {
					slog.Warn("reminder dead man's switch ping failed", "error", err)
				}
			},
			OnCheckError: func(checkErr error) {
				metrics.RecordReminderError()
				watchdog.RecordError("reminder_loop", checkErr)
				_, _ = errorTracker.Capture(ctx, ops.ErrorEvent{
					Source: "server_worker", Code: ops.ErrorCode(checkErr, "reminder_check"), Route: "worker/reminder_loop",
				})
			},
		})
		workers.Go(func() {
			superviseWorker(ctx, watchdog, errorTracker, "reminder_loop", func(iterCtx context.Context) {
				reminderService.Run(iterCtx, jobs.interval, jobs.hours)
			})
		})
	} else {
		watchdog.Register("reminder_loop", false, 0, 0)
	}
	if botPolling {
		watchdog.Register("telegram_poller", true, 4*time.Minute, 8*time.Minute)
		workers.Go(func() {
			superviseWorker(ctx, watchdog, errorTracker, "telegram_poller", func(iterCtx context.Context) {
				poller.SetRunning(true)
				defer poller.SetRunning(false)
				slog.Info("telegram bot polling started")
				tgBot.Start(iterCtx)
			})
		})
	} else {
		watchdog.Register("telegram_poller", false, 0, 0)
	}

	if runWebhooks {
		webhookWorker := webhooks.NewWorker(db, webhookCipher, nil)
		workers.Go(func() { webhookWorker.Run(ctx, 15*time.Second) })
	}
	if botPolling || runReminders || runWebhooks {
		workers.Go(func() { watchdog.Run(ctx) })
	}
	slog.Info("process started", "mode", command, "telegramPolling", botPolling, "reminderLoop", runReminders, "webhookLoop", runWebhooks)
	if !mode.http {
		if sharedHealth {
			workers.Go(func() {
				processhealth.Publish(ctx, db.OpsRepo, command, env("CHECKIN_BUILD_VERSION", "dev"), func() processhealth.Snapshot {
					return processhealth.Snapshot{
						Poller: poller.Snapshot(), Reminders: reminderService.RuntimeHealth(), Workers: watchdog.Snapshot(),
					}
				})
			})
		}
		<-ctx.Done()
		return nil
	}
	var fuelCheckoutAdapter pilot.FuelCheckoutAdapter
	if features.FuelCheckout {
		fuelCheckoutAdapter = pilot.NewSandboxFuelCheckout()
	}
	server := &http.Server{
		Addr: env("ADDR", ":8080"),
		Handler: httpapi.New(db, authService, httpapi.Config{
			DADGPay:             dadgPay,
			Features:            &features,
			AI:                  assistantAI,
			SupportBotURL:       os.Getenv("SUPPORT_BOT_URL"),
			CommunityURL:        os.Getenv("COMMUNITY_TELEGRAM_URL"),
			MCPSitesRedirectURL: os.Getenv("MCP_SITES_REDIRECT_URL"),
			ClubDirectory:       clubDirectory,
			Partners:            pilotRuntime.partners, FuelCheckout: fuelCheckoutAdapter, WashDay: pilotRuntime.forecast.WashDay,
			DataDir: dataDir, Files: files, WebDistDir: os.Getenv("WEB_DIST_DIR"), Reminders: reminderService,
			BMWCoversDir:      env("BMW_COVERS_DIR", filepath.Join(dataDir, "bmw-covers")),
			AssetsBaseURL:     os.Getenv("ASSETS_BASE_URL"),
			PublicURL:         os.Getenv("APP_PUBLIC_URL"),
			ShopLinks:         shopLinks,
			ReceiptRecognizer: receiptRecognizer, Intake: intakeEngine, Invitations: config.Invitations,
			Metrics: metrics, Watchdog: watchdog, ErrorTracker: errorTracker, Poller: poller, ProcessHealth: remoteHealth,
			OpsToken:             os.Getenv("OPS_HEALTH_TOKEN"),
			InboundEmailDomain:   os.Getenv("INBOUND_EMAIL_DOMAIN"),
			InboundEmailSecret:   os.Getenv("INBOUND_EMAIL_WEBHOOK_SECRET"),
			InboundEmailNotifier: inboundNotifier,
			WebhookSecretKey:     os.Getenv("WEBHOOK_SECRET_KEY"),
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       45 * time.Second,
		WriteTimeout:      45 * time.Second,
		IdleTimeout:       time.Minute,
	}
	return serve(ctx, server)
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

func syncBotProfile(ctx context.Context, skipPhoto bool) error {
	token := strings.TrimSpace(os.Getenv("TELEGRAM_BOT_TOKEN"))
	if token == "" {
		return errors.New("TELEGRAM_BOT_TOKEN is required for sync-bot")
	}
	profile, err := botchat.DefaultBotProfile(os.Getenv("APP_PUBLIC_URL"))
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
