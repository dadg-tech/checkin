package botchat

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/ai"
	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/app/expenses"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/photopreview"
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

func (s *chatSession) startCarReceipt(ctx context.Context, rawID string) {
	id, err := strconv.ParseInt(rawID, 10, 64)
	car := s.activeCar(domain.CarID(id))
	if err != nil || rawID != strconv.FormatInt(id, 10) || car.ID == 0 {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Машина по этой ссылке недоступна. Проверьте аккаунт или откройте /cars."})
		return
	}
	target := *s
	target.useCar(car)
	if !target.carWritable(ctx) {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: target.readOnlyNotice()})
		return
	}
	if !target.allowRubleInput(ctx) {
		return
	}
	if s.active.ID != car.ID {
		if err := s.changeCar(ctx, car.ID); err != nil {
			slog.Error("select telegram car for receipt", "error", err)
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Не удалось выбрать машину. Откройте ссылку ещё раз."})
			return
		}
		s.useCar(car)
	}
	s.readOnly = false
	s.handleStart(ctx, "receipt")
}

func (s *chatSession) handleStart(ctx context.Context, args string) {
	if !s.readOnly {
		switch strings.ToLower(strings.TrimSpace(args)) {
		case "receipt":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "📄 <b>Чек или фото покупки</b>\n" +
					quoteBlock("Пришлите фото чека или PDF прямо сюда в чат — я распознаю сумму, дату и позиции и сохраню расход в гараж."),
			}
			if link := s.appActionLink("", "receipt"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Открыть чек в гараже", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "order":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "🛠 <b>Заказ-наряд из сервиса</b>\n" +
					quoteBlock("Пришлите фото или PDF заказ-наряда прямо в этот чат — я разберу работы, пробег и сумму для сервисной книжки."),
			}
			if link := s.appActionLink("", "order"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Загрузить заказ-наряд", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "bank":
			if !s.allowRubleInput(ctx) {
				return
			}
			msg := OutgoingMessage{
				HTML: true,
				Text: "📊 <b>Покупки из банка</b>\n" +
					quoteBlock("Перешлите уведомление Сбера, Т-Банка или Альфа-Банка прямо сюда в чат — или загрузите банковскую выписку в приложении."),
			}
			if link := s.appActionLink("expenses", "bank"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Открыть выписку", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		case "setup":
			msg := OutgoingMessage{
				HTML: true,
				Text: "🛠 <b>Настройка автомобиля</b>\n" +
					quoteBlock("Откройте гараж, чтобы указать марку, пробег и график ТО — это займёт меньше минуты."),
			}
			if link := s.appActionLink("", "setup"); link != "" {
				msg.Buttons = [][]InlineButton{{appButton("Настроить машину", link, "primary")}}
			}
			s.reply(ctx, s.state.ChatID, msg)
			return
		}
	}
	s.showQuery(ctx, overview, 0)
}

func (s *chatSession) handleDraftOrMedia(ctx context.Context, msg *models.Message) bool {
	chatID := msg.Chat.ID
	if _, pending := s.forwardDraft(); pending && (len(msg.Photo) > 0 || msg.Document != nil || msg.Voice != nil || msg.Audio != nil) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Подтвердите пересылку кнопкой или закройте её через /cancel."})
		return true
	}
	if s.enqueueAlbum(ctx, msg) {
		return true
	}
	if s.handleEstimateMessage(ctx, msg) || s.handleBankMessage(ctx, msg) || s.handleSymptomMedia(ctx, msg) || s.handleForwardedMessage(ctx, msg) {
		return true
	}
	if draft, ok := s.state.MissedFuelDraft(); ok {
		phrase := chatPhrase(msg.Text)
		if phrase != "/cancel" && phrase != "отмена" && phrase != "отмени" && phrase != "отменить" {
			s.handleFuelAmount(ctx, msg, draft)
			return true
		}
	}
	if len(msg.Photo) > 0 || msg.Document != nil {
		if !s.requireCar(ctx, msg.ID) {
			return true
		}
		switch {
		case pdfDocument(msg.Document), odometerCaption(msg.Caption):
			s.handleFileMessage(ctx, chatID, msg, false)
		case s.answerRequest(ctx, strings.TrimSpace(msg.Caption), msg.ID):
		case s.state.Mode == domain.ChatModeIdle && len(msg.Photo) > 0 && s.handleParkingMessage(ctx, msg, ""):
		default:
			s.handleFileMessage(ctx, chatID, msg, false)
		}
		return true
	}
	if msg.Voice != nil || msg.Audio != nil {
		if s.requireCar(ctx, msg.ID) {
			s.handleVoiceMessage(ctx, chatID, msg)
		}
		return true
	}
	return false
}

func (s *chatSession) handleEntryText(ctx context.Context, text string, messageID int) {
	s.handleEntryTextAt(ctx, text, messageID, s.clock(), false)
}

func (s *chatSession) handleEntryTextAt(ctx context.Context, text string, messageID int, now time.Time, forwarded bool) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if _, pending := s.forwardDraft(); pending {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Подтвердите пересылку кнопкой или закройте её через /cancel."})
		return
	}
	state := s.state
	if state.Mode == domain.ChatModeConfirmTemplate {
		switch chatPhrase(text) {
		case "сохранить", "да", "ок", "ok":
			s.confirmPreview(ctx, messageID)
			return
		}
	}

	if qr, ok := parsePastedReceiptQR(text); ok {
		if s.state.Mode != domain.ChatModeIdle {
			s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Сейчас открыт черновик расхода. Сохраните его или закройте через /cancel, затем пришлите QR-код ещё раз."})
			return
		}
		incoming := ParsedExpense{Amount: *qr.AmountKopecks, Date: *qr.Date, Source: domain.QR}
		s.publishExpensePreview(ctx, s.state, incoming, "", messageID)
		return
	}
	today := now.Format(time.DateOnly)
	incoming := ParseQuickExpense(text, today)
	if forwarded && incoming.Date == "" {
		incoming.Date = today
	}
	if incoming.DirectFuel || incoming.FuelHold {
		s.applyExpenseInput(ctx, incoming, messageID)
		return
	}
	amountOnly := incoming.Amount > 0 && !incoming.Category.Valid() && incoming.Comment == ""
	if !amountOnly {
		parsed := intake.ParseLocal(text, domain.Manual, now)
		if parsed.IsItemizedReceipt() || (s.intakeEngine != nil && state.Mode == domain.ChatModeIdle && useStructuredEntry(incoming, parsed)) {
			s.saveIntake(ctx, state.ChatID, messageID, parsed, nil)
			return
		}
	}

	s.applyExpenseInput(ctx, incoming, messageID)
}

func (s *chatSession) applyExpenseInput(ctx context.Context, incoming ParsedExpense, messageID int) {
	state := s.state
	if state.Mode != domain.ChatModeIdle {
		var current ParsedExpense
		_ = json.Unmarshal([]byte(state.DraftJSON), &current)
		if state.Mode == domain.ChatModeConfirmTemplate {
			if len(current.ReceiptItems) > 0 {
				s.publishExpensePreview(ctx, state, current, "Выберите действие с чеком.", messageID)
				return
			}
			if current.BankNotice && (incoming.Comment != "" || incoming.Amount > 0 && incoming.Category.Valid() && incoming.LitersML == nil) {
				s.bankReply(ctx, messageID, OutgoingMessage{Text: "Чтобы изменить покупку, укажите сумму, дату, литры или выберите категорию кнопкой. Для новой записи закройте черновик через /cancel."})
				return
			}
			s.publishExpensePreview(ctx, state, ApplyTemplateEdit(current, incoming), "", messageID)
			return
		}
		incoming = MergeDraft(current, incoming)
	}
	s.processDraft(ctx, state, incoming, messageID)
}

func useStructuredEntry(quick ParsedExpense, parsed domain.IntakeData) bool {
	switch {
	case parsed.IsItemizedReceipt():
		return true
	case !intake.Confident(parsed):
		return false
	case len(parsed.Works) > 0 || len(parsed.Parts) > 0:
		return true
	case parsed.Amount == 0:
		return parsed.OdometerKm != nil && !quick.Category.Valid()
	case !parsed.Category.Valid():
		return false
	default:
		return quick.Amount == 0 || !quick.Category.Valid() || (parsed.OdometerKm != nil && quick.OdometerKm == nil)
	}
}

func (s *chatSession) handleOdometer(ctx context.Context, chatID int64, raw string, messageID int) {
	today := s.clock().Format(time.DateOnly)
	km, ok := ParseOdometerReading(raw)
	if !ok {
		s.reply(ctx, chatID, OutgoingMessage{
			HTML: true,
			Text: "🛠 <b>Пробег</b>\n" +
				quoteBlock("Укажите пробег целым числом от 1 до 9\u202f999\u202f999 км, например <code>пробег 84 720</code>."),
		})
		return
	}
	reading, car, err := s.telegram.SaveTelegramReading(ctx, chatID, messageID, km, today)
	if err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("create reading from telegram", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "🛠 <b>Пробег</b>\n<i>Не удалось записать пробег. Попробуйте ещё раз.</i>"})
		}
		return
	}
	s.reply(ctx, chatID, s.readingSaved(reading, car))
}

func (s *chatSession) handleVoiceMessage(ctx context.Context, chatID int64, msg *models.Message) {
	if !s.intakeEngine.CanTranscribe() {
		s.sendExamples(ctx, "Сейчас не могу разобрать голосовое. Напишите текстом. Чтобы сохранить звук машины, нажмите /symptom и пришлите запись ещё раз.")
		return
	}
	if host, key := s.intakeEngine.VoiceDisclosure(); key != "" {
		s.reply(ctx, chatID, OutgoingMessage{
			Text:    "Для расшифровки отправим весь аудиофайл в " + host + ". Подпись и данные гаража останутся в Чек-ине. Вы можете вместо этого написать текстом.",
			ReplyTo: msg.ID,
			Buttons: [][]InlineButton{{
				{Text: "Отправить аудио", CallbackData: "voice:send:" + key},
				{Text: "Не отправлять", CallbackData: "voice:decline:" + key},
			}},
		})
		return
	}
	s.processVoiceMessage(ctx, chatID, msg, "")
}

func (s *chatSession) confirmVoiceTransfer(ctx context.Context, cb *models.CallbackQuery) {
	prompt := cb.Message.Message
	original := prompt.ReplyToMessage
	action, key, _ := strings.Cut(strings.TrimPrefix(cb.Data, "voice:"), ":")
	_, expected := s.intakeEngine.VoiceDisclosure()
	age := s.clock().Sub(time.Unix(int64(prompt.Date), 0))
	if expected == "" || key != expected || (action != "send" && action != "decline") ||
		prompt.ID <= 0 || age < 0 || age > 15*time.Minute || original == nil || original.ID <= 0 ||
		original.From == nil || original.From.ID != cb.From.ID || original.Chat.ID != s.state.ChatID ||
		(original.Voice == nil && original.Audio == nil) {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Разрешение устарело. Пришлите аудио ещё раз.")
		return
	}
	claimed, err := s.store.ClaimTelegramMessage(ctx, s.state.ChatID, original.ID)
	if err != nil || !claimed {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Эта запись уже обработана или недоступна. Пришлите аудио ещё раз.")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	if action == "decline" {
		s.publish(ctx, s.state.ChatID, prompt.ID, OutgoingMessage{Text: "Аудио не отправлено. Напишите текстом."})
		return
	}
	s.publish(ctx, s.state.ChatID, prompt.ID, OutgoingMessage{Text: "Расшифровываю аудио."})
	msg := *original
	// The original message ID has already been claimed for this transfer.
	msg.ID = prompt.ID
	s.processVoiceMessage(ctx, s.state.ChatID, &msg, key)
}

func (s *chatSession) processVoiceMessage(ctx context.Context, chatID int64, msg *models.Message, consentKey string) {
	fileID, contentType := "", "audio/ogg"
	if msg.Voice != nil {
		fileID = msg.Voice.FileID
		if msg.Voice.MimeType != "" {
			contentType = msg.Voice.MimeType
		}
	} else if msg.Audio != nil {
		fileID = msg.Audio.FileID
		if msg.Audio.MimeType != "" {
			contentType = msg.Audio.MimeType
		}
	}
	data, _, err := s.messenger.DownloadFile(ctx, fileID, domain.MaxAttachmentBytes)
	if err != nil {
		if errors.Is(err, errTelegramFileTooLarge) {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Голосовое сообщение больше 10 МБ. Отправьте запись меньшего размера."})
			return
		}
		slog.Error("download telegram voice", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось загрузить голосовое сообщение. Попробуйте ещё раз."})
		return
	}
	var text string
	aiTranscript := ""
	if consentKey != "" {
		raw, transcribeErr := s.intakeEngine.TranscribeExternalVoice(ctx, consentKey, data, contentType, "", s.ai.RecordExternalMetric)
		if transcribeErr == nil {
			aiTranscript = strings.TrimSpace(raw)
			text = appendLocalCaption(aiTranscript, msg.Caption)
		}
		err = transcribeErr
	} else {
		text, err = s.intakeEngine.TranscribeVoice(ctx, data, contentType, msg.Caption)
	}
	if err != nil {
		slog.Error("transcribe telegram voice", "error", err)
		s.sendExamples(ctx, "Не удалось разобрать голосовое. Повторите или напишите текстом.")
		return
	}
	if s.handleEstimateMessage(ctx, &models.Message{Text: text, ID: msg.ID}) ||
		s.handleBankText(ctx, text, msg.ID) || s.answerRequest(ctx, text, msg.ID) {
		return
	}
	parsed := intake.ParseLocal(text, domain.Voice, s.clock())
	parsed.Transcript = text
	if parsed.IsItemizedReceipt() {
		s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
		return
	}
	if parsed.IsWorkOrder || len(parsed.Works) > 0 || len(parsed.Parts) > 0 {
		s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
		return
	}
	today := s.clock().Format(time.DateOnly)
	if consentKey != "" && s.canUseClubAI() && s.ai != nil && s.ai.HasAssistant() {
		if drafts, err := s.ai.ParseVoiceExpenses(ctx, s.aiScope(), aiTranscript, 0, today); err == nil && len(drafts) > 0 {
			parsedDrafts := voiceExpenseDrafts(drafts)
			if strings.TrimSpace(msg.Caption) != "" {
				parsedDrafts = reconcileVoiceCaption(parsedDrafts, msg.Caption, today, s.clock())
			}
			s.showVoiceExpenseDraft(ctx, chatID, msg.ID, parsedDrafts...)
			return
		} else if err != nil {
			slog.Warn("parse voice expenses with ai", "error", err)
		}
	}
	partial := (parsed.Amount > 0) != parsed.Category.Valid()
	if partial && !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
		input := ParsedExpense{
			Amount: parsed.Amount, Category: parsed.Category,
			LitersML: parsed.LitersML, OdometerKm: parsed.OdometerKm,
		}
		if parsed.Amount > 0 {
			input.Comment = domain.BuildIntakeComment(parsed)
			if amount, err := domain.ParseRublesToKopecks(input.Comment); err == nil && amount == parsed.Amount {
				input.Comment = ""
			}
		}
		if parsed.Date != today {
			input.Date = parsed.Date
		}
		if s.state.PendingFilePath == nil {
			input.Source = domain.Voice
		}
		s.applyExpenseInput(ctx, input, msg.ID)
		return
	}
	if !intake.Confident(parsed) {
		s.sendExamples(ctx, "Не расслышал сумму, работу или пробег. Повторите или напишите текстом.")
		return
	}
	if !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 && len(parsed.MatchedMaintenanceIDs) == 0 &&
		parsed.Amount > 0 && parsed.Category.Valid() {
		s.showVoiceExpenseDraft(ctx, chatID, msg.ID, ParsedExpense{
			Category: parsed.Category, Amount: parsed.Amount, LitersML: parsed.LitersML,
			OdometerKm: parsed.OdometerKm, Date: parsed.Date, Comment: parsed.Comment, Source: domain.Voice,
		})
		return
	}
	s.saveIntake(ctx, chatID, msg.ID, parsed, nil)
}

func appendLocalCaption(text, caption string) string {
	text, caption = strings.TrimSpace(text), strings.TrimSpace(caption)
	if caption == "" {
		return text
	}
	return strings.TrimSpace(text + "\n" + caption)
}

func voiceExpenseDrafts(items []domain.BatchExpenseDraft) []ParsedExpense {
	drafts := make([]ParsedExpense, 0, len(items))
	for _, item := range items {
		drafts = append(drafts, ParsedExpense{
			Category: item.Category, Amount: item.AmountKopecks, LitersML: item.LitersML,
			OdometerKm: item.OdometerKm, FullTank: item.FullTank, Date: item.Date,
			Place: item.Place, Comment: item.Comment, Source: domain.Voice,
		})
	}
	return drafts
}

// reconcileVoiceCaption fills fields the AI transcript missed from the local
// caption parser. The caption itself must never reach external AI requests.
func reconcileVoiceCaption(drafts []ParsedExpense, caption, today string, now time.Time) []ParsedExpense {
	local := intake.ParseLocal(caption, domain.Voice, now)
	for i := range drafts {
		draft := &drafts[i]
		if (draft.OdometerKm == nil || *draft.OdometerKm == 0) && local.OdometerKm != nil {
			km := *local.OdometerKm
			draft.OdometerKm = &km
		}
		if (draft.LitersML == nil || *draft.LitersML == 0) && local.LitersML != nil {
			ml := *local.LitersML
			draft.LitersML = &ml
		}
		if local.Date != "" && local.Date != today {
			draft.Date = local.Date
		}
		if localComment := strings.TrimSpace(local.Comment); localComment != "" && !strings.Contains(draft.Comment, localComment) {
			if draft.Comment == "" {
				draft.Comment = localComment
			} else {
				draft.Comment += " · " + localComment
			}
		}
	}
	return drafts
}

func (s *chatSession) showVoiceExpenseDraft(ctx context.Context, chatID int64, messageID int, drafts ...ParsedExpense) bool {
	if len(drafts) == 0 || !s.allowRubleInput(ctx) {
		return false
	}
	state := s.state.WithoutDraft()
	if previous := s.state.PendingFilePath; previous != nil {
		s.removeFile(*previous)
	}
	draft := drafts[0]
	draft.Source = domain.Voice
	draft.PromptMessageID = 0
	if len(drafts) > 1 {
		draft.Queued = append([]ParsedExpense(nil), drafts[1:]...)
	}
	return s.publishExpensePreview(ctx, state, draft, "", messageID)
}

func (s *chatSession) saveIntake(ctx context.Context, chatID int64, messageID int, data domain.IntakeData, attachment *domain.Attachment) bool {
	if intakeHasMoney(data) && !s.allowRubleInput(ctx) {
		return false
	}
	usesPending := attachment != nil && s.state.PendingFilePath != nil && attachment.FilePath == *s.state.PendingFilePath
	if data.IsItemizedReceipt() && !usesPending && (s.state.Mode == domain.ChatModeConfirmTemplate || s.state.PendingFilePath != nil && attachment == nil) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Покупки из чека нужно записать отдельно. Закройте черновик через /cancel и пришлите чек ещё раз."})
		return false
	}
	var flow string
	if data.Amount > 0 || data.IsItemizedReceipt() {
		var draft ParsedExpense
		if usesPending {
			_ = json.Unmarshal([]byte(s.state.DraftJSON), &draft)
		}
		flow = expenseFlow(draft, messageID)
		ctx = s.startExpenseTracking(ctx, flow)
	}
	result, err := s.intake.SaveTelegramIntake(ctx, chatID, messageID, data, attachment)
	if err != nil {
		if flow != "" && !errors.Is(err, store.ErrTelegramMessageProcessed) {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
		}
		if s.replyMediaQuota(ctx, err) {
			return false
		}
		var validation *domain.ValidationError
		if errors.As(err, &validation) && validation.Field == "receiptItems" {
			s.reply(ctx, chatID, OutgoingMessage{Text: validation.Message})
		} else if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("save telegram intake", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось сохранить запись. Попробуйте ещё раз."})
		}
		return false
	}
	if previousFile := s.state.PendingFilePath; previousFile != nil && !usesPending {
		s.removeFile(*previousFile)
	}
	saved := s.state.WithoutDraft()
	saved.LastIntakeBatchID = &result.BatchID
	saved.LastAttachmentID = nil
	saved.LastExpenseID = nil
	if result.Expense != nil {
		saved.LastExpenseID = &result.Expense.ID
	}
	s.state = saved
	s.reply(ctx, chatID, s.intakeSaved(ctx, result, data))
	return true
}

func parsePastedReceiptQR(text string) (receipts.Draft, bool) {
	trimmed := strings.TrimSpace(text)
	if trimmed == "" || len(trimmed) > 4096 || strings.HasPrefix(trimmed, "/") || reminderPrefix.MatchString(trimmed) {
		return receipts.Draft{}, false
	}
	// Only a message that is itself a QR payload or link counts. Text that
	// merely mentions fiscal-looking query parameters must stay ordinary input.
	if len(strings.Fields(trimmed)) != 1 {
		return receipts.Draft{}, false
	}
	token := strings.Trim(trimmed, "<>\"'«»()[]{}")
	token = strings.TrimRight(token, ".,;!")
	candidate := token
	if strings.HasPrefix(strings.ToLower(token), "http://") || strings.HasPrefix(strings.ToLower(token), "https://") {
		link, err := url.Parse(token)
		if err != nil || (link.Scheme != "http" && link.Scheme != "https") || link.Host == "" {
			return receipts.Draft{}, false
		}
		candidate = link.RawQuery
	} else if strings.ContainsAny(token, ":/?#") {
		return receipts.Draft{}, false
	}
	if !hasFullFiscalQRParams(candidate) {
		return receipts.Draft{}, false
	}
	if draft, err := receipts.ParseQR(candidate); err == nil {
		return draft, true
	}
	return receipts.Draft{}, false
}

func hasFullFiscalQRParams(raw string) bool {
	fields, err := url.ParseQuery(raw)
	if err != nil {
		return false
	}
	for _, field := range [...]string{"t", "s", "fn", "i", "fp"} {
		values := fields[field]
		if len(values) != 1 || strings.TrimSpace(values[0]) == "" {
			return false
		}
	}
	return true
}

func (s *chatSession) recognizePhoto(ctx context.Context, data []byte, text string, panel bool, extractErr error) (receipts.Draft, error) {
	scanner, ok := s.receipts.(qrScanner)
	if !ok || panel || errors.Is(extractErr, intake.ErrNoText) {
		return s.receipts.Recognize(ctx, data)
	}
	// The normal photo pass already ran Tesseract. Keep the QR authoritative
	// and avoid retrying OCR even if the first attempt timed out.
	qr, err := scanner.ScanQR(ctx, data)
	if err != nil || extractErr != nil {
		return qr, err
	}
	photo := receipts.ExtractText(text, s.clock())
	if qr.Source != domain.QR {
		return photo, nil
	}
	qr.Items, qr.NeedsReview = photo.Items, photo.NeedsReview
	return qr, nil
}

type telegramFile struct {
	messageID   int
	name        string
	data        []byte
	contentType string
	document    *models.Document
}

func (s *chatSession) handleFileMessage(ctx context.Context, chatID int64, msg *models.Message, estimate bool) {
	s.handleFiles(ctx, chatID, []*models.Message{msg}, estimate)
}

func (s *chatSession) handleFiles(ctx context.Context, chatID int64, msgs []*models.Message, estimate bool) {
	if len(msgs) == 0 || msgs[0] == nil {
		return
	}
	var caption string
	for _, msg := range msgs {
		if msg == nil || caption != "" {
			continue
		}
		caption = strings.TrimSpace(msg.Caption)
	}
	if len(s.allCars) > 1 {
		if car, rest, matched := matchCarPrefix(s.allCars, caption); matched {
			if car.ID != s.active.ID {
				s.reply(ctx, chatID, OutgoingMessage{Text: "Для отправки файла в другую машину выберите её через /cars и отправьте файл ещё раз."})
				return
			}
			caption = rest
		}
	}

	fileError := func(reason string) {
		if estimate {
			reason += " Для проверки пришлите файл с подписью «Смета» или начните текст со слова «Смета»."
		}
		s.reply(ctx, chatID, OutgoingMessage{Text: reason})
	}
	files := make([]telegramFile, 0, len(msgs))
	for _, msg := range msgs {
		if msg == nil {
			continue
		}
		var fileID, origName string
		if len(msg.Photo) > 0 {
			best := msg.Photo[len(msg.Photo)-1]
			fileID = best.FileID
			origName = "receipt.jpg"
		} else if msg.Document != nil {
			fileID = msg.Document.FileID
			origName = msg.Document.FileName
		}
		data, downloadedName, err := s.messenger.DownloadFile(ctx, fileID, domain.MaxAttachmentBytes)
		if err != nil {
			if errors.Is(err, errTelegramFileTooLarge) {
				fileError("Файл больше 10 МБ. Отправьте файл меньшего размера.")
				return
			}
			slog.Error("download telegram attachment", "error", err)
			fileError("Не удалось загрузить файл из Telegram. Отправьте его ещё раз.")
			return
		}
		if len(data) == 0 {
			fileError("Получен пустой файл. Отправьте фото или документ ещё раз.")
			return
		}
		if origName == "" {
			origName = downloadedName
		}
		contentType := http.DetectContentType(data)
		if !domain.ValidAttachmentContentType(contentType) {
			fileError("Такой формат файла не подходит. Отправьте фото или документ PDF.")
			return
		}
		files = append(files, telegramFile{
			messageID: msg.ID, name: origName, data: data, contentType: contentType, document: msg.Document,
		})
	}
	if len(files) == 0 {
		return
	}
	primary := files[0]
	origName, contentType := primary.name, primary.contentType
	messageID := primary.messageID

	panel := len(files) == 1 && !estimate && contentType != "application/pdf" && odometerCaption(caption)
	var parts []string
	var extractErr error
	for _, file := range files {
		var pageText string
		var err error
		if panel {
			pageText, err = s.intakeEngine.DashboardText(ctx, file.data)
		} else {
			pageText, err = s.intakeEngine.DocumentText(ctx, file.data, file.contentType)
		}
		if ctx.Err() != nil {
			return
		}
		if errors.Is(err, receipts.ErrBusy) || errors.Is(err, intake.ErrPDFBusy) {
			fileError("Сейчас распознаётся другой файл. Отправьте файл ещё раз чуть позже или введите расход текстом.")
			return
		}
		if strings.TrimSpace(pageText) != "" {
			parts = append(parts, strings.TrimSpace(pageText))
		} else if err != nil && extractErr == nil {
			extractErr = err
		}
	}
	text := strings.Join(parts, "\n")
	if len(files) > 1 && extractErr != nil {
		fileError("Не удалось распознать одну из страниц альбома. Отправьте чёткие фото по одному или повторите отправку.")
		return
	}
	if text != "" {
		extractErr = nil
	}
	if estimate || estimateHeading.MatchString(text) {
		if !estimate && !s.consumeEstimate(ctx, messageID) {
			return
		}
		if banknotice.IsStatement(origName) || banknotice.IsStatement(text) {
			s.sendStatementImport(ctx, messageID)
			return
		}
		if extractErr != nil {
			text = ""
		}
		s.reviewEstimate(ctx, text)
		return
	}
	if contentType == "application/pdf" {
		if isStatementFileName(origName) || banknotice.IsStatement(text) {
			s.sendStatementImport(ctx, messageID)
			return
		}
	} else if s.handleBankText(ctx, text, messageID) {
		return
	} else if (panel || caption == "") && s.handleOdometerPhoto(ctx, messageID, text, panel, primary.data) {
		return
	}
	if pdfDocument(primary.document) && (s.handleBankText(ctx, caption, messageID) || s.answerRequest(ctx, caption, messageID)) {
		return
	}
	if !s.allowRubleInput(ctx) {
		return
	}
	data, contentType, err := photopreview.StripMetadata(ctx, primary.data, contentType)
	if err != nil {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось обработать изображение. Попробуйте отправить другое фото."})
		return
	}
	relPath := filepath.ToSlash(filepath.Join(s.uploadNamespace(), "attachments", "att-"+rand.Text()+uploads.ExtensionForContentType(contentType)))
	if _, err := s.files.Put(relPath, bytes.NewReader(data), domain.MaxAttachmentBytes); err != nil {
		slog.Error("write telegram attachment", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось сохранить файл. Попробуйте ещё раз."})
		return
	}

	state := s.state
	previousFile := state.PendingFilePath
	sizeBytes := int64(len(data))
	cleanName := cleanFileName(origName, contentType)
	state.PendingFilePath = &relPath
	state.PendingFileName = &cleanName
	state.PendingContentType = &contentType
	state.PendingSizeBytes = &sizeBytes

	photoText := text
	var current ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &current)
	finishDraft := func(saved bool) {
		if !saved {
			s.removeFile(relPath)
		} else if previousFile != nil {
			s.removeFile(*previousFile)
		}
	}
	offerReceiptAI := func(local receipts.Draft, draft ParsedExpense) bool {
		if contentType == "application/pdf" || (state.Mode == domain.ChatModeConfirmTemplate && current.TemplateID != nil) ||
			!s.receiptNeedsAI(local, draft) {
			return false
		}
		sanitized := s.receiptAIText(local, photoText)
		useVision := sanitized == "" && s.receiptCanUseVision(local, photoText)
		if sanitized == "" && !useVision {
			return false
		}
		draft = s.receiptManualDraft(local, draft)
		finishDraft(s.publishExpensePreviewWithReceiptAI(ctx, state, draft, "", messageID, sanitized, useVision))
		return true
	}
	if s.intakeEngine != nil && state.Mode != domain.ChatModeConfirmTemplate && extractErr == nil {
		if caption != "" {
			text += "\n" + caption
		}
		parsed := intake.ParseLocal(text, domain.Photo, s.clock())
		if contentType != "application/pdf" {
			// A kilometre marker can be part of a petrol station address.
			// For a receipt only use mileage supplied in the caption.
			if parsed.OdometerKm != nil && !parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
				parsed.OdometerKm = intake.ParseLocal(caption, domain.Photo, s.clock()).OdometerKm
			}
			if scanner, ok := s.receipts.(qrScanner); ok && parsed.IsItemizedReceipt() {
				// Reuse the OCR rows, but reconcile their prices against the fiscal QR.
				for _, file := range files {
					if file.contentType == "application/pdf" {
						continue
					}
					if qr, err := scanner.ScanQR(ctx, file.data); err == nil && qr.Source == domain.QR && qr.AmountKopecks != nil && qr.Date != nil {
						parsed.Amount, parsed.Date, parsed.Source = *qr.AmountKopecks, *qr.Date, domain.QR
						break
					}
				}
			}
		}
		if parsed.IsItemizedReceipt() || intake.Confident(parsed) {
			if contentType != "application/pdf" && s.canUseClubAI() && (s.ai.HasAssistant() || s.ai.HasVision()) &&
				!parsed.IsWorkOrder && len(parsed.Works) == 0 && len(parsed.Parts) == 0 {
				local := receipts.ExtractText(photoText, s.clock())
				local.NeedsReview = parsed.ReceiptNeedsReview
				date := ParseQuickExpense(caption, s.clock().Format(time.DateOnly)).Date
				if parsed.Source == domain.QR || local.Date != nil || parsed.Date != s.clock().Format(time.DateOnly) {
					date = parsed.Date
				}
				if parsed.Source == domain.QR {
					local.AmountKopecks, local.Date = &parsed.Amount, &parsed.Date
				}
				if offerReceiptAI(local, ParsedExpense{
					Amount: parsed.Amount, Category: parsed.Category, Date: date, Source: parsed.Source,
					Comment: parsed.Comment, LitersML: parsed.LitersML, OdometerKm: parsed.OdometerKm,
				}) {
					return
				}
			}
			if !s.saveDocument(ctx, state, messageID, parsed) {
				s.removeFile(relPath)
			}
			return
		}
	}

	var draft ParsedExpense
	if caption != "" {
		draft = ParseQuickExpense(caption, s.clock().Format(time.DateOnly))
	}
	if state.Mode == domain.ChatModeClarifyExpense {
		draft = MergeDraft(current, draft)
	}

	recognized := false
	var receiptResult receipts.Draft
	if s.receipts != nil && contentType != "application/pdf" && !(draft.Amount > 0 && draft.Category.Valid()) {
		result, err := s.recognizePhoto(ctx, primary.data, photoText, panel, extractErr)
		receiptResult = result
		if err == nil {
			if draft.Amount == 0 && result.AmountKopecks != nil {
				draft.Amount = *result.AmountKopecks
				recognized = true
			}
			if draft.Date == "" && result.Date != nil {
				draft.Date = *result.Date
				recognized = true
			}
			if recognized && result.Source == domain.QR {
				draft.Source = domain.QR
			}
			if result.NeedsReview || len(result.Items) > 0 {
				parsed := intake.FromReceipt(result, domain.Photo, s.clock())
				candidate := draft
				candidate.Category, candidate.Comment, candidate.LitersML = result.Category, result.Comment, result.LitersML
				if offerReceiptAI(result, candidate) {
					return
				}
				parsed.OdometerKm = draft.OdometerKm
				if !s.saveDocument(ctx, state, messageID, parsed) {
					s.removeFile(relPath)
				}
				return
			}
		} else if ctx.Err() != nil {
			s.removeFile(relPath)
			return
		}
	}

	candidate := draft
	if !candidate.Category.Valid() {
		candidate.Category, candidate.Comment, candidate.LitersML = receiptResult.Category, receiptResult.Comment, receiptResult.LitersML
	}
	if offerReceiptAI(receiptResult, candidate) {
		return
	}

	if state.Mode == domain.ChatModeConfirmTemplate && current.TemplateID != nil {
		draft = ApplyTemplateEdit(current, draft)
	}

	var saved bool
	if draft.TemplateID != nil || recognized {
		saved = s.publishExpensePreview(ctx, state, draft, "", messageID)
	} else {
		state.Mode = domain.ChatModePendingPhoto
		draft.PromptMessageID = 0
		saved = s.processDraft(ctx, state, draft, messageID)
	}
	finishDraft(saved)
}

func (s *chatSession) handleCallback(ctx context.Context, cb *models.CallbackQuery) {
	chatID := s.state.ChatID
	messageID := cb.Message.Message.ID
	if strings.HasPrefix(cb.Data, "notif:") {
		s.handleNotificationCallback(ctx, cb)
		return
	}
	if strings.HasPrefix(cb.Data, "pk_") {
		s.handleParkingCallback(ctx, cb)
		return
	}

	if cb.Data == "car:list" {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.sendCarPicker(ctx)
		return
	}
	if value, ok := strings.CutPrefix(cb.Data, "car:pick:"); ok {
		s.selectCar(ctx, cb, value)
		return
	}

	carKey, data, ok := strings.Cut(cb.Data, ":")
	if s.readOnly && !strings.HasPrefix(data, "pay:") && !strings.HasPrefix(data, "view:") && !strings.HasPrefix(data, "warranty:") && !strings.HasPrefix(data, "warranty_ok:") && !strings.HasPrefix(data, "receipt:") &&
		!strings.HasPrefix(data, "ied_save:") && !strings.HasPrefix(data, "ied_hide:") && !strings.HasPrefix(data, "rec:") {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(s.readOnlyNotice(), 200))
		return
	}
	if ok && (strings.HasPrefix(data, "pay:") || strings.HasPrefix(data, "fuelgap:") || strings.HasPrefix(data, "task:") || strings.HasPrefix(data, "warranty:") || strings.HasPrefix(data, "warranty_ok:") || strings.HasPrefix(data, "warranty_sym:") || strings.HasPrefix(data, "receipt:") || strings.HasPrefix(data, "insurance:") || strings.HasPrefix(data, "ied_save:") || strings.HasPrefix(data, "ied_hide:") || strings.HasPrefix(data, "rec:") || data == "week") {
		// A reminder may concern any of the sender's active cars. Route this tap
		// without switching the chat or resetting a draft on the selected car.
		for _, car := range s.cars {
			if carKey == callbackCarKey(car.ID) {
				if strings.HasPrefix(data, "fuelgap:") {
					if routed, allowed := s.fuelReminderCar(car); allowed {
						routed.handleFuelReminder(ctx, cb, data)
					} else {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина недоступна.")
					}
					return
				}
				if data == "week" {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Перенести напоминание может только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					routed.snoozeWeek(ctx, cb)
					return
				}
				if strings.HasPrefix(data, "insurance:") {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Продлить полис может только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					routed.renewInsurance(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "ied_save:") || strings.HasPrefix(data, "ied_hide:") {
					if car.AccessRole != domain.RoleOwner {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, "Чек может обработать только владелец.")
						return
					}
					routed := *s
					routed.useCar(car)
					if !routed.carWritable(ctx) {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
						return
					}
					routed.handleInboundDraftCallback(ctx, cb, data)
					return
				}
				routed := *s
				routed.useCar(car)
				if strings.HasPrefix(data, "pay:") {
					routed.handleRecurringTemplate(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "rec:") {
					if !strings.HasPrefix(data, "rec:view:") {
						if car.AccessRole != domain.RoleOwner {
							_ = s.messenger.AnswerCallback(ctx, cb.ID, "Рекомендации может менять только владелец.")
							return
						}
						if car.ID != s.active.ID && !routed.carWritable(ctx) {
							_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
							return
						}
					}
					routed.handleRecommendationCallback(ctx, cb, data)
					return
				}
				if strings.HasPrefix(data, "task:") {
					if car.ID != s.active.ID && !routed.carWritable(ctx) {
						_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(routed.readOnlyNotice(), 200))
						return
					}
					routed.handleTaskCallback(ctx, cb, data)
				} else {
					_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
					routed.warrantyCallback(ctx, data)
				}
				return
			}
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина недоступна.")
		return
	}
	if !ok || s.parking == nil || carKey != callbackCarKey(s.active.ID) {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка недоступна. Проверьте выбранную машину в /cars.")
		return
	}
	unscoped := *cb
	unscoped.Data = data
	cb = &unscoped
	if s.handleForwardCallback(ctx, cb, data) {
		return
	}

	switch {
	case strings.HasPrefix(data, "voice:"):
		s.confirmVoiceTransfer(ctx, cb)
	case strings.HasPrefix(data, "view:"):
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.showQuery(ctx, garageQuery(data), messageID)
	case strings.HasPrefix(data, string(odometerAI)+":"):
		s.refineOdometer(ctx, cb, strings.TrimPrefix(data, string(odometerAI)+":"))
	case strings.HasPrefix(data, string(odometerConfirm)+":"):
		s.confirmAIOdometer(ctx, cb, strings.TrimPrefix(data, string(odometerConfirm)+":"))
	case strings.HasPrefix(data, string(receiptAI)+":"):
		s.refineReceipt(ctx, cb, strings.TrimPrefix(data, string(receiptAI)+":"))
	case strings.HasPrefix(data, "est_ai:"):
		s.auditEstimate(ctx, cb, strings.TrimPrefix(data, "est_ai:"))
	case data == "estimate:check", s.awaitingEstimate():
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.promptEstimate(ctx)
	case data == "sto:visit":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.sendStoVisitLink(ctx)
	case s.state.Mode == domain.ChatModeSymptom:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.promptSymptom(ctx)
	case data == "entry:resume" && s.state.Mode == domain.ChatModeIdle:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Черновик уже закрыт.")
	case data == "entry:resume", data == "entry:add":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.beginExpense(ctx, 0)
	case strings.HasPrefix(data, "entry:"):
		s.handleEntryCallback(ctx, cb)
	case data == "tpl:close":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publish(ctx, chatID, messageID, OutgoingMessage{Text: "Список шаблонов закрыт."})

	case data == "tpl:list":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Шаблоны")
		s.sendTemplatePicker(ctx, chatID)
		return

	case strings.HasPrefix(data, "tpl:pick:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "tpl:pick:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректный шаблон")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Открываем шаблон")
		s.pickTemplate(ctx, chatID, id)
		return

	case strings.HasPrefix(data, "tpl:"):
		s.handlePreviewCallback(ctx, chatID, cb)
		return
	case data == "undo:keep":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publish(ctx, chatID, messageID, OutgoingMessage{HTML: true, Text: "<i>Оставил всё как было.</i>"})
	case strings.HasPrefix(data, "undo:intake:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:intake:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректная запись")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменяем запись")
		s.undoIntakeByID(ctx, chatID, id, messageID)
		return

	case strings.HasPrefix(data, "undo:exp:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:exp:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректная запись")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменяем запись")
		s.undoExpenseByID(ctx, chatID, id, messageID)
		return

	case strings.HasPrefix(data, "undo:att:"):
		id, err := strconv.ParseInt(strings.TrimPrefix(data, "undo:att:"), 10, 64)
		if err != nil || id <= 0 {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Некорректное вложение")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Удаляем вложение")
		s.undoAttachmentByID(ctx, chatID, id, messageID)
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела. Откройте /add.")
	}
}

func (s *chatSession) beginExpense(ctx context.Context, messageID int) {
	if !s.allowRubleInput(ctx) {
		return
	}
	state := s.state
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)
	draft.PromptMessageID = 0
	if state.Mode == domain.ChatModeConfirmTemplate {
		s.publishExpensePreview(ctx, state, draft, "", messageID)
		return
	}
	s.showEntryDraft(ctx, state, draft, messageID)
}

func (s *chatSession) handleEntryCallback(ctx context.Context, cb *models.CallbackQuery) {
	chatID := s.state.ChatID
	token, action, ok := strings.Cut(strings.TrimPrefix(cb.Data, "entry:"), ":")
	state := s.state
	var draft ParsedExpense
	if !ok || token == "" ||
		(state.Mode != domain.ChatModeClarifyExpense && state.Mode != domain.ChatModePendingPhoto) ||
		json.Unmarshal([]byte(state.DraftJSON), &draft) != nil || draft.PreviewID != token {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Черновик закрыт. Откройте /add.")
		return
	}
	draft.PromptMessageID = cb.Message.Message.ID
	switch {
	case action == "cancel":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.cancelPending(ctx, chatID, 0, draft.PromptMessageID)
	case strings.HasPrefix(action, "cat:"):
		if !s.allowRubleCallback(ctx, cb.ID) {
			return
		}
		category := domain.Category(strings.TrimPrefix(action, "cat:"))
		if !category.Valid() {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Неизвестная категория")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		draft.Category = category
		s.processDraft(ctx, state, draft, 0)
	case state.Mode == domain.ChatModePendingPhoto && (strings.HasPrefix(action, "exp:") || strings.HasPrefix(action, "log:")):
		s.handleAttachmentCallback(ctx, cb, state, action)
	default:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Кнопка устарела")
	}
}

func (s *chatSession) handleAttachmentCallback(ctx context.Context, cb *models.CallbackQuery, state domain.TelegramChatState, action string) {
	target, value, _ := strings.Cut(action, ":")
	id, err := strconv.ParseInt(value, 10, 64)
	if err != nil || id <= 0 || state.PendingFilePath == nil || (target != "exp" && target != "log") {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Запись недоступна")
		return
	}
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
	s.attachPendingFile(ctx, state, target, id, cb.Message.Message.ID)
}

func (s *chatSession) processDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if draft.Amount > 0 && draft.Category.Valid() {
		return s.saveDraft(ctx, state, draft, messageID)
	}
	if draft.Amount == 0 && draft.Category == "" && state.Mode == domain.ChatModeIdle {
		s.sendExamples(ctx, "Не понял, что записать.")
		return false
	}
	return s.showEntryDraft(ctx, state, draft, messageID)
}

func (s *chatSession) showEntryDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	if state.Mode == domain.ChatModeIdle {
		state.Mode = domain.ChatModeClarifyExpense
	}
	draft.PreviewID = rand.Text()[:16]
	if !s.savePreview(ctx, &state, &draft, messageID) {
		return false
	}
	prefix := "entry:" + draft.PreviewID + ":"
	msg := OutgoingMessage{HTML: true}
	if state.Mode == domain.ChatModePendingPhoto {
		msg = s.receiptPrompt(ctx, draft, prefix)
	} else {
		switch {
		case draft.Category.Valid():
			header := "📄 <b>" + domain.CategoryLabelRU(draft.Category) + "</b>"
			var metrics []string
			if draft.LitersML != nil {
				metrics = append(metrics, litersLabel(draft.LitersML))
			}
			if draft.OdometerKm != nil {
				metrics = append(metrics, odometerLabel(*draft.OdometerKm))
			}
			msg.Text = header
			if len(metrics) > 0 {
				msg.Text += " · " + strings.Join(metrics, " · ")
			}
			msg.Text += "\n" + quoteBlock("Уточните сумму в рублях. Можно с копейками, например <code>950,50</code>.")
		case draft.Amount > 0:
			msg.Text = "📄 <b>" + s.formatAmount(draft.Amount) + "</b>\n" +
				quoteBlock("Выберите категорию, и я запишу расход.")
			msg.Buttons = categoryButtons(prefix + "cat:")
		default:
			msg.Text = "📄 <b>Новый расход</b>\n" +
				quoteBlock("За что заплатили? Выберите категорию или напишите сразу с суммой, например <code>мойка 900</code>.")
			msg.Buttons = categoryButtons(prefix + "cat:")
		}
	}
	if len(s.cars) > 1 {
		msg.Text = "<i>" + escapeHTML(s.active.Name) + "</i>\n" + msg.Text
	}
	msg.Buttons = append(msg.Buttons, []InlineButton{{Text: "Отмена", CallbackData: prefix + "cancel"}})
	s.publishPreview(ctx, state, draft, msg)
	return true
}

func (s *chatSession) saveDraft(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	date := draft.Date
	if date == "" {
		date = s.clock().Format(time.DateOnly)
	}
	if draft.BankNotice || state.PendingFilePath != nil {
		id, _, err := s.matchingExpense(ctx, date, draft.Amount)
		if err != nil {
			return false
		}
		if id != 0 && id != draft.DuplicateID {
			return s.publishExpensePreview(ctx, state, draft, "", messageID)
		}
	}
	var receipt *domain.Attachment
	if state.PendingFilePath != nil {
		file := pendingAttachment(state)
		receipt = &file
	}
	flow := expenseFlow(draft, messageID)
	ctx = s.startExpenseTracking(ctx, flow)
	var next *ParsedExpense
	var nextState domain.TelegramChatState
	var nextStateArg *domain.TelegramChatState
	if len(draft.Queued) > 0 {
		queued := draft.Queued[0]
		queued.Queued = draft.Queued[1:]
		next = &queued
		nextState = prepareQueuedExpenseDraft(state, next)
		nextStateArg = &nextState
	}
	cmd := expenses.Command{
		Draft:      telegramExpenseDraft(date, draft, receipt != nil),
		Key:        draft.TemplateKey,
		TemplateID: draft.TemplateID,
	}
	// Telegram attaches the pending file in the message/state transaction,
	// including button confirmations that have no template key.
	attempted := false
	created, _, err := expenses.CreateExpense(ctx, cmd, func(ctx context.Context, expense domain.Expense) (domain.Expense, bool, error) {
		attempted = true
		return s.finance.SaveTelegramExpenseWithStatus(ctx, state, messageID, expense, cmd.Key, cmd.TemplateID, receipt, nextStateArg)
	})
	if err != nil {
		if !attempted {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Проверьте данные. " + err.Error()})
			return false
		}
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			s.trackRetention(ctx, store.RetentionExpenseSaveFailed, flow, "")
			if s.replyMediaQuota(ctx, err) {
				return false
			}
			slog.Error("create expense from telegram", "error", err)
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось сохранить расход. Попробуйте ещё раз."})
		}
		return false
	}

	s.publish(ctx, state.ChatID, draft.PromptMessageID, s.expenseSaved(ctx, created))
	if next != nil {
		nextState.LastExpenseID = &created.ID
		nextState.LastAttachmentID = nil
		nextState.LastIntakeBatchID = nil
		s.trackRetention(ctx, store.RetentionExpenseStarted, next.AnalyticsID, "")
		msg := s.expensePreview(ctx, nextState, *next, "")
		s.publishPreview(ctx, nextState, *next, msg)
	}
	return true
}

func prepareQueuedExpenseDraft(state domain.TelegramChatState, draft *ParsedExpense) domain.TelegramChatState {
	if draft.TemplateKey == "" {
		draft.TemplateKey = "telegram-template:" + rand.Text()
	}
	draft.PreviewID = rand.Text()[:16]
	draft.AnalyticsID = expenseFlow(*draft, 0)
	draft.PromptMessageID = 0
	raw, _ := json.Marshal(*draft)
	next := state.WithoutDraft()
	next.Mode = domain.ChatModeConfirmTemplate
	next.DraftJSON = string(raw)
	return next
}

func expenseDraftComment(place, comment string) string {
	place, comment = strings.TrimSpace(place), strings.TrimSpace(comment)
	if place == "" {
		return comment
	}
	if comment == "" {
		return place
	}
	if strings.Contains(strings.ToLower(comment), strings.ToLower(place)) {
		return comment
	}
	combined := place + " · " + comment
	if runes := []rune(combined); len(runes) > 500 {
		combined = string(runes[:500])
	}
	return combined
}

func telegramExpenseDraft(date string, draft ParsedExpense, hasReceipt bool) expenses.Draft {
	return expenses.Draft{DefaultDate: date, Apply: func(expense *domain.Expense) error {
		expense.Category, expense.Amount = draft.Category, draft.Amount
		expense.Comment = expenseDraftComment(draft.Place, draft.Comment)
		expense.LitersML, expense.OdometerKm = draft.LitersML, draft.OdometerKm
		if draft.BankNotice {
			expense.IsFullTank = draft.FullTank
			expense.Source = domain.Notice
		}
		if draft.Source == domain.QR && draft.Category == domain.Fuel {
			if draft.FullTank {
				expense.IsFullTank, expense.TankStatus = true, domain.TankFull
			} else {
				expense.IsFullTank, expense.TankStatus = false, domain.TankUnknown
			}
		}
		if draft.Source == domain.Voice {
			expense.Source = domain.Voice
			if draft.Category == domain.Fuel {
				expense.IsFullTank, expense.TankStatus = draft.FullTank, domain.TankPartial
				if draft.FullTank {
					expense.TankStatus = domain.TankFull
				}
			}
		}

		if draft.Source == domain.QR {
			expense.Source = domain.QR
		} else if hasReceipt {
			expense.Source = domain.Photo
		}
		return domain.PrepareExpense(expense)
	}}
}

func pendingAttachment(state domain.TelegramChatState) domain.Attachment {
	return domain.Attachment{
		FilePath:     *state.PendingFilePath,
		OriginalName: derefStr(state.PendingFileName, "receipt.jpg"),
		ContentType:  derefStr(state.PendingContentType, "image/jpeg"),
		SizeBytes:    derefInt64(state.PendingSizeBytes, 1),
	}
}

func (s *chatSession) attachPendingFile(ctx context.Context, state domain.TelegramChatState, target string, id int64, promptID int) {
	file := pendingAttachment(state)
	var exp domain.Expense
	var logItem domain.ServiceLog
	var err error
	if target == "exp" {
		file.ExpenseID = &id
		exp, err = s.finance.ExpenseByID(ctx, id)
	} else {
		file.ServiceLogID = &id
		logItem, err = s.service.ServiceLogByID(ctx, id)
	}
	if err != nil {
		s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Запись не найдена. Выберите другую или создайте расход."})
		return
	}
	att, err := s.telegram.AttachTelegramFile(ctx, state, file)
	if err != nil {
		if s.replyMediaQuota(ctx, err) {
			return
		}
		slog.Error("attach telegram file", "error", err)
		s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось прикрепить файл. Попробуйте ещё раз."})
		return
	}
	msg := OutgoingMessage{
		HTML: true,
		Buttons: [][]InlineButton{
			{{Text: "Отменить прикрепление", CallbackData: fmt.Sprintf("undo:att:%d", att.ID)}},
		},
	}
	if target == "exp" {
		msg.Text = "✅ <b>Чек прикреплён к расходу</b>\n" +
			quoteBlock(domain.CategoryLabelRU(exp.Category)+" · <b>"+s.formatAmount(exp.Amount)+"</b>")
		s.addExpenseLink(&msg, exp.ID)
	} else {
		msg.Text = "✅ <b>Файл прикреплён к работе</b>\n" +
			quoteBlock("<b>"+escapeHTML(logItem.Title)+"</b> · "+dateLabel(logItem.DoneDate))
	}
	if len(s.cars) > 1 {
		msg.Text += "\n<i>" + escapeHTML(s.active.Name) + "</i>"
	}
	s.publish(ctx, state.ChatID, promptID, msg)
}

func (s *chatSession) replyMediaQuota(ctx context.Context, err error) bool {
	if !errors.Is(err, store.ErrMediaQuotaExceeded) {
		return false
	}
	s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Достигнут лимит хранилища для этого автомобиля. Удалите лишние файлы в гараже и попробуйте снова."})
	return true
}

func (s *chatSession) cancelPending(ctx context.Context, chatID int64, messageID, promptID int) {
	state := s.state
	if state.Mode == domain.ChatModeIdle {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Черновик</b>\n<i>Открытых черновиков нет. Чтобы отменить сохранённую запись, нажмите /undo.</i>"})
		return
	}
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)
	if promptID == 0 {
		promptID = draft.PromptMessageID
	}
	idle := state.WithoutDraft()
	if err := s.intake.SaveTelegramDraft(ctx, idle, messageID); err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("cancel telegram draft", "error", err)
			s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось закрыть черновик. Попробуйте ещё раз."})
		}
		return
	}
	if state.PendingFilePath != nil && *state.PendingFilePath != "" {
		s.removeFile(*state.PendingFilePath)
	}
	if draft.AnalyticsID != "" {
		s.trackRetention(ctx, store.RetentionExpenseCancelled, draft.AnalyticsID, "")
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Черновик закрыт</b>\n<i>Ничего не записал.</i>"})
}

func (s *chatSession) undoLast(ctx context.Context, chatID int64) {
	state := s.state
	msg := OutgoingMessage{HTML: true}
	var button InlineButton
	switch {
	case state.LastIntakeBatchID != nil:
		msg.Text = "📄 <b>Отменить последнюю запись?</b>\n" +
			quoteBlock("Удалю данные и файлы из этого сообщения. Если менялись сроки ТО или пробег, пересчитаю их.")
		button = InlineButton{Text: "Отменить запись", Style: "danger", CallbackData: fmt.Sprintf("undo:intake:%d", *state.LastIntakeBatchID)}
	case state.LastAttachmentID != nil:
		att, err := s.telegram.Attachment(ctx, *state.LastAttachmentID)
		if err != nil {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Вложение недоступно."})
			return
		}
		msg.Text = "📄 <b>Удалить прикреплённый файл?</b>\n" + quoteBlock(escapeHTML(att.OriginalName))
		button = InlineButton{Text: "Удалить файл", Style: "danger", CallbackData: fmt.Sprintf("undo:att:%d", att.ID)}
	case state.LastExpenseID != nil:
		exp, err := s.finance.ExpenseByID(ctx, *state.LastExpenseID)
		if err != nil {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Расход недоступен."})
			return
		}
		msg.Text = "📄 <b>Отменить расход?</b>\n" +
			quoteBlock(domain.CategoryLabelRU(exp.Category)+" · <b>"+s.formatAmount(exp.Amount)+"</b> · "+expenseDateLabel(exp))
		button = InlineButton{Text: "Удалить расход", Style: "danger", CallbackData: fmt.Sprintf("undo:exp:%d", exp.ID)}
	default:
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Нет последней записи для отмены.</i>"})
		return
	}
	msg.Buttons = [][]InlineButton{{{Text: "Оставить", CallbackData: "undo:keep"}, button}}
	s.reply(ctx, chatID, msg)
}

func undoConflictMessage(err error) string {
	switch {
	case errors.Is(err, store.ErrRecordForbidden):
		return "Отмена затронет записи другого участника гаража. Попросите владельца проверить связи в приложении."
	case errors.Is(err, store.ErrWorkOrderConflict):
		return "Визит уже подтверждён в приложении. Чтобы изменить записи, откройте журнал расходов."
	case errors.Is(err, store.ErrTelegramProjectLinked):
		return "Расход связан с проектом дооснащения. Чтобы отменить запись, сначала отвяжите расход в проекте."
	}
	return ""
}

func (s *chatSession) undoIntakeByID(ctx context.Context, chatID, batchID int64, promptID int) {
	result, err := s.intake.UndoTelegramIntake(ctx, chatID, batchID)
	if !s.finishRecordUndo(ctx, chatID, promptID, result.DeletedFiles, err, "undo telegram intake", "Запись уже была отменена.") {
		return
	}
	if s.state.LastIntakeBatchID != nil && *s.state.LastIntakeBatchID == batchID {
		s.state.LastIntakeBatchID = nil
		s.state.LastExpenseID = nil
		s.state.LastAttachmentID = nil
	}
	text := "✅ <b>Запись отменена</b>"
	if len(result.RestoredMaintenance) > 0 {
		text += "\n<i>Восстановил прежние сроки ТО.</i>"
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{Text: text, HTML: true})
}

func (s *chatSession) undoExpenseByID(ctx context.Context, chatID, expenseID int64, promptID int) {
	paths, err := s.finance.DeleteTelegramExpense(ctx, chatID, expenseID)
	if !s.finishRecordUndo(ctx, chatID, promptID, paths, err, "undo expense from telegram", "Запись уже была удалена.") {
		return
	}
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Запись отменена</b>"})
}

func (s *chatSession) finishRecordUndo(ctx context.Context, chatID int64, promptID int, paths []string, err error, logMessage, missingMessage string) bool {
	if message := undoConflictMessage(err); message != "" {
		s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "<i>" + escapeHTML(message) + "</i>"})
		return false
	}
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>" + escapeHTML(missingMessage) + "</i>"})
		return false
	}
	if err != nil {
		slog.Error(logMessage, "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Не удалось отменить запись. Попробуйте ещё раз через /undo или удалите её в гараже.</i>"})
		return false
	}
	for _, p := range paths {
		s.removeFile(p)
	}
	return true
}

func (s *chatSession) undoAttachmentByID(ctx context.Context, chatID, attID int64, promptID int) {
	filePath, err := s.telegram.DeleteTelegramAttachment(ctx, chatID, attID)
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Вложение уже удалено.</i>"})
		return
	}
	if err != nil {
		slog.Error("undo attachment from telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "<i>Не удалось удалить файл. Попробуйте ещё раз или удалите его в гараже.</i>"})
		return
	}
	s.removeFile(filePath)
	s.publish(ctx, chatID, promptID, OutgoingMessage{HTML: true, Text: "✅ <b>Вложение удалено</b>"})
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

func categoryButtons(prefix string) [][]InlineButton {
	return [][]InlineButton{
		{
			{Text: "Топливо", CallbackData: prefix + "fuel"},
			{Text: "Сервис", CallbackData: prefix + "service"},
			{Text: "Мойка", CallbackData: prefix + "wash"},
		},
		{
			{Text: "Парковка", CallbackData: prefix + "parking"},
			{Text: "Страховка", CallbackData: prefix + "insurance"},
			{Text: "Шины", CallbackData: prefix + "tires"},
		},
		{
			{Text: "Другое", CallbackData: prefix + "other"},
		},
	}
}

func (s *chatSession) sendTemplatePicker(ctx context.Context, chatID int64) {
	if !s.allowRubleInput(ctx) {
		return
	}
	templates, err := s.finance.Templates(ctx)
	if err != nil {
		slog.Error("load templates for telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{HTML: true, Text: "📄 <b>Шаблоны</b>\n<i>Не удалось загрузить шаблоны. Попробуйте ещё раз.</i>"})
		return
	}
	if len(templates) == 0 {
		buttons := [][]InlineButton{{{Text: "Добавить расход", CallbackData: "entry:add"}}}
		if link := s.appLink("", ""); link != "" {
			buttons[0] = append(buttons[0], appButton("Открыть гараж", link, ""))
		}
		s.reply(ctx, chatID, OutgoingMessage{
			HTML:    true,
			Text:    "📄 <b>Шаблоны</b>\n<i>Шаблонов пока нет. Для регулярных трат создайте шаблон в гараже. Разовый расход можно записать здесь.</i>",
			Buttons: buttons,
		})
		return
	}

	if len(templates) > 12 {
		templates = templates[:12]
	}
	buttons := make([][]InlineButton, 0, len(templates)+1)
	for _, t := range templates {
		label := fmt.Sprintf("%s · %s", domain.CategoryLabelRU(t.Category), truncateRunes(t.Name, 32))
		if t.Amount != nil {
			label = fmt.Sprintf("%s · %s", label, s.formatAmount(*t.Amount))
		}
		buttons = append(buttons, []InlineButton{{
			Text:         label,
			CallbackData: fmt.Sprintf("tpl:pick:%d", t.ID),
		}})
	}
	buttons = append(buttons, []InlineButton{{Text: "Закрыть", CallbackData: "tpl:close"}})
	s.reply(ctx, chatID, OutgoingMessage{
		HTML:    true,
		Text:    "📄 <b>Шаблоны</b>\n<i>Выберите шаблон. Перед сохранением можно изменить сумму и дату.</i>",
		Buttons: buttons,
	})
}

func (s *chatSession) pickTemplate(ctx context.Context, chatID, templateID int64) {
	if !s.allowRubleInput(ctx) {
		return
	}
	if s.state.Mode == domain.ChatModeConfirmTemplate {
		var draft ParsedExpense
		if json.Unmarshal([]byte(s.state.DraftJSON), &draft) == nil && (draft.BankNotice || len(draft.ReceiptItems) > 0) {
			s.reply(ctx, chatID, OutgoingMessage{Text: "Сначала сохраните или закройте черновик через /cancel."})
			return
		}
	}
	tpl, err := s.finance.TemplateByID(ctx, templateID)
	if errors.Is(err, store.ErrNotFound) {
		s.reply(ctx, chatID, OutgoingMessage{Text: "Шаблон не найден. Откройте /templates для актуального списка."})
		return
	}
	if err != nil {
		slog.Error("load template for telegram", "error", err)
		s.reply(ctx, chatID, OutgoingMessage{Text: "Не удалось открыть шаблон. Попробуйте ещё раз."})
		return
	}

	state := s.state
	tplID := tpl.ID
	var amount domain.Kopecks
	if tpl.Amount != nil {
		amount = *tpl.Amount
	}
	draft := ParsedExpense{
		Category:     tpl.Category,
		Amount:       amount,
		LitersML:     tpl.LitersML,
		Date:         s.clock().Format(time.DateOnly),
		Comment:      tpl.Comment,
		TemplateID:   &tplID,
		TemplateName: tpl.Name,
	}
	if state.PendingFilePath != nil {
		var receiptDraft ParsedExpense
		if json.Unmarshal([]byte(state.DraftJSON), &receiptDraft) == nil && receiptDraft.TemplateID == nil {
			draft = ApplyTemplateEdit(draft, receiptDraft)
		}
	}
	s.publishExpensePreview(ctx, state, draft, "", 0)
}

func (s *chatSession) handlePreviewCallback(ctx context.Context, chatID int64, cb *models.CallbackQuery) {
	if !s.allowRubleCallback(ctx, cb.ID) {
		return
	}
	previewID, action, valid := strings.Cut(strings.TrimPrefix(cb.Data, "tpl:"), ":")
	state := s.state
	var draft ParsedExpense
	if !valid || previewID == "" || state.Mode != domain.ChatModeConfirmTemplate ||
		json.Unmarshal([]byte(state.DraftJSON), &draft) != nil || draft.PreviewID != previewID {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Предпросмотр устарел. Откройте последний черновик.")
		return
	}
	draft.PromptMessageID = cb.Message.Message.ID
	switch {
	case action == "split" && len(draft.ReceiptItems) > 0 && state.PendingFilePath != nil:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Сохраняем покупки")
		file := pendingAttachment(state)
		s.saveIntake(ctx, chatID, 0, domain.IntakeData{
			Amount: draft.Amount, Date: draft.Date, Source: draft.Source,
			OdometerKm: draft.OdometerKm, ReceiptItems: draft.ReceiptItems,
		}, &file)
	case draft.DuplicateID != 0 && strings.HasPrefix(action, "exp:"):
		id, multiple, err := s.matchingExpense(ctx, draft.Date, draft.Amount)
		if err != nil || multiple || id != draft.DuplicateID || action != "exp:"+strconv.FormatInt(id, 10) {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Записи изменились. Проверьте чек.")
			s.publishExpensePreview(ctx, state, draft, "", 0)
			return
		}
		s.handleAttachmentCallback(ctx, cb, state, action)
	case len(draft.ReceiptItems) > 0 && action != "cancel" && action != "preview":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Выберите действие с чеком.")
	case action == "tank" && (draft.BankNotice || draft.Source == domain.QR) && draft.Category == domain.Fuel:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		draft.FullTank = !draft.FullTank
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case action == "save" && draft.DuplicateID == 0, action == "duplicate" && draft.DuplicateID != 0:
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Сохраняем")
		s.saveDraft(ctx, state, draft, 0)
	case action == "cancel":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Отменено")
		s.cancelPending(ctx, chatID, 0, draft.PromptMessageID)
	case action == "categories":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Выберите категорию")
		draft.PreviewID = rand.Text()[:16]
		if !s.savePreview(ctx, &state, &draft, 0) {
			return
		}
		prefix := "tpl:" + draft.PreviewID + ":"
		buttons := categoryButtons(prefix + "cat:")
		buttons = append(buttons, []InlineButton{{Text: "К черновику", CallbackData: prefix + "preview"}})
		s.publishPreview(ctx, state, draft, OutgoingMessage{
			HTML: true, Text: "<b>Изменить расход</b>\nВыберите категорию или напишите новую сумму.", Buttons: buttons,
		})
	case action == "preview":
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "")
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case strings.HasPrefix(action, "cat:"):
		category := domain.Category(strings.TrimPrefix(action, "cat:"))
		if !category.Valid() {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, "Неизвестная категория")
			return
		}
		_ = s.messenger.AnswerCallback(ctx, cb.ID, domain.CategoryLabelRU(category))
		draft.Category = category
		s.publishExpensePreview(ctx, state, draft, "", 0)
	case draft.TemplateID == nil && (strings.HasPrefix(action, "exp:") || strings.HasPrefix(action, "log:")):
		s.handleAttachmentCallback(ctx, cb, state, action)
	}
}

func (s *chatSession) confirmPreview(ctx context.Context, messageID int) {
	state := s.state
	var draft ParsedExpense
	_ = json.Unmarshal([]byte(state.DraftJSON), &draft)

	if draft.DuplicateID != 0 || len(draft.ReceiptItems) > 0 {
		s.publishExpensePreview(ctx, state, draft, "", messageID)
		return
	}
	if draft.Amount > 0 && draft.Category.Valid() {
		s.saveDraft(ctx, state, draft, messageID)
		return
	}
	notice := "Сначала укажите сумму расхода в рублях."
	if draft.Amount > 0 {
		notice = "Сначала выберите категорию."
	}
	s.publishExpensePreview(ctx, state, draft, notice, messageID)
}

func (s *chatSession) publishExpensePreview(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, notice string, messageID int) bool {
	return s.publishExpensePreviewWithReceiptAI(ctx, state, draft, notice, messageID, "", false)
}

func (s *chatSession) publishExpensePreviewWithReceiptAI(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, notice string, messageID int, receiptOCR string, useVision bool) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	if draft.BankNotice && draft.Category != domain.Fuel {
		draft.FullTank = false
		draft.LitersML = nil
	}
	if draft.BankNotice || state.PendingFilePath != nil {
		id, multiple, err := s.matchingExpense(ctx, draft.Date, draft.Amount)
		if err != nil {
			return false
		}
		draft.DuplicateID, draft.MultipleMatches = id, multiple
	}
	if draft.TemplateKey == "" {
		draft.TemplateKey = "telegram-template:" + rand.Text()
	}
	draft.PreviewID = rand.Text()[:16]
	state.Mode = domain.ChatModeConfirmTemplate
	if !s.savePreview(ctx, &state, &draft, messageID) {
		return false
	}
	msg := s.expensePreview(ctx, state, draft, notice)
	if receiptOCR != "" || useVision {
		if row := s.ocrAIButton(refineWithAI, pendingOCRAI{action: receiptAI, text: receiptOCR, useVision: useVision, previewID: draft.PreviewID}); row != nil {
			if useVision {
				msg.Text += "\nНажатием кнопки вы отправите фото чека без EXIF провайдеру ИИ."
			} else {
				msg.Text += "\nНажатием кнопки вы отправите распознанный текст чека провайдеру ИИ."
			}
			msg.Buttons = append(msg.Buttons, row)
		}
	}
	s.publishPreview(ctx, state, draft, msg)
	return true
}

func (s *chatSession) savePreview(ctx context.Context, state *domain.TelegramChatState, draft *ParsedExpense, messageID int) bool {
	if !s.allowRubleInput(ctx) {
		return false
	}
	draft.AnalyticsID = expenseFlow(*draft, messageID)
	raw, _ := json.Marshal(draft)
	state.DraftJSON = string(raw)
	if err := s.intake.SaveTelegramDraft(ctx, *state, messageID); err != nil {
		if !errors.Is(err, store.ErrTelegramMessageProcessed) {
			slog.Error("save telegram preview", "error", err)
			s.reply(ctx, state.ChatID, OutgoingMessage{Text: "Не удалось обновить черновик. Попробуйте ещё раз."})
		}
		return false
	}
	s.trackRetention(ctx, store.RetentionExpenseStarted, draft.AnalyticsID, "")
	return true
}

func (s *chatSession) publishPreview(ctx context.Context, state domain.TelegramChatState, draft ParsedExpense, msg OutgoingMessage) {
	messageID := s.publish(ctx, state.ChatID, draft.PromptMessageID, msg)
	if messageID <= 0 {
		return
	}
	s.trackRetention(ctx, store.RetentionExpenseDraftShown, draft.AnalyticsID, "")
	if messageID != draft.PromptMessageID {
		draft.PromptMessageID = messageID
		raw, _ := json.Marshal(draft)
		state.DraftJSON = string(raw)
		if err := s.intake.SaveTelegramDraft(ctx, state, 0); err != nil {
			slog.Error("save telegram card ID", "error", err)
		}
	}
}

func cleanFileName(name, ct string) string {
	base := filepath.Base(strings.TrimSpace(name))
	if base == "" || base == "." || base == "/" {
		return "receipt" + uploads.ExtensionForContentType(ct)
	}
	return base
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
