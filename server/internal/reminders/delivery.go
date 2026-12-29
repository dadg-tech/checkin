package reminders

import (
	"context"
	"errors"
	"io"
	"net"
	"strconv"
	"strings"
	"time"

	app "checkin/server/internal/app/reminders"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

// Sender remains usable by clients which only support plain messages and links.
type maintenanceSender interface {
	SendMaintenanceReminder(context.Context, int64, string, string, domain.CarID, domain.MaintenanceItem, bool) (int64, error)
}

func (s *Service) CheckAndSend(ctx context.Context, scope domain.CarScope) (domain.ReminderCheckResult, error) {
	result, err := s.checkAndSend(ctx, scope, nil)
	if errors.Is(err, app.ErrBusy) {
		return result, nil
	}
	return result, err
}

func (s *Service) dispatch(ctx context.Context, chatID int64, msg deliveryMessage) (int64, error) {
	if sender, ok := s.sender.(richSender); ok {
		return sender.sendDelivery(ctx, chatID, msg)
	}
	return s.sender.SendReminder(ctx, chatID, plainText(msg.Text), msg.LinkURL)
}

func (s *Service) checkAndSend(ctx context.Context, scope domain.CarScope, weatherHours *Hours) (domain.ReminderCheckResult, error) {
	var result domain.ReminderCheckResult
	if !s.Available() {
		return result, ErrUnavailable
	}
	s.checkMu.Lock()
	defer s.checkMu.Unlock()

	repo := s.forCar(scope)
	sendHours := s.sendHours
	if weatherHours != nil {
		sendHours = *weatherHours
	}
	check := app.Check{
		Clock:        s.clock,
		InSendWindow: func(now time.Time) bool { return sendHours.wait(now) == 0 },
		CheckWeather: weatherHours != nil && s.weather != nil,
	}
	_, legacy := s.sender.(maintenanceSender)
	_, rich := s.sender.(richSender)
	sender := &deliverySender{Service: s, carID: scope.CarID}
	delivery := app.Delivery{
		Check: check, Scope: scope, Recipients: deliveryRecipients{s.store}, Sender: sender,
		Channels: s.readyChannels, PerItem: legacy && !rich, AssigneeUnavailable: telegramAssigneeUnavailable, WeatherTriggers: s.weatherTriggers, PilotAvailable: s.pilotAvailable,
	}
	return app.CheckReminders(ctx, repo, check, func(ctx context.Context, batch app.Candidates) (domain.ReminderCheckResult, error) {
		return app.DeliverCandidates(ctx, repo, delivery, batch)
	})
}

type deliveryRecipients struct{ StorePort }

func (r deliveryRecipients) RecordMaintenanceSent(ctx context.Context, userID domain.UserID, carID domain.CarID, ref, target string, messageID int64, now time.Time) {
	r.RecordRetentionNotificationSent(ctx, userID, carID, store.RetentionMaintenance, ref, target, messageID, now)
}

type deliverySender struct {
	*Service
	carID domain.CarID
}

func (s *deliverySender) Rejected(err error) bool {
	switch {
	case errors.Is(err, errChannelUncertain):
		return false
	case errors.Is(err, errChannelRejected), errors.Is(err, ErrChannelNotReady):
		return true
	default:
		return rejectedReminder(s.sender, err)
	}
}

func (s *deliverySender) Dispatch(ctx context.Context, m app.Message) (int64, error) {
	if m.Channel != "" && m.Channel != domain.ChannelTelegram {
		return 0, s.channels.send(ctx, m.User.ID, m.Channel, s.channelMessage(m), false, s.clock())
	}
	if len(m.Intents) == 1 && m.Intents[0].Item != nil {
		if sender, ok := s.sender.(maintenanceSender); ok {
			if _, rich := s.sender.(richSender); !rich {
				msg := s.maintenanceMessage(m, *m.Intents[0].Item)
				return sender.SendMaintenanceReminder(ctx, m.User.TelegramID, plainText(msg.Text), msg.LinkURL, s.carID, *m.Intents[0].Item, m.Organize)
			}
		}
	}
	return s.dispatch(ctx, m.User.TelegramID, s.render(m))
}

func (s *deliverySender) render(m app.Message) deliveryMessage {
	if len(m.Intents) > 1 {
		return s.digest(m)
	}
	n := m.Intents[0]
	car, user := m.Car, m.User
	var msg deliveryMessage
	switch {
	case n.Recurring != nil:
		msg = recurringTemplateMessage(car, *n.Recurring, s.pollingEnabled())
	case n.Warranty != nil:
		w := *n.Warranty
		msg = deliveryMessage{Text: warrantyText(car, w), HTML: true, Silent: true}
		if sender, ok := s.sender.(*TelegramSender); ok && !sender.pollingDisabled {
			prefix := "c" + strconv.FormatInt(int64(s.carID), 36) + ":"
			msg.Buttons = [][]models.InlineKeyboardButton{{
				{Text: "Всё ок", CallbackData: prefix + "warranty_ok:" + w.ID},
				{Text: "Записать симптом", CallbackData: prefix + "warranty_sym:" + w.ID},
			}}
			if w.AttachmentCount > 0 {
				msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{{Text: "Получить чек", CallbackData: prefix + "warranty:" + w.ID}})
			}
		}
	case n.Scheduled != nil:
		msg = deliveryMessage{Text: scheduledReminderText(car.Name, n.Scheduled.Title), HTML: true}
	case n.Weather != nil:
		msg = deliveryMessage{Text: combinedDigestText(car, []digestLine{weatherDigestLine(*n.Weather)}, false, ""), HTML: true, Silent: true}
		if s.pollingEnabled() {
			msg.Buttons = [][]models.InlineKeyboardButton{{weekSnoozeButton(s.carID)}}
		}
	case n.Item != nil:
		return s.maintenanceMessage(m, *n.Item)
	case n.Insurance != nil:
		daysLeft, _, _ := domain.InsuranceReminderWindow(m.Today, n.Insurance.EndDate)
		msg = deliveryMessage{Text: insuranceReminderText(car, *n.Insurance, daysLeft), HTML: true, Silent: daysLeft > 3}
		if s.pollingEnabled() {
			data := "c" + strconv.FormatInt(int64(s.carID), 36) + ":insurance:" + strconv.FormatInt(n.Insurance.ID, 10) + ":" + n.Insurance.EndDate
			msg.Buttons = [][]models.InlineKeyboardButton{
				{{Text: "Продлил", CallbackData: data}},
				{weekSnoozeButton(s.carID)},
			}
		}
	default:
		msg = deliveryMessage{
			Text:   staleMileageText(car.Name, s.mileagePrompt(car, user.ActiveCarCount)),
			HTML:   true,
			Silent: true,
		}
		if s.pollingEnabled() {
			msg.Buttons = [][]models.InlineKeyboardButton{{weekSnoozeButton(s.carID)}}
		}
	}
	return msg
}

func (s *deliverySender) maintenanceMessage(m app.Message, item domain.MaintenanceItem) deliveryMessage {
	car, user, today, ref := m.Car, m.User, m.Today, m.Reference
	askMileage := m.Intents[0].MileageFor != ""
	organize := m.Organize
	supply := ""
	if organize {
		supply = supplyHintHTML(m.Supplies)
	}
	mileageNote := ""
	if askMileage {
		mileageNote = s.mileagePrompt(car, user.ActiveCarCount)
	}
	link := s.link(s.carID, item.ID, ref)
	msg := deliveryMessage{
		Text:    maintenanceItemText(item, car, today, supply, mileageNote),
		HTML:    true,
		Silent:  !isUrgentMaintenance(item),
		LinkURL: link,
	}
	if organize {
		msg.LinkLabel = "Организовать ТО"
	}
	if s.pollingEnabled() && m.Intents[0].RecipientID == 0 {
		prefix := "c" + strconv.FormatInt(int64(s.carID), 36) + ":"
		msg.Buttons = [][]models.InlineKeyboardButton{
			{
				{Text: "Выполнено", CallbackData: prefix + domain.TaskCallback("done", item)},
				{Text: "Напомнить позже", CallbackData: prefix + domain.TaskCallback("later", item)},
			},
			{weekSnoozeButton(s.carID)},
		}
	}
	return msg
}

func weekSnoozeButton(carID domain.CarID) models.InlineKeyboardButton {
	return models.InlineKeyboardButton{
		Text:         "Напомнить через неделю",
		CallbackData: "c" + strconv.FormatInt(int64(carID), 36) + ":week",
	}
}

func (s *deliverySender) digest(m app.Message) deliveryMessage {
	maintenanceOnly := true
	var itemList []domain.MaintenanceItem
	var lines []digestLine
	anyUrgent := false
	mileageNote := ""
	for _, n := range m.Intents {
		switch {
		case n.Weather != nil:
			maintenanceOnly = false
			lines = append(lines, weatherDigestLine(*n.Weather))
		case n.Item != nil:
			itemList = append(itemList, *n.Item)
			anyUrgent = anyUrgent || isUrgentMaintenance(*n.Item)
			if n.MileageFor != "" {
				mileageNote = s.mileagePrompt(m.Car, m.User.ActiveCarCount)
			}
			lines = append(lines, maintenanceDigestLine(*n.Item, m.Car, m.Today))
		case n.Insurance != nil:
			maintenanceOnly = false
			daysLeft, _, _ := domain.InsuranceReminderWindow(m.Today, n.Insurance.EndDate)
			anyUrgent = anyUrgent || daysLeft <= 3
			lines = append(lines, insuranceDigestLine(*n.Insurance, daysLeft))
		default:
			maintenanceOnly = false
			lines = append(lines, mileageDigestLine(s.mileagePrompt(m.Car, m.User.ActiveCarCount)))
		}
	}
	msg := deliveryMessage{HTML: true, Silent: !anyUrgent}
	if maintenanceOnly {
		msg.Text = maintenanceDigestText(m.Car, itemList, m.Today, mileageNote)
	} else {
		msg.Text = combinedDigestText(m.Car, lines, anyUrgent, mileageNote)
	}
	if len(itemList) > 0 {
		msg.LinkURL = s.maintenanceListLink(s.carID, m.Reference)
		msg.LinkLabel = "Все дела"
	}
	if s.pollingEnabled() && m.Intents[0].RecipientID == 0 {
		msg.Buttons = [][]models.InlineKeyboardButton{
			{weekSnoozeButton(s.carID)},
			{{Text: "Уведомления", CallbackData: "notif:menu"}},
		}
	}

	return msg
}

func telegramAssigneeUnavailable(err error) bool {
	return errors.Is(err, bot.ErrorForbidden) || errors.Is(err, bot.ErrorNotFound) ||
		(errors.Is(err, bot.ErrorBadRequest) && strings.Contains(strings.ToLower(err.Error()), "chat not found"))
}

var errMissingMessageID = app.ErrMissingMessageID

// Only explicit Bot API refusals prove non-delivery. Other Sender
// implementations signal refusal with a plain error and zero ID.
func rejectedReminder(sender Sender, err error) bool {
	var op *net.OpError
	if errors.As(err, &op) && op.Op == "dial" {
		return true
	}
	var network net.Error
	if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, errMissingMessageID) || errors.As(err, &network) {
		return false
	}
	if _, ok := sender.(*TelegramSender); !ok {
		return true
	}
	var flood *bot.TooManyRequestsError
	var migrate *bot.MigrateError
	return errors.As(err, &flood) || errors.As(err, &migrate) || errors.Is(err, bot.ErrorBadRequest) || errors.Is(err, bot.ErrorForbidden) || errors.Is(err, bot.ErrorUnauthorized) || errors.Is(err, bot.ErrorTooManyRequests) || errors.Is(err, bot.ErrorNotFound) || errors.Is(err, bot.ErrorConflict)
}
