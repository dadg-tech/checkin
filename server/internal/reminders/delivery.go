package reminders

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"slices"
	"strconv"
	"time"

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
	if errors.Is(err, errCheckBusy) {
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

var errCheckBusy = errors.New("another worker is checking this car")

type maintenanceCandidate struct {
	item      domain.MaintenanceItem
	key       string
	byMileage bool
}

func (s *Service) checkAndSend(ctx context.Context, scope domain.CarScope, weatherHours *Hours) (domain.ReminderCheckResult, error) {
	var result domain.ReminderCheckResult
	if !s.Available() {
		return result, ErrUnavailable
	}
	s.checkMu.Lock()
	defer s.checkMu.Unlock()

	repo := s.store.ForCar(scope)
	lease := rand.Text()
	promptedFor, acquired, err := repo.BeginReminderCheck(ctx, lease)
	if err != nil {
		return result, err
	}
	if !acquired {
		return result, errCheckBusy
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		if err := repo.EndReminderCheck(cleanup, lease); err != nil {
			slog.Warn("release reminder check", "error", err)
		}
	}()

	if err := repo.RecoverReminderOutbox(ctx, lease); err != nil {
		return result, err
	}
	today := s.clock().Format(time.DateOnly)
	car, items, err := repo.Maintenance(ctx, today)
	if err != nil || car.ArchivedAt != nil {
		return result, err
	}
	scheduled, err := repo.DueReminders(ctx, today)
	if err != nil {
		return result, err
	}
	warranties, err := repo.Warranties(ctx, today)
	if err != nil {
		return result, err
	}
	policies, err := repo.InsurancePolicies(ctx)
	if err != nil {
		return result, err
	}
	var duePolicies []domain.InsurancePolicy
	for _, policy := range policies {
		if _, _, due := domain.InsuranceReminderWindow(today, policy.EndDate); due {
			duePolicies = append(duePolicies, policy)
		}
	}
	canCheckWeather := weatherHours != nil && s.weather != nil && weatherHours.wait(s.clock()) == 0
	sendHours := s.sendHours
	if weatherHours != nil {
		sendHours = *weatherHours
	}
	var recurring []domain.ExpenseTemplate
	if sendHours.wait(s.clock()) == 0 {
		recurring, err = repo.DueRecurringTemplates(ctx, today)
		if err != nil {
			return result, err
		}
	}
	if !canCheckWeather && len(items)+len(scheduled)+len(warranties)+len(duePolicies)+len(recurring) == 0 {
		return result, repo.PruneReminderOutbox(ctx, lease)
	}
	user, err := s.store.User(ctx, scope.UserID)
	if err != nil {
		return result, err
	}
	var sendErrors error
	runDelivery := func(attempts []*store.ReminderAttempt, ref string, targetItemID int64, dispatch func(context.Context) (int64, error)) error {
		if sendHours.wait(s.clock()) > 0 &&
			slices.ContainsFunc(attempts, (*store.ReminderAttempt).RequiresSendHours) {
			// A check can cross the end of the window while sending other notices.
			// No request was made, so the batch can be claimed again.
			saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			return repo.FinishReminderBatch(saveCtx, attempts, 0, "", true)
		}
		sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
		messageID, sendErr := dispatch(sendCtx)
		cancelSend()
		// A canceled HTTP check must still persist Telegram's acknowledgment.
		saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancelSave()
		now := s.clock()
		sentAt := ""
		if sendErr == nil && messageID <= 0 {
			sendErr = errMissingMessageID
		}
		if sendErr != nil {
			sendErrors = errors.Join(sendErrors, fmt.Errorf("send reminder: %w", sendErr))
		} else {
			sentAt = now.UTC().Format(time.RFC3339Nano)
		}
		retry := sendErr != nil && messageID == 0 && rejectedReminder(s.sender, sendErr)
		if err := repo.FinishReminderBatch(saveCtx, attempts, messageID, sentAt, retry); err != nil {
			return errors.Join(sendErrors, err)
		}
		if sendErr == nil {
			result.Sent += len(attempts)
			if ref != "" {
				s.store.RecordRetentionNotificationSent(saveCtx, scope.UserID, scope.CarID, store.RetentionMaintenance,
					ref, strconv.FormatInt(targetItemID, 10), messageID, now)
			}
		}
		return nil
	}
	prepare := func(intent store.ReminderIntent) (*store.ReminderAttempt, error) {
		attempt, err := repo.PrepareReminder(ctx, lease, car, user.TelegramID, s.clock(), intent)
		if err != nil {
			return nil, errors.Join(sendErrors, err)
		}
		if attempt == nil {
			result.Skipped++
			return nil, nil
		}
		return attempt, nil
	}
	send := func(intent store.ReminderIntent, dispatch func(context.Context) (int64, error), ref string) error {
		attempt, err := prepare(intent)
		if err != nil || attempt == nil {
			return err
		}
		var itemID int64
		if intent.Item != nil {
			itemID = intent.Item.ID
		}
		return runDelivery([]*store.ReminderAttempt{attempt}, ref, itemID, dispatch)
	}

	for _, template := range recurring {
		if !user.Access.AllowsWrite() || user.TelegramID == 0 || sendHours.wait(s.clock()) > 0 {
			break
		}
		result.Checked++
		msg := recurringTemplateMessage(car, template, s.pollingEnabled())
		dispatch := func(ctx context.Context) (int64, error) {
			return s.dispatch(ctx, user.TelegramID, msg)
		}
		if err := send(store.ReminderIntent{Recurring: &template}, dispatch, ""); err != nil {
			return result, err
		}
	}

	for _, w := range warranties {
		result.Checked++
		if !user.Notifications.DueSoon || !w.DueSoon || w.NotifiedAt != nil {
			result.Skipped++
			continue
		}
		msg := deliveryMessage{Text: warrantyText(car, w), HTML: true, Silent: true}
		if sender, ok := s.sender.(*TelegramSender); ok && !sender.pollingDisabled {
			prefix := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":"
			msg.Buttons = [][]models.InlineKeyboardButton{{
				{Text: "Всё ок", CallbackData: prefix + "warranty_ok:" + w.ID},
				{Text: "Записать симптом", CallbackData: prefix + "warranty_sym:" + w.ID},
			}}
			if w.AttachmentCount > 0 {
				msg.Buttons = append(msg.Buttons, []models.InlineKeyboardButton{{Text: "Получить чек", CallbackData: prefix + "warranty:" + w.ID}})
			}
		}
		dispatch := func(ctx context.Context) (int64, error) {
			return s.dispatch(ctx, user.TelegramID, msg)
		}
		if err := send(store.ReminderIntent{Warranty: &w}, dispatch, ""); err != nil {
			return result, err
		}
	}
	for _, reminder := range scheduled {
		result.Checked++
		if reminder.WeatherFollowUp && (!user.Notifications.WeatherAlerts || sendHours.wait(s.clock()) > 0) {
			result.Skipped++
			continue
		}
		msg := deliveryMessage{Text: scheduledReminderText(car.Name, reminder.Title), HTML: true, Silent: false}
		dispatch := func(ctx context.Context) (int64, error) {
			return s.dispatch(ctx, user.TelegramID, msg)
		}
		if err := send(store.ReminderIntent{Scheduled: &reminder}, dispatch, ""); err != nil {
			return result, err
		}
	}
	prompt := domain.StaleMileage(car, today) && promptedFor != *car.OdometerUpdatedAt
	if prompt {
		blocked, err := repo.UncertainMileage(ctx, *car.OdometerUpdatedAt)
		if err != nil {
			return result, errors.Join(sendErrors, err)
		}
		prompt = !blocked
	}

	pilotAvailable := s.pilotAvailable != nil && s.pilotAvailable(ctx)
	notifyMileage := user.Notifications.DueSoon || user.Notifications.Overdue
	var supplies []domain.Supply
	suppliesLoaded := false
	loadSupplies := func() []domain.Supply {
		if suppliesLoaded {
			return supplies
		}
		suppliesLoaded = true
		loaded, err := repo.Supplies(ctx)
		if err != nil {
			slog.Warn("load stock for maintenance reminder", "error", err)
			supplies = []domain.Supply{}
			return supplies
		}
		supplies = loaded
		return supplies
	}
	deliverCandidate := func(cand maintenanceCandidate, attempt *store.ReminderAttempt, ref string, askMileage bool) error {
		item := cand.item
		if askMileage {
			prompt = false
		}
		organize := pilotAvailable && item.Kind == domain.MaintenanceService
		supply := ""
		if organize {
			supply = supplyHintHTML(loadSupplies())
		}
		mileageNote := ""
		if askMileage {
			mileageNote = s.mileagePrompt(car, user.ActiveCarCount)
		}
		link := s.link(scope.CarID, item.ID, ref)
		msg := deliveryMessage{
			Text:    maintenanceItemText(item, car, today, supply, mileageNote),
			HTML:    true,
			Silent:  !isUrgentMaintenance(item),
			LinkURL: link,
		}
		if organize {
			msg.LinkLabel = "Организовать ТО"
		}
		if s.pollingEnabled() {
			prefix := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":"
			msg.Buttons = [][]models.InlineKeyboardButton{
				{
					{Text: "Выполнено", CallbackData: prefix + domain.TaskCallback("done", item)},
					{Text: "Напомнить позже", CallbackData: prefix + domain.TaskCallback("later", item)},
				},
				{weekSnoozeButton(scope.CarID)},
			}
		}
		dispatch := func(ctx context.Context) (int64, error) {
			if sender, ok := s.sender.(maintenanceSender); ok {
				if _, rich := s.sender.(richSender); !rich {
					return sender.SendMaintenanceReminder(ctx, user.TelegramID, plainText(msg.Text), link, scope.CarID, item, organize)
				}
			}
			return s.dispatch(ctx, user.TelegramID, msg)
		}
		return runDelivery([]*store.ReminderAttempt{attempt}, ref, item.ID, dispatch)
	}

	states, err := repo.MaintenanceReminderStates(ctx, items, today)
	if err != nil {
		return result, errors.Join(sendErrors, err)
	}
	needsMileage := false
	notices := make([]dueNotice, 0, len(items)+len(duePolicies)+1)
	for i, item := range items {
		result.Checked++
		key := states[i].Key
		byMileage := notifyMileage && item.Kind == domain.MaintenanceService && item.DueOdometerKm != nil && !states[i].Snoozed
		needsMileage = needsMileage || byMileage
		status := item.Status
		if status == domain.MaintenanceOK {
			// A snoozed reminder that is no longer urgent still belongs to due soon.
			status = domain.MaintenanceDueSoon
		}
		if key == "" || !user.Notifications.Allows(status) {
			result.Skipped++
			continue
		}
		item.Status = status
		notices = append(notices, dueNotice{
			kind: "item",
			cand: maintenanceCandidate{item: item, key: key, byMileage: byMileage},
		})
	}
	for _, policy := range duePolicies {
		result.Checked++
		daysLeft, lead, due := domain.InsuranceReminderWindow(today, policy.EndDate)
		if !user.Notifications.DueSoon || !due {
			result.Skipped++
			continue
		}
		notices = append(notices, dueNotice{kind: "insurance", policy: policy, lead: lead, daysLeft: daysLeft})
	}
	if prompt {
		for i := range notices {
			if notices[i].kind == "item" && notices[i].cand.byMileage {
				notices[i].mileageFor = *car.OdometerUpdatedAt
				break
			}
		}
	}
	mileageFolded := false
	for _, n := range notices {
		if n.kind == "item" && n.mileageFor != "" {
			mileageFolded = true
			break
		}
	}
	if prompt && needsMileage && !mileageFolded {
		result.Checked++
		notices = append(notices, dueNotice{kind: "mileage", mileageFor: *car.OdometerUpdatedAt})
	}
	for i := range notices {
		n := &notices[i]
		switch n.kind {
		case "item":
			n.intent = store.ReminderIntent{
				Item: &n.cand.item, MaintenanceKey: n.cand.key,
				Stage: reminderStage(n.cand.item.Status), MileageFor: n.mileageFor,
			}
		case "insurance":
			n.intent = store.ReminderIntent{Insurance: &n.policy, InsuranceLead: n.lead}
		default:
			n.intent = store.ReminderIntent{MileageFor: n.mileageFor}
		}
	}
	if weatherHours != nil && weatherHours.wait(s.clock()) == 0 {
		for _, trigger := range s.weatherTriggers(user, s.clock()) {
			result.Checked++
			notices = append(notices, dueNotice{kind: "weather", intent: store.ReminderIntent{Weather: &trigger}})
		}
	}
	_, isLegacyMaintenanceSender := s.sender.(maintenanceSender)
	_, isRichSender := s.sender.(richSender)
	legacyPerItem := isLegacyMaintenanceSender && !isRichSender

	deliverOne := func(n dueNotice, attempt *store.ReminderAttempt) error {
		switch n.kind {
		case "weather":
			msg := deliveryMessage{Text: combinedDigestText(car, []digestLine{weatherDigestLine(*n.intent.Weather)}, false, ""), HTML: true, Silent: true}
			if s.pollingEnabled() {
				msg.Buttons = [][]models.InlineKeyboardButton{{weekSnoozeButton(scope.CarID)}}
			}
			return runDelivery([]*store.ReminderAttempt{attempt}, "", 0, func(ctx context.Context) (int64, error) {
				return s.dispatch(ctx, user.TelegramID, msg)
			})
		case "item":
			return deliverCandidate(n.cand, attempt, rand.Text(), n.mileageFor != "")
		case "insurance":
			msg := deliveryMessage{Text: insuranceReminderText(car, n.policy, n.daysLeft), HTML: true, Silent: n.daysLeft > 3}
			if s.pollingEnabled() {
				data := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":insurance:" + strconv.FormatInt(n.policy.ID, 10) + ":" + n.policy.EndDate
				msg.Buttons = [][]models.InlineKeyboardButton{
					{{Text: "Продлил", CallbackData: data}},
					{weekSnoozeButton(scope.CarID)},
				}
			}
			return runDelivery([]*store.ReminderAttempt{attempt}, "", 0, func(ctx context.Context) (int64, error) {
				return s.dispatch(ctx, user.TelegramID, msg)
			})
		default:
			prompt = false
			msg := deliveryMessage{
				Text:   staleMileageText(car.Name, s.mileagePrompt(car, user.ActiveCarCount)),
				HTML:   true,
				Silent: true,
			}
			if s.pollingEnabled() {
				msg.Buttons = [][]models.InlineKeyboardButton{{weekSnoozeButton(scope.CarID)}}
			}
			return runDelivery([]*store.ReminderAttempt{attempt}, "", 0, func(ctx context.Context) (int64, error) {
				return s.dispatch(ctx, user.TelegramID, msg)
			})
		}
	}
	if err := s.deliverNotices(noticeDelivery{
		ctx: ctx, repo: repo, lease: lease, car: car, chatID: user.TelegramID, carID: scope.CarID,
		notices: notices, legacyPerItem: legacyPerItem, today: today,
		prompt: &prompt, result: &result, sendErrors: &sendErrors,
		prepare: prepare, deliverOne: deliverOne,
		mileagePrompt: func() string { return s.mileagePrompt(car, user.ActiveCarCount) },
		listLink:      func(ref string) string { return s.maintenanceListLink(scope.CarID, ref) },
		runDelivery: func(attempts []*store.ReminderAttempt, ref string, itemID int64, msg deliveryMessage) error {
			return runDelivery(attempts, ref, itemID, func(ctx context.Context) (int64, error) {
				return s.dispatch(ctx, user.TelegramID, msg)
			})
		},
	}); err != nil {
		return result, err
	}
	if ctx.Err() != nil {
		return result, sendErrors
	}
	return result, errors.Join(sendErrors, repo.PruneReminderOutbox(ctx, lease))
}

type dueNotice struct {
	kind       string
	cand       maintenanceCandidate
	policy     domain.InsurancePolicy
	lead       int
	daysLeft   int
	mileageFor string
	intent     store.ReminderIntent
}

func weekSnoozeButton(carID domain.CarID) models.InlineKeyboardButton {
	return models.InlineKeyboardButton{
		Text:         "Напомнить через неделю",
		CallbackData: "c" + strconv.FormatInt(int64(carID), 36) + ":week",
	}
}

type noticeDelivery struct {
	ctx           context.Context
	repo          *store.CarStore
	lease         string
	car           domain.Car
	chatID        int64
	carID         domain.CarID
	notices       []dueNotice
	legacyPerItem bool
	today         string
	prompt        *bool
	result        *domain.ReminderCheckResult
	sendErrors    *error
	prepare       func(store.ReminderIntent) (*store.ReminderAttempt, error)
	deliverOne    func(dueNotice, *store.ReminderAttempt) error
	mileagePrompt func() string
	listLink      func(ref string) string
	runDelivery   func(attempts []*store.ReminderAttempt, ref string, itemID int64, msg deliveryMessage) error
}

func (s *Service) deliverNotices(d noticeDelivery) error {
	if len(d.notices) == 0 {
		return nil
	}
	if d.legacyPerItem || len(d.notices) == 1 {
		for _, n := range d.notices {
			attempt, err := d.prepare(n.intent)
			if err != nil {
				return err
			}
			if attempt == nil {
				continue
			}
			if err := d.deliverOne(n, attempt); err != nil {
				return err
			}
		}
		return nil
	}
	for start := 0; start < len(d.notices); start += maxDigestItems {
		chunk := d.notices[start:min(start+maxDigestItems, len(d.notices))]
		intents := make([]store.ReminderIntent, len(chunk))
		byKey := make(map[string]dueNotice, len(chunk))
		for i, n := range chunk {
			intents[i] = n.intent
			byKey[n.intent.Key()] = n
		}
		attempts, err := d.repo.PrepareReminderBatch(d.ctx, d.lease, d.car, d.chatID, s.clock(), intents)
		if err != nil {
			return errors.Join(*d.sendErrors, err)
		}
		d.result.Skipped += len(chunk) - len(attempts)
		switch len(attempts) {
		case 0:
		case 1:
			n := byKey[attempts[0].Key()]
			if err := d.deliverOne(n, attempts[0]); err != nil {
				return err
			}
		default:
			if err := s.deliverDigest(d, attempts, byKey); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) deliverDigest(d noticeDelivery, attempts []*store.ReminderAttempt, byKey map[string]dueNotice) error {
	maintenanceOnly := true
	var itemList []domain.MaintenanceItem
	lines := make([]digestLine, 0, len(attempts))
	anyUrgent := false
	mileageNote := ""
	var firstItemID int64
	for _, attempt := range attempts {
		n, ok := byKey[attempt.Key()]
		if !ok {
			return errors.New("digest attempt has no notice")
		}
		switch n.kind {
		case "weather":
			maintenanceOnly = false
			lines = append(lines, weatherDigestLine(*n.intent.Weather))
		case "item":
			itemList = append(itemList, n.cand.item)
			if firstItemID == 0 {
				firstItemID = n.cand.item.ID
			}
			if isUrgentMaintenance(n.cand.item) {
				anyUrgent = true
			}
			if n.mileageFor != "" && mileageNote == "" {
				mileageNote = d.mileagePrompt()
				*d.prompt = false
			}
			lines = append(lines, maintenanceDigestLine(n.cand.item, d.car, d.today))
		case "insurance":
			maintenanceOnly = false
			if n.daysLeft <= 3 {
				anyUrgent = true
			}
			lines = append(lines, insuranceDigestLine(n.policy, n.daysLeft))
		default:
			maintenanceOnly = false
			note := d.mileagePrompt()
			lines = append(lines, mileageDigestLine(note))
			*d.prompt = false
		}
	}
	digestRef := rand.Text()
	msg := deliveryMessage{HTML: true, Silent: !anyUrgent}
	if maintenanceOnly {
		msg.Text = maintenanceDigestText(d.car, itemList, d.today, mileageNote)
	} else {
		msg.Text = combinedDigestText(d.car, lines, anyUrgent, mileageNote)
	}
	if len(itemList) > 0 {
		msg.LinkURL = d.listLink(digestRef)
		msg.LinkLabel = "Все дела"
	} else {
		digestRef = ""
	}
	if s.pollingEnabled() {
		msg.Buttons = [][]models.InlineKeyboardButton{
			{weekSnoozeButton(d.carID)},
			{{Text: "Уведомления", CallbackData: "notif:menu"}},
		}
	}
	return d.runDelivery(attempts, digestRef, firstItemID, msg)
}

var errMissingMessageID = errors.New("missing Telegram message ID")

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
