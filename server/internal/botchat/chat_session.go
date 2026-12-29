package botchat

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

type chatLocks struct {
	mu    sync.Mutex
	chats map[int64]*chatLock
}

type chatLock struct {
	mu   sync.Mutex
	refs int
}

func (l *chatLocks) lock(chatID int64) func() {
	l.mu.Lock()
	if l.chats == nil {
		l.chats = make(map[int64]*chatLock)
	}
	entry := l.chats[chatID]
	if entry == nil {
		entry = &chatLock{}
		l.chats[chatID] = entry
	}
	entry.refs++
	l.mu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		l.mu.Lock()
		defer l.mu.Unlock()
		entry.refs--
		if entry.refs == 0 {
			delete(l.chats, chatID)
		}
	}
}

type chatSession struct {
	*Service
	user     domain.User
	readOnly bool // Permission on the selected car, including its owner for family editors.
	state    domain.TelegramChatState
	allCars  []domain.CarOption
	cars     []domain.CarOption // active cars available to the verified sender
	active   domain.CarOption
	parking  botchatParkingRepo
	finance  botchatFinanceRepo
	service  botchatServiceRepo
	intake   botchatIntakeRepo
	telegram botchatTelegramRepo
}

func (s *Service) HandleUpdate(ctx context.Context, update *models.Update) {
	if s == nil || s.messenger == nil || update == nil {
		return
	}
	if update.ChatMember != nil && s.access != nil {
		member := &update.ChatMember.NewChatMember
		if err := s.access.ApplyChatMember(ctx, update.ChatMember.Chat.ID, access.MemberTelegramID(member), access.MemberAllowed(member)); err != nil {
			slog.Error("update club membership", "error", err)
		}
	}
	msg := update.Message
	var sender *models.User
	if cb := update.CallbackQuery; cb != nil {
		msg, sender = cb.Message.Message, &cb.From
	} else if msg != nil {
		sender = msg.From
	}
	if msg == nil || sender == nil || sender.IsBot || sender.ID <= 0 ||
		msg.Chat.Type != models.ChatTypePrivate || msg.Chat.ID != sender.ID {
		return
	}

	unlock := s.locks.lock(msg.Chat.ID)
	defer unlock()

	var code string
	var familyInvite, login bool
	if update.CallbackQuery == nil {
		command, args := splitCommand(strings.TrimSpace(msg.Text))
		if command == "/"+commandStart {
			login = true
			if payload, ok := strings.CutPrefix(args, "fam_"); ok {
				code = payload
				familyInvite = true
			} else if s.invites != nil {
				if payload, ok := strings.CutPrefix(args, "inv_"); ok {
					code = payload
				}
			}
		}
	}
	session, err := s.openChat(ctx, *sender, code, login)
	if err != nil {
		text := "Не удалось открыть гараж. Попробуйте ещё раз."
		switch {
		case errors.Is(err, access.ErrAccessRequired):
			text = accessRequiredText
		case errors.Is(err, store.ErrBetaClosed):
			text = store.BetaClosedMessage
		case errors.Is(err, access.ErrMembershipUnavailable):
			text = "Не удалось проверить подписку. Попробуйте ещё раз через минуту."
		case errors.Is(err, store.ErrInviteInvalid):
			text = "Приглашение недействительно или уже использовано. Попросите новую ссылку."
		default:
			slog.Error("open telegram garage", "error", err)
		}
		if cb := update.CallbackQuery; cb != nil {
			_ = s.messenger.AnswerCallback(ctx, cb.ID, truncateRunes(text, 200))
		} else if _, sendErr := s.messenger.Send(ctx, msg.Chat.ID, OutgoingMessage{Text: text}.withSupport(s.supportURL)); sendErr != nil {
			slog.Error("send telegram garage error", "error", sendErr)
		}
		return
	}
	ctx = store.WithActor(ctx, session.user.ID)
	ctx = store.WithAnalyticsSource(ctx, "telegram")
	now := time.Now()
	if err := s.store.RecordAnalyticsActivity(ctx, session.user.ID, now); err != nil {
		slog.Error("record telegram analytics activity", "error", err)
	}
	s.store.RecordRetentionInteraction(ctx, session.user.ID, 0, store.RetentionSessionActive, "", "", now)
	session.readOnly = !session.carWritable(ctx)
	session.configureChat(ctx)
	if code != "" {
		session.sendInvited(ctx, familyInvite)
		return
	}
	if update.CallbackQuery != nil {
		session.handleCallback(ctx, update.CallbackQuery)
	} else {
		session.handleMessage(ctx, msg)
	}
}

func (s *Service) openChat(ctx context.Context, sender models.User, code string, login bool) (*chatSession, error) {
	name := strings.TrimSpace(sender.FirstName + " " + sender.LastName)
	var user domain.User
	var err error
	switch {
	case s.access != nil && login && code == "":
		user, err = s.access.AdmitLogin(ctx, sender.ID, name)
	case s.access != nil:
		user, err = s.access.Admit(ctx, sender.ID, name, code, false)
	case s.invites != nil:
		user, err = s.store.AdmitTelegramUser(ctx, sender.ID, name, code)
	default:
		user, err = s.store.EnsureUserWithDefaultCar(ctx, sender.ID, name)
	}
	if err != nil {
		return nil, err
	}
	state, err := s.store.TelegramState(ctx, sender.ID)
	if err != nil {
		return nil, err
	}
	cars, err := s.store.Cars(ctx, user.ID)
	if err != nil {
		return nil, err
	}
	session := &chatSession{Service: s, user: user, state: state, allCars: cars}
	for _, car := range cars {
		if car.ArchivedAt == nil {
			session.cars = append(session.cars, car)
		}
	}

	selected := session.activeCar(state.ActiveCarID)
	switch {
	case state.UserID == 0:
		session.state = domain.TelegramChatState{UserID: user.ID, ChatID: sender.ID}.WithoutDraft()
		if len(session.cars) > 0 {
			session.state.ActiveCarID = session.cars[0].ID
			session.state.UserID = stateOwner(user.ID, session.cars[0])
		}
		if err := s.store.SaveTelegramState(ctx, session.state); err != nil {
			return nil, err
		}
	case state.UserID != stateOwner(user.ID, selected) ||
		selected.ID == 0 && (state.ActiveCarID != 0 || state.Mode != domain.ChatModeIdle || state.LastExpenseID != nil || state.LastAttachmentID != nil || state.LastIntakeBatchID != nil):
		if err := session.changeCar(ctx, 0); err != nil {
			return nil, err
		}
	}
	if car := session.activeCar(session.state.ActiveCarID); car.ID != 0 {
		session.useCar(car)
	}
	return session, nil
}

// Keep digital checkout outside Telegram. Existing subscribers can retry
// immediately even when new subscriptions are unavailable on the website.
const (
	accessRequiredText = "Войти можно по приглашению или по подписке. Если подписка уже есть, отправьте /start с того же аккаунта Telegram, чтобы проверить доступ."
	readOnlyText       = "Гараж открыт только для просмотра и экспорта. Если вы уже продлили подписку, отправьте /start с того же аккаунта Telegram, чтобы проверить доступ."
)

func (s *chatSession) activeCar(id domain.CarID) domain.CarOption {
	for _, car := range s.cars {
		if car.ID == id {
			return car
		}
	}
	return domain.CarOption{}
}

func stateOwner(actor domain.UserID, car domain.CarOption) domain.UserID {
	if (car.AccessRole == domain.RoleEditor || car.AccessRole == domain.RoleViewer) && car.OwnerUserID != 0 {
		return car.OwnerUserID
	}
	if actor == 0 {
		return car.OwnerUserID
	}
	return actor
}

func (s *chatSession) carWritable(ctx context.Context) bool {
	if s.active.AccessRole == domain.RoleViewer {
		return false
	}
	if s.access == nil {
		return true
	}
	if s.active.ID == 0 {
		return s.user.Access.AllowsWrite()
	}
	if s.active.AccessRole == domain.RoleEditor {
		if err := s.access.EnsureFresh(ctx, s.active.OwnerUserID); err != nil {
			return false
		}
	}
	_, err := s.store.AuthorizeCar(ctx, s.user.ID, s.active.ID, store.PermRecord)
	return err == nil
}

func (s *chatSession) readOnlyNotice() string {
	if s.active.AccessRole == domain.RoleViewer {
		return "У вас доступ только для просмотра этого автомобиля."
	}
	if s.active.AccessRole == domain.RoleEditor {
		return "Машина доступна только для просмотра. Чтобы снова вносить записи, попросите владельца проверить подписку."
	}
	return readOnlyText
}

func (s *chatSession) useCar(car domain.CarOption) {
	scope := domain.CarScope{UserID: stateOwner(s.user.ID, car), CarID: car.ID}
	if scope.UserID != s.user.ID {
		scope.ActorID = s.user.ID
		scope.Role = string(car.AccessRole)
		scope.OwnerName = car.OwnerDisplayName
		scope.WritesAllowed = car.WritesAllowed
	}
	s.bindCar(car, scope)
}

func (s *chatSession) bindCar(car domain.CarOption, scope domain.CarScope) {
	repo := s.forCar(scope)
	s.active = car
	s.parking = repo
	s.finance = repo
	s.service = repo
	s.intake = repo
	s.telegram = repo
}

func (s *chatSession) changeCar(ctx context.Context, id domain.CarID) error {
	previous := s.state
	s.state = previous.WithoutDraft()
	s.state.ActiveCarID = id
	s.state.UserID = stateOwner(s.user.ID, s.activeCar(id))
	s.state.LastExpenseID = nil
	s.state.LastAttachmentID = nil
	s.state.LastIntakeBatchID = nil
	if err := s.store.SaveTelegramState(ctx, s.state); err != nil {
		s.state = previous
		return err
	}
	if previous.PendingFilePath != nil && previous.ActiveCarID != 0 {
		prior := *s
		prior.active.ID = previous.ActiveCarID
		prior.removeFile(*previous.PendingFilePath)
	}
	return nil
}

func (s *chatSession) requireCar(ctx context.Context, messageID int) bool {
	if s.parking != nil {
		return true
	}
	if err := s.store.SkipTelegramMessage(ctx, s.state.ChatID, messageID); err != nil {
		slog.Warn("record telegram message without a selected car", "error", err)
	}
	s.sendCarPicker(ctx)
	return false
}

func (s *chatSession) sendCarPicker(ctx context.Context) {
	msg := OutgoingMessage{HTML: true, Text: "🚘 <b>Выберите машину</b>\n<i>Записи в Telegram относятся к выбранной машине.</i>"}
	switch {
	case len(s.cars) == 0:
		msg.Text = "🚘 <b>Машины</b>\n" + quoteBlock("Нет активных машин. Добавьте или восстановите машину в гараже.")
		if link := s.appLink("", ""); link != "" {
			msg.Buttons = [][]InlineButton{{appButton("Открыть гараж", link, "primary")}}
		}
	case len(s.cars) == 1 && s.parking != nil:
		msg.Text = "🚘 <b>Машина выбрана</b>\n" + quoteBlock("Активная машина: <b>"+escapeHTML(s.active.Name)+"</b>")
	default:
		for _, car := range s.cars {
			name := car.Name
			if car.AccessRole == domain.RoleEditor && car.OwnerDisplayName != "" {
				name = car.Name + " · " + car.OwnerDisplayName
			}
			label := truncateRunes(name, 48)
			if car.ID == s.active.ID {
				label = "✓ " + label
			}
			msg.Buttons = append(msg.Buttons, []InlineButton{{
				Text: label, CallbackData: fmt.Sprintf("car:pick:%d", car.ID),
			}})
		}
	}
	if s.parking == nil {
		msg = msg.withSupport(s.supportURL)
	}
	s.reply(ctx, s.state.ChatID, msg)
}

func (s *chatSession) selectCar(ctx context.Context, cb *models.CallbackQuery, value string) {
	id, err := strconv.ParseInt(value, 10, 64)
	car := s.activeCar(domain.CarID(id))
	if err != nil || car.ID == 0 {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина недоступна. Откройте /cars.")
		return
	}
	if car.ID == s.active.ID {
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Эта машина уже выбрана.")
		return
	}
	pending := s.state.Mode != domain.ChatModeIdle
	if err := s.changeCar(ctx, car.ID); err != nil {
		slog.Error("select telegram car", "error", err)
		_ = s.messenger.AnswerCallback(ctx, cb.ID, "Не удалось выбрать машину. Попробуйте ещё раз.")
		return
	}
	s.useCar(car)
	_ = s.messenger.AnswerCallback(ctx, cb.ID, "Машина выбрана.")
	text := "🚘 <b>Машина выбрана</b>\n" + quoteBlock("Активная машина: <b>"+escapeHTML(s.active.Name)+"</b>")
	if pending {
		text += "\n<i>Черновик для предыдущей машины закрыт.</i>"
	}
	s.publish(ctx, s.state.ChatID, cb.Message.Message.ID, OutgoingMessage{HTML: true, Text: text})
}

func callbackCarKey(id domain.CarID) string {
	return "c" + strconv.FormatInt(int64(id), 36)
}

func (s *chatSession) uploadNamespace() string {
	return filepath.Join("users", strconv.FormatInt(int64(s.state.UserID), 10), "cars", strconv.FormatInt(int64(s.active.ID), 10))
}

func matchCarPrefix(cars []domain.CarOption, text string) (domain.CarOption, string, bool) {
	var match domain.CarOption
	var rest string
	longest := 0
	for i, ch := range text {
		if !unicode.IsSpace(ch) {
			continue
		}
		for _, car := range cars {
			if !strings.EqualFold(text[:i], car.Name) {
				continue
			}
			if i == longest {
				match = domain.CarOption{}
			} else {
				match, rest, longest = car, strings.TrimSpace(text[i:]), i
			}
		}
	}
	return match, rest, longest > 0
}

func (s *chatSession) handleAddressedEntry(ctx context.Context, car domain.CarOption, text string, messageID int) {
	if car.ID == 0 {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Есть несколько машин с таким названием. Выберите нужную через /cars."})
		return
	}
	if car.ArchivedAt != nil {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Машина в архиве. Восстановите её в гараже или выберите другую через /cars."})
		return
	}
	routed := *s
	routed.useCar(car)
	if car.ID != s.active.ID && !routed.carWritable(ctx) {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: routed.readOnlyNotice()})
		return
	}
	if end := strings.IndexFunc(text, unicode.IsSpace); end >= 0 && strings.EqualFold(text[:end], "пробег") {
		routed.handleOdometer(ctx, s.state.ChatID, strings.TrimSpace(text[end:]), messageID)
		return
	}
	if car.ID == s.active.ID {
		s.handleEntryText(ctx, text, messageID)
		return
	}
	if !routed.allowRubleInput(ctx) {
		return
	}
	if receipt := receipts.ExtractText(text, s.clock()); len(receipt.Items) > 0 || receipt.NeedsReview {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Чтобы разделить чек, выберите машину через /cars и пришлите покупки ещё раз."})
		return
	}
	draft := ParseQuickExpense(text, s.clock().Format(time.DateOnly))
	if draft.Amount <= 0 || !draft.Category.Valid() {
		s.reply(ctx, s.state.ChatID, OutgoingMessage{Text: "Укажите категорию и сумму, например «" + car.Name + " мойка 900», или выберите машину через /cars."})
		return
	}
	state := s.state.WithoutDraft()
	state.UserID = stateOwner(s.user.ID, car)
	routed.saveDraft(ctx, state, draft, messageID)
}
