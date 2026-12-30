package main

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/botchat"
	"checkin/server/internal/documenttool"
	"checkin/server/internal/emailnotify"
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

var errFatalHang = errors.New("fatal worker hang")

const fatalHangShutdownTimeout = 15 * time.Second

type startupCommand struct {
	name          string
	args          []string
	mode          processMode
	service       bool
	syncSkipPhoto bool
}

func parseCommand(args []string) (startupCommand, error) {
	command := "serve"
	if len(args) > 0 {
		command, args = args[0], args[1:]
	}
	mode, service := processModes[command]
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
		return startupCommand{}, errors.New("usage: server [serve | api | worker | bot | migrate | migrate-db --from <src> --to <dst> [--force] [--verify-only] | pilot-status | sync-bot [--skip-photo] | backup <out-path> | restore [--new-instance | --force] [--legacy-plaintext] [--deletion-registry path] [--legacy-owner id] <archive-path|-> | account-deletion <init|confirm|retry>]")
	}
	return startupCommand{command, args, mode, service, syncSkipPhoto}, nil
}

func configureMedia(dataDir string, service bool, getenv func(string) string) (uploads.Store, error) {
	var files uploads.Store
	if service {
		ring, err := uploads.LoadKeyRing(getenv("UPLOAD_ENCRYPTION_KEYS"), getenv("UPLOAD_ENCRYPTION_KEYS_FILE"))
		if err != nil {
			return nil, err
		}
		uploadsDir := filepath.Join(dataDir, "uploads")
		if err := uploads.CheckEncryptionConfig(uploadsDir, ring); err != nil {
			if errors.Is(err, uploads.ErrMissingKey) {
				return nil, fmt.Errorf("configure UPLOAD_ENCRYPTION_KEYS_FILE or UPLOAD_ENCRYPTION_KEYS: %w", err)
			}
			return nil, fmt.Errorf("check uploads encryption: %w", err)
		}
		files = uploads.WrapEncrypted(uploads.NewLocal(uploadsDir), ring)
	}
	return files, nil
}

// A nil store with no error means account-deletion init completed without opening a database.
func openRuntimeStore(ctx context.Context, startup startupCommand, dataDir string, split bool, getenv func(string) string) (*store.Store, error) {
	command, args := startup.name, startup.args
	dbTarget := store.ResolveTarget(dataDir, getenv("DATABASE_URL"))
	usePostgres := store.IsPostgresDSN(dbTarget)
	if !usePostgres && command == "account-deletion" && args[0] == "init" {
		if _, err := os.Stat(dbTarget); errors.Is(err, os.ErrNotExist) {
			registry, err := loadLocalRegistry(dataDir)
			if err != nil || registry != nil {
				return nil, err
			}
			return nil, accountdeletion.NewRegistry().Save(filepath.Join(dataDir, accountdeletion.RegistryName))
		}
	}
	if !usePostgres && (split || command == "pilot-status" || command == "account-deletion" && args[0] != "init") {
		if _, err := os.Stat(dbTarget); err != nil {
			if split {
				return nil, fmt.Errorf("run migrate before starting separate processes: %w", err)
			}
			return nil, fmt.Errorf("open existing database: %w", err)
		}
	} else if err := os.MkdirAll(dataDir, 0700); err != nil {
		return nil, err
	}

	return store.Open(ctx, dbTarget)
}

func runServices(ctx context.Context, db *store.Store, files uploads.Store, dataDir, command string, mode processMode, settings runtimeSettings, getenv func(string) string) error {
	exitOnHang, err := strconv.ParseBool(cmp.Or(getenv("WATCHDOG_EXIT_ON_HANG"), "0"))
	if err != nil {
		return errors.New("WATCHDOG_EXIT_ON_HANG must be a boolean (1 or 0)")
	}
	ctx, stopServices := context.WithCancel(ctx)
	var workers sync.WaitGroup
	var stopFatalTimer func()
	defer func() {
		stopServices()
		workers.Wait()
		if stopFatalTimer != nil {
			stopFatalTimer()
		}
	}()
	obs, err := configureObservability(ctx, db, command, mode, settings.botPolling, exitOnHang, stopServices, &workers, getenv)
	if err != nil {
		return err
	}
	stopFatalTimer = obs.stopFatalTimer
	receiptRecognizer, intakeEngine, err := configureIntake(ctx, mode.http || settings.botPolling, getenv)
	if err != nil {
		return err
	}
	assistantAI := ai.NewFromEnv(getenv, db, db)
	telegram, err := configureTelegram(ctx, db, dataDir, files, mode, settings, obs, receiptRecognizer, assistantAI, getenv)
	if err != nil {
		return err
	}
	if telegram.chat != nil {
		defer telegram.chat.Close()
		telegram.chat.SetPartsAppURL(settings.shopLinks.PartsAppURL)
		telegram.chat.SetIntake(intakeEngine)
	}

	if err := configureAccessAndInvitations(ctx, db, &settings.auth, settings.club, telegram, obs.checkoutPoller, obs.watchdog, obs.errorTracker, &workers, getenv); err != nil {
		return err
	}
	var authService *auth.Service
	if mode.http {
		authService = auth.New(db, settings.auth)
		defer authService.Close()
	}
	reminderService, err := configureReminders(ctx, db, telegram.sender, mode, &settings.jobs, assistantAI, settings.auth.Access, getenv)
	if err != nil {
		return err
	}
	weatherClient := weather.NewClient(getenv("OPEN_METEO_API_KEY"))
	pilotRuntime, err := startPilot(ctx, db, settings.auth.BotToken, telegram.sender, mode, weatherClient, obs.watchdog, obs.errorTracker, getenv)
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
	startWorkers(ctx, db, command, mode, settings, obs, telegram.bot, reminderService, webhookCipher, &workers, weatherClient, getenv)
	if !mode.http {
		<-ctx.Done()
		if obs.fatalHang != nil && obs.fatalHang.Load() {
			return errFatalHang
		}
		return nil
	}
	err = serve(ctx, buildHTTPServer(db, authService, dataDir, files, settings, obs, telegram.notifier, receiptRecognizer, intakeEngine, assistantAI, reminderService, pilotRuntime, getenv), obs.fatalHang)
	if obs.fatalHang != nil && obs.fatalHang.Load() {
		return errFatalHang
	}
	return err
}

type runtimeSettings struct {
	auth          auth.Config
	dadgPay       *httpapi.DADGPay
	shopLinks     httpapi.ShopLinksConfig
	features      httpapi.ModuleFeatures
	club          clubSettings
	interactive   bool
	botPolling    bool
	jobs          reminderSettings
	clubDirectory []store.ClubService
}

func configureRuntime(db *store.Store, command string, mode processMode, getenv func(string) string) (runtimeSettings, error) {
	config, err := authConfig(getenv)
	if err != nil {
		return runtimeSettings{}, err
	}
	if _, err := readPilotConfig(config.BotToken, getenv); err != nil {
		return runtimeSettings{}, err
	}
	dadgPay, err := httpapi.DADGPayFromEnv(getenv)
	if err != nil {
		return runtimeSettings{}, err
	}
	dadgPay.ConfigureStore(db)
	shopLinks := shopLinksConfig(getenv)
	features, err := moduleFeatures(getenv)
	if err != nil {
		return runtimeSettings{}, err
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
		return runtimeSettings{}, err
	}
	if len(club.chatIDs) > 0 && config.BotToken == "" {
		return runtimeSettings{}, errors.New("CLUB_CHANNEL_IDS requires TELEGRAM_BOT_TOKEN")
	}
	interactive, err := pollingConfig(command, config.BotToken, getenv)
	if err != nil {
		return runtimeSettings{}, err
	}
	botPolling := mode.polling && interactive
	var jobs reminderSettings
	if mode.jobs {
		jobs, err = reminderConfig(getenv)
		if err != nil {
			return runtimeSettings{}, err
		}
	}
	var clubDirectory []store.ClubService
	if mode.http && features.Club {
		clubDirectory, err = parseClubServices(getenv("CLUB_SERVICES"))
		if err != nil {
			return runtimeSettings{}, err
		}
	}

	return runtimeSettings{
		auth: config, dadgPay: dadgPay, shopLinks: shopLinks, features: features, club: club,
		interactive: interactive, botPolling: botPolling, jobs: jobs, clubDirectory: clubDirectory,
	}, nil
}

func prepareRuntimeStore(ctx context.Context, db *store.Store, dataDir string, split bool, config auth.Config, club clubSettings) error {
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
	if err := db.ClaimBootstrapOwner(ctx, config.OwnerTelegramID); err != nil {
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
	return nil
}

type observability struct {
	metrics        *ops.Metrics
	errorTracker   *ops.ErrorTracker
	watchdog       *ops.Watchdog
	poller         *ops.PollerMonitor
	fatalHang      *atomic.Bool
	stopFatalTimer func()
	sharedHealth   bool
	checkoutPoller pollingStatus
	remoteHealth   httpapi.ProcessHealth
}

func configureObservability(ctx context.Context, db *store.Store, command string, mode processMode, botPolling, exitOnHang bool, stopServices context.CancelFunc, workers *sync.WaitGroup, getenv func(string) string) (observability, error) {
	metrics := ops.NewMetrics(nil)
	alerter := ops.NewAlerter(ops.AlertConfig{
		WebhookURL:     getenv("OPS_ALERT_WEBHOOK_URL"),
		WebhookAuth:    getenv("OPS_ALERT_WEBHOOK_AUTH"),
		TelegramToken:  getenv("OPS_ALERT_TELEGRAM_BOT_TOKEN"),
		TelegramChatID: getenv("OPS_ALERT_TELEGRAM_CHAT_ID"),
		ServiceName:    "checkin-app",
	})
	errorTracker := ops.NewErrorTracker(db, alerter, metrics, nil)
	var fatalHang atomic.Bool
	var fatalTimer atomic.Pointer[time.Timer]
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
			if !exitOnHang || !fatalHang.CompareAndSwap(false, true) {
				return
			}
			slog.Error("exiting process due to unrecoverable worker hang", "worker", worker, "ageSeconds", int64(age.Seconds()))
			stopServices()
			timer := time.AfterFunc(fatalHangShutdownTimeout, func() {
				slog.Error("graceful shutdown after fatal hang timed out")
				os.Exit(2)
			})
			fatalTimer.Store(timer)
		},
	})
	if mode.http {
		startSupervisedWorker(ctx, workers, watchdog, nil, workerSpec{
			Name: "error_delivery",
			Run:  errorTracker.RunDelivery,
		})
	}
	poller := ops.NewPollerMonitor(botPolling, 4*time.Minute, watchdog, metrics, errorTracker, nil)
	sharedHealth, err := strconv.ParseBool(cmp.Or(getenv("CHECKIN_SPLIT_HEALTH"), "0"))
	if err != nil {
		return observability{}, errors.New("CHECKIN_SPLIT_HEALTH must be a boolean (1 or 0)")
	}
	var checkoutPoller pollingStatus = poller
	var remoteHealth httpapi.ProcessHealth
	if command == "api" && sharedHealth {
		remote := processhealth.New(db.OpsRepo)
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "process_health",
			Run:  remote.Run,
		})
		checkoutPoller = remote
		remoteHealth = remote
	}

	return observability{
		metrics: metrics, errorTracker: errorTracker, watchdog: watchdog, poller: poller,
		fatalHang: &fatalHang, stopFatalTimer: func() {
			if timer := fatalTimer.Load(); timer != nil {
				timer.Stop()
			}
		},
		sharedHealth: sharedHealth, checkoutPoller: checkoutPoller, remoteHealth: remoteHealth,
	}, nil
}

func configureIntake(ctx context.Context, enabled bool, getenv func(string) string) (*receipts.Scanner, *intake.Engine, error) {
	if !enabled {
		return nil, nil, nil
	}
	documentLimit, err := strconv.Atoi(cmp.Or(getenv("DOCUMENT_MAX_CONCURRENCY"), "1"))
	if err != nil || documentLimit < 1 || documentLimit > 3 {
		return nil, nil, errors.New("DOCUMENT_MAX_CONCURRENCY must be between 1 and 3")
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
	receiptRecognizer := receipts.NewScanner(ocr)
	var transcriber intake.Transcriber
	var externalVoice intake.ExternalTranscriber
	if sttURL := strings.TrimSpace(getenv("LOCAL_STT_URL")); sttURL != "" {
		local, err := intake.NewLocalHTTPTranscriber(sttURL, nil)
		if err != nil {
			return nil, nil, fmt.Errorf("configure local stt: %w", err)
		}
		transcriber = local
	} else if modelPath := strings.TrimSpace(getenv("WHISPER_MODEL_PATH")); modelPath != "" {
		local, err := intake.NewWhisperCLI(modelPath)
		if err != nil {
			return nil, nil, fmt.Errorf("configure whisper: %w", err)
		}
		transcriber = local
	} else if model := strings.TrimSpace(getenv("OPENAI_TRANSCRIBE_MODEL")); model != "" {
		remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{
			BaseURL: getenv("OPENAI_BASE_URL"), APIKey: getenv("OPENAI_API_KEY"),
			TranscribeModel: model,
		})
		if err != nil {
			slog.Warn("external voice transcription disabled; use LOCAL_STT_URL for a loopback sidecar or a public HTTPS OPENAI_BASE_URL for external transcription", "reason", err)
		} else {
			externalVoice = remote
		}
	}
	intakeEngine := intake.NewEngine(intakeOCR, transcriber, externalVoice)
	return receiptRecognizer, intakeEngine, nil
}

type telegramRuntime struct {
	sender   reminders.Sender
	bot      *bot.Bot
	chat     *botchat.Service
	notifier httpapi.InboundEmailNotifier
	username string
}

func configureTelegram(ctx context.Context, db *store.Store, dataDir string, files uploads.Store, mode processMode, settings runtimeSettings, obs observability, receiptRecognizer *receipts.Scanner, assistantAI *ai.Service, getenv func(string) string) (telegramRuntime, error) {
	config, club := settings.auth, settings.club
	interactive, botPolling := settings.interactive, settings.botPolling
	poller, errorTracker := obs.poller, obs.errorTracker
	var sender reminders.Sender
	var tgBot *bot.Bot
	var chatService *botchat.Service
	var inboundNotifier httpapi.InboundEmailNotifier
	var username string
	var err error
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
			return telegramRuntime{}, fmt.Errorf("configure Telegram bot: %w", err)
		}
		if interactive && (mode.http || botPolling) {
			username = strings.TrimSpace(getenv("TELEGRAM_BOT_USERNAME"))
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
				getenv("APP_PUBLIC_URL"),
				botchat.NewTelegramMessenger(tgBot),
				nil,
				receiptRecognizer,
				files,
				botchat.Config{AI: assistantAI, SupportBotURL: getenv("SUPPORT_BOT_URL")},
			)
			if err != nil {
				return telegramRuntime{}, fmt.Errorf("configure Telegram chat handler: %w", err)
			}
		}
	}

	return telegramRuntime{sender: sender, bot: tgBot, chat: chatService, notifier: inboundNotifier, username: username}, nil
}

func configureAccessAndInvitations(ctx context.Context, db *store.Store, config *auth.Config, club clubSettings, telegram telegramRuntime, checkoutPoller pollingStatus, wd *ops.Watchdog, tracker *ops.ErrorTracker, workers *sync.WaitGroup, getenv func(string) string) error {
	tgBot, chatService, username := telegram.bot, telegram.chat, telegram.username
	var err error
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
			CheckoutReady: monitorCheckout(ctx, tgBot, club, checkoutPoller, wd, tracker, workers),
		})
		if chatService != nil {
			chatService.SetAccess(config.Access)
		}
	} else if config.DevBypass && config.OwnerTelegramID > 0 {
		if devBot := strings.TrimSpace(getenv("TELEGRAM_BOT_USERNAME")); devBot != "" {
			config.Invitations, err = store.NewInvitations(db, config.OwnerTelegramID, devBot)
			if err != nil {
				return err
			}
		}
	}
	if username != "" {
		config.BotUsername = strings.TrimPrefix(strings.TrimSpace(username), "@")
	}
	return nil
}

func configureReminders(ctx context.Context, db *store.Store, sender reminders.Sender, mode processMode, jobs *reminderSettings, assistantAI *ai.Service, gate *access.Gate, getenv func(string) string) (*reminders.Service, error) {
	reminderService, err := reminders.New(db, sender, getenv("APP_PUBLIC_URL"), nil)
	if err != nil {
		return nil, err
	}
	if mode.http && !mode.jobs {
		jobs.hours, err = reminderSendHours(getenv)
		if err != nil {
			return nil, err
		}
	}
	if mode.http {
		reminderService.SetSendHours(jobs.hours)
	}
	reminderService.SetAI(assistantAI)
	reminderService.SetAccess(gate)
	if mode.http || mode.jobs {
		secret, err := reminders.ChannelSecret(getenv)
		if err != nil {
			return nil, err
		}
		var emailSender emailnotify.Sender
		if host := strings.TrimSpace(getenv("SMTP_HOST")); host != "" {
			smtp, err := emailnotify.New(emailnotify.Config{
				Host: host, Port: getenv("SMTP_PORT"), User: getenv("SMTP_USER"),
				Pass: getenv("SMTP_PASS"), From: getenv("SMTP_FROM"), TLSMode: getenv("SMTP_TLS_MODE"),
			})
			if err != nil {
				return nil, err
			}
			emailSender = smtp
		}
		subject := strings.TrimSpace(getenv("WEB_PUSH_VAPID_SUBJECT"))
		if publicURL := strings.TrimSpace(getenv("APP_PUBLIC_URL")); subject == "" && strings.HasPrefix(publicURL, "https://") {
			subject = publicURL
		}
		channels, err := reminders.NewChannels(ctx, db.GarageRepo, reminders.ChannelOptions{
			PublicKey:  strings.TrimSpace(getenv("WEB_PUSH_VAPID_PUBLIC_KEY")),
			PrivateKey: strings.TrimSpace(getenv("WEB_PUSH_VAPID_PRIVATE_KEY")),
			Subject:    subject, Secret: secret, Email: emailSender,
		})
		if err != nil {
			return nil, err
		}
		reminderService.SetChannels(channels)
	}
	return reminderService, nil
}

func startWorkers(ctx context.Context, db *store.Store, command string, mode processMode, settings runtimeSettings, obs observability, tgBot *bot.Bot, reminderService *reminders.Service, webhookCipher *webhooks.Cipher, workers *sync.WaitGroup, weatherClient *weather.Client, getenv func(string) string) {
	jobs, botPolling := settings.jobs, settings.botPolling
	watchdog, errorTracker, metrics, poller := obs.watchdog, obs.errorTracker, obs.metrics, obs.poller
	runReminders := jobs.interval > 0 && reminderService.Available()
	runWebhooks := mode.jobs && webhookCipher != nil
	if mode.jobs {
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "analytics_retention",
			Run: func(runCtx context.Context) {
				runAnalyticsRetention(runCtx, db.OpsRepo)
			},
		})
	}
	if runReminders {
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "parking_timers",
			Run: func(runCtx context.Context) {
				reminderService.RunParkingTimers(runCtx, 30*time.Second)
			},
		})
		if weatherClient != nil && weatherClient.Enabled() {
			forecasts := weather.NewCache(weatherClient)
			reminderService.SetWeatherForecast(forecasts)
			startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
				Name: "weather_cache",
				Run: func(runCtx context.Context) {
					forecasts.Run(runCtx, db.ActiveWeatherCities, db.WakeWeatherReminders)
				},
			})
		}
		heartbeatClient := &http.Client{Timeout: 5 * time.Second}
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
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "reminder_loop", Critical: true, WarnAfter: 15 * time.Minute, FatalAfter: 25 * time.Minute,
			Run: func(iterCtx context.Context) {
				reminderService.Run(iterCtx, jobs.interval, jobs.hours)
			},
		})
	} else {
		watchdog.Register("reminder_loop", false, 0, 0)
	}
	if botPolling {
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "telegram_poller", Critical: true, WarnAfter: 4 * time.Minute, FatalAfter: 8 * time.Minute,
			Run: func(iterCtx context.Context) {
				poller.SetRunning(true)
				defer poller.SetRunning(false)
				slog.Info("telegram bot polling started")
				tgBot.Start(iterCtx)
			},
		})
	} else {
		watchdog.Register("telegram_poller", false, 0, 0)
	}

	if runWebhooks {
		webhookWorker := webhooks.NewWorker(db, webhookCipher, nil)
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "webhook_loop",
			Run: func(runCtx context.Context) {
				webhookWorker.Run(runCtx, 15*time.Second)
			},
		})
	}
	if botPolling || runReminders || runWebhooks {
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "watchdog",
			Run:  watchdog.Run,
		})
	}
	slog.Info("process started", "mode", command, "telegramPolling", botPolling, "reminderLoop", runReminders, "webhookLoop", runWebhooks)
	if !mode.http && obs.sharedHealth {
		startSupervisedWorker(ctx, workers, watchdog, errorTracker, workerSpec{
			Name: "process_health_publish",
			Run: func(runCtx context.Context) {
				processhealth.Publish(runCtx, db.OpsRepo, command, cmp.Or(getenv("CHECKIN_BUILD_VERSION"), "dev"), func() processhealth.Snapshot {
					return processhealth.Snapshot{
						Poller: poller.Snapshot(), Reminders: reminderService.RuntimeHealth(), Workers: watchdog.Snapshot(),
					}
				})
			},
		})
	}
}

func buildHTTPServer(
	db *store.Store, authService *auth.Service, dataDir string, files uploads.Store,
	settings runtimeSettings, obs observability, inboundNotifier httpapi.InboundEmailNotifier,
	receiptRecognizer *receipts.Scanner, intakeEngine *intake.Engine, assistantAI *ai.Service,
	reminderService *reminders.Service, pilotRuntime *pilotRuntime, getenv func(string) string,
) *http.Server {
	var fuelCheckoutAdapter pilot.FuelCheckoutAdapter
	if settings.features.FuelCheckout {
		fuelCheckoutAdapter = pilot.NewSandboxFuelCheckout()
	}
	return &http.Server{
		Addr: cmp.Or(getenv("ADDR"), ":8080"),
		Handler: httpapi.New(db, authService, httpapi.Config{
			DADGPay:             settings.dadgPay,
			Features:            &settings.features,
			AI:                  assistantAI,
			SupportBotURL:       getenv("SUPPORT_BOT_URL"),
			CommunityURL:        getenv("COMMUNITY_TELEGRAM_URL"),
			MCPSitesRedirectURL: getenv("MCP_SITES_REDIRECT_URL"),
			ClubDirectory:       settings.clubDirectory,
			Partners:            pilotRuntime.partners, FuelCheckout: fuelCheckoutAdapter, WashDay: pilotRuntime.forecast.WashDay,
			DataDir: dataDir, Files: files, WebDistDir: getenv("WEB_DIST_DIR"), Reminders: reminderService,
			BMWCoversDir:      cmp.Or(getenv("BMW_COVERS_DIR"), filepath.Join(dataDir, "bmw-covers")),
			AssetsBaseURL:     getenv("ASSETS_BASE_URL"),
			PublicURL:         getenv("APP_PUBLIC_URL"),
			ShopLinks:         settings.shopLinks,
			ReceiptRecognizer: receiptRecognizer, Intake: intakeEngine, Invitations: settings.auth.Invitations,
			Metrics: obs.metrics, Watchdog: obs.watchdog, ErrorTracker: obs.errorTracker, Poller: obs.poller, ProcessHealth: obs.remoteHealth,
			OpsToken:                getenv("OPS_HEALTH_TOKEN"),
			InboundEmailDomain:      getenv("INBOUND_EMAIL_DOMAIN"),
			InboundEmailSecret:      getenv("INBOUND_EMAIL_WEBHOOK_SECRET"),
			InboundEmailNotifier:    inboundNotifier,
			TelemetryCredentialsKey: getenv("TELEMETRY_CREDENTIALS_KEY"),
			WebhookSecretKey:        getenv("WEBHOOK_SECRET_KEY"),
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       45 * time.Second,
		WriteTimeout:      45 * time.Second,
		IdleTimeout:       time.Minute,
	}
}
