package botchat

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/url"
	"path/filepath"
	"strings"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ai"
	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
	"checkin/server/internal/uploads"
	"github.com/go-telegram/bot/models"
)

type InlineButton struct {
	Text         string
	Style        string
	CallbackData string
	URL          string
	WebAppURL    string
	CopyText     string
}

type OutgoingMessage struct {
	DisablePreview bool
	Text           string
	HTML           bool
	Buttons        [][]InlineButton
	ReplyTo        int
}

type Messenger interface {
	Send(ctx context.Context, chatID int64, msg OutgoingMessage) (int, error)
	Edit(ctx context.Context, chatID int64, messageID int, msg OutgoingMessage) error
	ConfigureChat(ctx context.Context, chatID int64, publicURL string, commands []models.BotCommand) error
	AnswerCallback(ctx context.Context, callbackID, text string) error
	DownloadFile(ctx context.Context, fileID string, maxBytes int64) ([]byte, string, error)
	SendDocument(ctx context.Context, chatID int64, name string, data io.Reader, caption OutgoingMessage) error
}

type qrScanner interface {
	ScanQR(context.Context, []byte) (receipts.Draft, error)
}

type Config struct {
	AI            *ai.Service
	SupportBotURL string
}

type Service struct {
	ai             *ai.Service
	supportURL     string
	estimateAudits estimateAuditCache
	ocrAI          ocrAICache
	store          botchatStore
	forCar         func(domain.CarScope) botchatCar
	uploadDir      string
	files          uploads.Store
	publicURL      *url.URL
	partsAppURL    string
	messenger      Messenger
	clock          func() time.Time
	receipts       receipts.Recognizer
	intakeEngine   *intake.Engine
	invites        *store.Invitations
	access         *access.Gate
	locks          chatLocks
	albums         albumCollector
	albumWindow    time.Duration
}

func New(db *store.Store, uploadDir string, publicURL string, messenger Messenger, clock func() time.Time, recognizer receipts.Recognizer, config ...Config) (*Service, error) {
	return NewWithFiles(db, uploadDir, publicURL, messenger, clock, recognizer, nil, config...)
}

func NewWithFiles(db *store.Store, uploadDir string, publicURL string, messenger Messenger, clock func() time.Time, recognizer receipts.Recognizer, files uploads.Store, config ...Config) (*Service, error) {
	if files == nil {
		files = uploads.NewLocal(uploadDir)
	}
	var base *url.URL
	if publicURL != "" {
		var err error
		base, err = url.Parse(publicURL)
		if err != nil || (base.Scheme != "https" && base.Scheme != "http") || base.Hostname() == "" || base.User != nil {
			return nil, errors.New("APP_PUBLIC_URL must be an absolute HTTP or HTTPS URL")
		}
	}
	if clock == nil {
		clock = time.Now
	}
	var settings Config
	if len(config) > 0 {
		settings = config[0]
	}
	supportURL := ""
	if u, err := url.Parse(strings.TrimSpace(settings.SupportBotURL)); err == nil &&
		u.Scheme == "https" && u.Host == "t.me" && u.User == nil && u.Fragment == "" && strings.Trim(u.Path, "/") != "" {
		q := u.Query()
		q.Set("start", "bot")
		u.RawQuery = q.Encode()
		supportURL = u.String()
	}
	return &Service{
		ai:         settings.AI,
		supportURL: supportURL,
		store:      db,
		forCar: func(scope domain.CarScope) botchatCar {
			return db.ForCar(scope)
		},
		uploadDir: uploadDir,
		files:     files,
		publicURL: base,
		messenger: messenger,
		clock:     clock,
		receipts:  recognizer,
	}, nil
}

func (s *Service) SetInvitations(invites *store.Invitations) {
	s.invites = invites
}

func (s *Service) SetAccess(gate *access.Gate) {
	s.access = gate
}

func (s *Service) refreshAccess() caraccess.Refresh {
	if s.access == nil {
		return nil
	}
	return s.access.EnsureFresh
}

func (s *Service) authorizeCar(ctx context.Context, actorID domain.UserID, carID domain.CarID, perm store.CarPerm) (domain.CarScope, error) {
	return caraccess.Authorize(ctx, s.store, s.refreshAccess(), actorID, carID, perm)
}

func (s *Service) SetIntake(engine *intake.Engine) {
	s.intakeEngine = engine
}

func (s *Service) SetPartsAppURL(link string) {
	s.partsAppURL = link
}

func (s *chatSession) handleMessage(ctx context.Context, msg *models.Message) {
	chatID := msg.Chat.ID
	if msg.ID > 0 {
		processed, err := s.store.TelegramMessageProcessed(ctx, chatID, msg.ID)
		if err != nil {
			slog.Error("check telegram message", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось проверить сообщение. Попробуйте ещё раз."})
			return
		}
		if processed {
			return
		}
	}

	text := strings.TrimSpace(msg.Text)
	command, args := splitCommand(text)
	if command == "/ask" {
		s.askAssistant(ctx, msg.ID, args)
		return
	}
	if command == "/parts" {
		if args == "" {
			s.sendPartsApp(ctx, chatID)
		} else {
			s.importPartsCart(ctx, args, msg.ID)
		}
		return
	}
	if command == "/"+commandStart {
		if scoped, ok := strings.CutPrefix(args, "car_"); ok {
			if rawID, ok := strings.CutSuffix(scoped, "_receipt"); ok {
				s.startCarReceipt(ctx, rawID)
				return
			}
		}
	}

	phrase := chatPhrase(text)
	if text != "" && s.handleNotificationMessage(ctx, command, phrase) {
		return
	}

	text, parkingExpense := parkingExpenseText(text)
	if !parkingExpense && (len(msg.Photo) == 0 || s.readOnly) && s.handleParkingMessage(ctx, msg, text) {
		return
	}

	// A draft opened before expiry must not consume a read request or
	// process files, bank notifications, or reminders in read-only mode.
	if !s.readOnly && s.handleDraftOrMedia(ctx, msg) {
		return
	}

	if text == "" && !s.readOnly {
		if s.requireCar(ctx, msg.ID) {
			s.sendExamples(ctx, "Пришлите текст, фото чека или заказ-наряд в PDF.")
		}
		return
	}

	switch {
	case command == "/"+commandStart:
		if s.requireCar(ctx, msg.ID) {
			s.handleStart(ctx, args)
		}
		return
	case phrase == "привет" || phrase == "здравствуйте" || phrase == "гараж":
		if s.requireCar(ctx, msg.ID) {
			s.showQuery(ctx, overview, 0)
		}
		return
	case command == "/"+commandHelp || phrase == "помощь" || phrase == "что умеешь" || phrase == "что ты умеешь":
		s.sendHelp(ctx, chatID)
		return
	case command == "/"+commandCars || phrase == "машины" || phrase == "выбрать машину":
		s.sendCarPicker(ctx)
		return
	case command == "/"+commandInvite && (!s.readOnly || s.user.Access.AllowsWrite()):
		// Friend invitations belong to the sender, independent of the selected car.
		s.sendInvite(ctx, msg.ID)
		return
	}

	if !s.requireCar(ctx, msg.ID) {
		return
	}
	switch {
	case command == "/warranty" || command == "гарантия" || command == "гарантии":
		s.showWarranties(ctx, args, "")
		return
	case command == "/"+commandSTO || phrase == "сто":
		s.sendSymptomSummary(ctx)
		return
	case command == "/"+commandPriemka || phrase == "на приёмку" || phrase == "на приемку" || phrase == "приёмка в сто" || phrase == "приемка в сто":
		s.sendStoVisitLink(ctx)
		return
	case command == "/"+commandCar || phrase == "паспорт" || phrase == "паспорт машины":
		s.sendCarPassport(ctx, chatID)
		return
	case s.readOnly:
		if query := parseGarageQuery(strings.TrimPrefix(phrase, "а ")); query != "" {
			s.showQuery(ctx, query, 0)
		} else {
			s.reply(ctx, chatID, OutgoingMessage{Text: s.readOnlyNotice()}.withSupport(s.supportURL))
		}
		return
	case isSymptomCommand(command):
		s.recordSymptom(ctx, msg, args)
		return
	case command == "/"+commandCancel:
		s.cancelPending(ctx, chatID, msg.ID, 0)
		return
	case phrase == "отмена" || phrase == "отмени" || phrase == "отменить":
		if s.state.Mode != domain.ChatModeIdle {
			s.cancelPending(ctx, chatID, msg.ID, 0)
		} else {
			s.undoLast(ctx, chatID)
		}
		return
	case s.state.Mode == domain.ChatModeSymptom:
		toll, isToll := parseFreeFlowToll(text)
		switch query := parseGarageQuery(phrase); {
		case query != "":
			s.showQuery(ctx, query, 0)
		case reminderPrefix.MatchString(text):
			s.createReminder(ctx, text, msg.ID)
		case isToll:
			s.createTollReminder(ctx, toll, msg.ID)
		case strings.HasPrefix(command, "/"), phrase == "добавить расход", phrase == "новый расход", phrase == "шаблоны", phrase == "пресеты":
			s.promptSymptom(ctx)
		case command == "пробег":
			s.handleOdometer(ctx, chatID, args, msg.ID)
		default:
			s.recordSymptom(ctx, msg, text)
		}
		return
	case s.answerRequest(ctx, text, msg.ID):
		return
	case command == "/"+commandTemplates || phrase == "/t" || phrase == "шаблоны" || phrase == "пресеты":
		s.sendTemplatePicker(ctx, chatID)
		return
	case command == "/"+commandUndo:
		s.undoLast(ctx, chatID)
		return
	case command == "пробег":
		s.handleOdometer(ctx, chatID, args, msg.ID)
		return
	case phrase == "добавить расход" || phrase == "новый расход":
		s.beginExpense(ctx, msg.ID)
		return
	case command == "/"+commandAdd:
		if args == "" {
			s.beginExpense(ctx, msg.ID)
			return
		}
		text = args
	case strings.HasPrefix(command, "/"):
		s.sendExamples(ctx, "Не знаю такую команду.")
		return
	}

	if len(s.allCars) > 1 {
		if car, rest, matched := matchCarPrefix(s.allCars, text); matched {
			s.handleAddressedEntry(ctx, car, rest, msg.ID)
			return
		}
	}
	s.handleEntryText(ctx, text, msg.ID)
}

func (s *chatSession) replyMediaQuota(ctx context.Context, err error) bool {
	if !errors.Is(err, store.ErrMediaQuotaExceeded) {
		return false
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Достигнут лимит хранилища для этого автомобиля. Удалите лишние файлы в гараже и попробуйте снова."})
	return true
}

const fuelOnlyText = "Вам доступны только заправки на этой машине. Остальное может записать владелец."

func (s *chatSession) replyFuelOnly(ctx context.Context, err error) bool {
	if s.active.AccessRole != domain.RoleFuelOnly || !errors.Is(err, store.ErrCarForbidden) {
		return false
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: fuelOnlyText})
	return true
}

func (s *chatSession) removeFile(relPath string) {
	path := filepath.FromSlash(relPath)
	if !filepath.IsLocal(path) {
		return
	}
	clean := filepath.Clean(path)
	if clean != path || (!strings.HasPrefix(clean, s.uploadNamespace()+string(filepath.Separator)) &&
		!strings.HasPrefix(clean, "attachments"+string(filepath.Separator))) {
		return
	}
	if err := s.files.Delete(relPath); err != nil {
		slog.Error("remove telegram upload file", "error", err)
	}
}

func truncateRunes(s string, max int) string {
	r := []rune(s)
	if len(r) <= max {
		return s
	}
	return string(r[:max-1]) + "…"
}

func derefStr(p *string, fallback string) string {
	if p == nil || *p == "" {
		return fallback
	}
	return *p
}

func derefInt64(p *int64, fallback int64) int64 {
	if p == nil || *p <= 0 {
		return fallback
	}
	return *p
}
