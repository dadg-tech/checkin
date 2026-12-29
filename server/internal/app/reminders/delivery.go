package reminders

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"slices"
	"sync"
	"time"

	"checkin/server/internal/domain"
)

const maxDigestItems = 5

var ErrMissingMessageID = errors.New("missing Telegram message ID")

// Attempt keeps the adapter's claim token opaque. Only claimed intents may
// appear in the outgoing message, even if the original scan found more.
type Attempt interface {
	Intent() ReminderIntent
}

type DeliveryStore[A Attempt] interface {
	Supplies(context.Context) ([]domain.Supply, error)
	MaintenanceReminderStates(context.Context, []domain.MaintenanceItem, string) ([]MaintenanceReminderState, error)
	PrepareReminderBatch(context.Context, string, domain.Car, domain.NotificationChannel, int64, time.Time, []ReminderIntent) ([]A, error)
	FinishReminderBatch(ctx context.Context, channel domain.NotificationChannel, attempts []A, messageID int64, sentAt string, retry bool) error
	FinalizeReminderBatch(context.Context, string, []domain.NotificationChannel, []ReminderIntent, time.Time) error
	PruneReminderOutbox(context.Context, string) error
}

type RecipientStore interface {
	User(context.Context, domain.UserID) (domain.User, error)
	RecordMaintenanceSent(ctx context.Context, userID domain.UserID, carID domain.CarID, ref, target string, messageID int64, now time.Time)
}

type Message struct {
	Channel   domain.NotificationChannel
	User      domain.User
	Car       domain.Car
	Today     string
	Intents   []ReminderIntent
	Reference string
	Organize  bool
	Supplies  []domain.Supply
}

type Dispatcher interface {
	Dispatch(context.Context, Message) (int64, error)
	Rejected(error) bool
}

type Delivery struct {
	Check
	Scope               domain.CarScope
	Recipients          RecipientStore
	Sender              Dispatcher
	Channels            func(context.Context, domain.User) ([]domain.NotificationChannel, error)
	PerItem             bool
	AssigneeUnavailable func(error) bool
	PilotAvailable      func(context.Context) bool
	WeatherTriggers     func(domain.User, time.Time) []domain.WeatherTrigger
}

func DeliverCandidates[A Attempt](ctx context.Context, repo DeliveryStore[A], d Delivery, b Candidates) (domain.ReminderCheckResult, error) {
	var result domain.ReminderCheckResult
	user, err := d.Recipients.User(ctx, d.Scope.UserID)
	if err != nil {
		return result, err
	}
	var sendErrors error
	pilotAvailable := false
	loadSupplies := sync.OnceValue(func() []domain.Supply {
		supplies, err := repo.Supplies(ctx)
		if err != nil {
			slog.Warn("load stock for maintenance reminder", "error", err)
			return nil
		}
		return supplies
	})
	type channelResult struct {
		channels []domain.NotificationChannel
		err      error
	}
	resolved := make(map[domain.UserID]channelResult)
	channelsFor := func(user domain.User) ([]domain.NotificationChannel, error) {
		if result, ok := resolved[user.ID]; ok {
			return result.channels, result.err
		}
		var r channelResult
		if d.Channels != nil {
			r.channels, r.err = d.Channels(ctx, user)
		} else if user.HasTelegramChat() {
			r.channels = []domain.NotificationChannel{domain.ChannelTelegram}
		}
		resolved[user.ID] = r
		return r.channels, r.err
	}
	sendBatch := func(recipient domain.User, intents ...ReminderIntent) ([]ReminderIntent, error) {
		channels, err := channelsFor(recipient)
		if err != nil {
			return nil, errors.Join(sendErrors, err)
		}
		claimed := make(map[string]bool)
		sentKeys := make(map[string]bool)
		var rejectedAssignee []ReminderIntent
		for _, channel := range channels {
			target := int64(recipient.ID)
			msg := Message{Channel: channel, User: recipient, Car: b.Car, Today: b.Today}
			pilotDelivery := channel == domain.ChannelTelegram && recipient.ID == user.ID && pilotAvailable
			if channel == domain.ChannelTelegram {
				target = recipient.TelegramID
			}
			if pilotDelivery && slices.ContainsFunc(intents, func(i ReminderIntent) bool {
				return i.Item != nil && i.Item.Kind == domain.MaintenanceService
			}) {
				msg.Supplies = loadSupplies()
			}
			attempts, err := repo.PrepareReminderBatch(ctx, b.Lease, b.Car, channel, target, d.Clock(), intents)
			if err != nil {
				sendErrors = errors.Join(sendErrors, err)
				continue
			}
			if len(attempts) == 0 {
				continue
			}
			for _, attempt := range attempts {
				intent := attempt.Intent()
				msg.Intents = append(msg.Intents, intent)
				claimed[intent.Key()] = true
			}
			msg.Organize = pilotDelivery && len(attempts) == 1 &&
				msg.Intents[0].Item != nil && msg.Intents[0].Item.Kind == domain.MaintenanceService
			sent, sendErr, saveErr, rejected := dispatchBatch(ctx, repo, d, msg, attempts)
			if saveErr != nil {
				result.Sent += len(sentKeys)
				return nil, errors.Join(sendErrors, sendErr, saveErr)
			}
			if len(channels) == 1 && channel == domain.ChannelTelegram && rejected && recipient.ID != user.ID &&
				d.AssigneeUnavailable != nil && d.AssigneeUnavailable(sendErr) {
				rejectedAssignee = msg.Intents
				continue
			}
			if sendErr != nil {
				sendErrors = errors.Join(sendErrors, fmt.Errorf("send %s reminder: %w", channel, sendErr))
			}
			if sent != 0 {
				for _, intent := range msg.Intents {
					sentKeys[intent.Key()] = true
				}
			}
		}
		result.Skipped += len(intents) - len(claimed)
		result.Sent += len(sentKeys)
		if len(channels) != 0 {
			saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			defer cancel()
			if err := repo.FinalizeReminderBatch(saveCtx, b.Lease, channels, intents, d.Clock()); err != nil {
				return nil, errors.Join(sendErrors, err)
			}
		}
		return rejectedAssignee, nil
	}
	send := func(intents ...ReminderIntent) error {
		_, err := sendBatch(user, intents...)
		return err
	}

	for _, template := range b.Recurring {
		if !user.Access.AllowsWrite() || !d.InSendWindow(d.Clock()) {
			break
		}
		result.Checked++
		if err := send(ReminderIntent{Recurring: &template}); err != nil {
			return result, err
		}
	}
	for _, w := range b.Warranties {
		result.Checked++
		if !user.Notifications.DueSoon || !w.DueSoon || w.NotifiedAt != nil {
			result.Skipped++
			continue
		}
		if err := send(ReminderIntent{Warranty: &w}); err != nil {
			return result, err
		}
	}
	for _, r := range b.Scheduled {
		result.Checked++
		if r.WeatherFollowUp && (!user.Notifications.WeatherAlerts || !d.InSendWindow(d.Clock())) {
			result.Skipped++
			continue
		}
		if err := send(ReminderIntent{Scheduled: &r}); err != nil {
			return result, err
		}
	}

	prompt := domain.StaleMileage(b.Car, b.Today) && b.PromptedFor != *b.Car.OdometerUpdatedAt
	pilotAvailable = d.PilotAvailable != nil && d.PilotAvailable(ctx)
	states, err := repo.MaintenanceReminderStates(ctx, b.Items, b.Today)
	if err != nil {
		return result, errors.Join(sendErrors, err)
	}
	for i := range states {
		assignee := states[i].Assignee
		if assignee.ID == 0 {
			continue
		}
		channels, err := channelsFor(assignee)
		if err != nil {
			return result, errors.Join(sendErrors, err)
		}
		if len(channels) == 0 {
			states[i].Assignee = domain.User{}
		}
	}
	notices, assigned := digestIntents(b, user, states, prompt, d.InSendWindow(d.Clock()), &result)
	if d.CheckWeather && d.WeatherTriggers != nil && d.InSendWindow(d.Clock()) {
		for _, trigger := range d.WeatherTriggers(user, d.Clock()) {
			result.Checked++
			notices = append(notices, ReminderIntent{Weather: &trigger})
		}
	}
	size := maxDigestItems
	if d.PerItem {
		size = 1
	}
	for _, group := range assigned {
		for chunk := range slices.Chunk(group.intents, size) {
			unreachable, err := sendBatch(group.user, chunk...)
			if err != nil {
				return result, err
			}
			if len(unreachable) != 0 {
				var fallback []ReminderIntent
				for _, intent := range unreachable {
					if user.Notifications.Allows(intent.Item.Status) {
						intent.RecipientID = 0
						fallback = append(fallback, intent)
					} else {
						result.Skipped++
					}
				}
				if len(fallback) != 0 {
					if err := send(fallback...); err != nil {
						return result, err
					}
				}
			}
		}
	}
	for chunk := range slices.Chunk(notices, size) {
		if err := send(chunk...); err != nil {
			return result, err
		}
	}
	if ctx.Err() != nil || sendErrors != nil {
		return result, sendErrors
	}
	return result, errors.Join(sendErrors, repo.PruneReminderOutbox(ctx, b.Lease))
}

type recipientIntents struct {
	user    domain.User
	intents []ReminderIntent
}

func digestIntents(b Candidates, user domain.User, states []MaintenanceReminderState, prompt, inSendWindow bool, result *domain.ReminderCheckResult) ([]ReminderIntent, []recipientIntents) {
	var notices []ReminderIntent
	var assigned []recipientIntents
	groupIndex := make(map[domain.UserID]int)
	notifyMileage := user.Notifications.DueSoon || user.Notifications.Overdue
	needsMileage := false
	for i, item := range b.Items {
		result.Checked++
		byMileage := notifyMileage && item.Kind == domain.MaintenanceService && item.DueOdometerKm != nil && !states[i].Snoozed
		needsMileage = needsMileage || byMileage
		if item.Status == domain.MaintenanceOK {
			// A snoozed reminder that is no longer urgent still belongs to due soon.
			item.Status = domain.MaintenanceDueSoon
		}
		if states[i].Key == "" || (item.AssignedUserID != nil && !inSendWindow) {
			result.Skipped++
			continue
		}
		intent := ReminderIntent{Item: &item, MaintenanceKey: states[i].Key, Stage: reminderStage(item.Status)}
		assignee := states[i].Assignee
		if assignee.ID != 0 && assignee.Notifications.Allows(item.Status) {
			idx, exists := groupIndex[assignee.ID]
			if !exists {
				idx = len(assigned)
				groupIndex[assignee.ID] = idx
				assigned = append(assigned, recipientIntents{user: assignee})
			}
			intent.RecipientID = assignee.ID
			assigned[idx].intents = append(assigned[idx].intents, intent)
			continue
		}
		if !user.Notifications.Allows(item.Status) {
			result.Skipped++
			continue
		}
		if prompt && byMileage {
			intent.MileageFor = *b.Car.OdometerUpdatedAt
			prompt = false
		}
		notices = append(notices, intent)
	}
	for _, policy := range b.Policies {
		result.Checked++
		_, lead, due := domain.InsuranceReminderWindow(b.Today, policy.EndDate)
		if !user.Notifications.DueSoon || !due {
			result.Skipped++
			continue
		}
		notices = append(notices, ReminderIntent{Insurance: &policy, InsuranceLead: lead})
	}
	if prompt && needsMileage {
		result.Checked++
		notices = append(notices, ReminderIntent{MileageFor: *b.Car.OdometerUpdatedAt})
	}
	return notices, assigned
}

func reminderStage(status domain.MaintenanceStatus) domain.ReminderStage {
	if status == domain.MaintenanceOverdue {
		return domain.ReminderOverdue
	}
	return domain.ReminderDueSoon
}

// A send failure is collected while later batches continue. A persistence
// failure stops the scan so that pending events are not pruned.
func dispatchBatch[A Attempt](ctx context.Context, repo DeliveryStore[A], d Delivery, msg Message, attempts []A) (sent int, sendErr, saveErr error, rejected bool) {
	channel := msg.Channel
	if channel == "" {
		channel = domain.ChannelTelegram
	}
	if !d.InSendWindow(d.Clock()) && slices.ContainsFunc(msg.Intents, ReminderIntent.RequiresSendHours) {
		// The window closed during this check. No request went out.
		saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		defer cancel()
		return 0, nil, repo.FinishReminderBatch(saveCtx, channel, attempts, 0, "", true), false
	}
	var target string
	for _, intent := range msg.Intents {
		if channel == domain.ChannelTelegram && intent.Item != nil {
			msg.Reference = rand.Text()
			target = fmt.Sprint(intent.Item.ID)
			break
		}
	}
	sendCtx, cancelSend := context.WithTimeout(ctx, 10*time.Second)
	messageID, sendErr := d.Sender.Dispatch(sendCtx, msg)
	cancelSend()

	// A canceled HTTP request must still persist the acknowledgment.
	saveCtx, cancelSave := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancelSave()
	now := d.Clock()
	sentAt := ""
	retry := false
	switch {
	case sendErr != nil:
		retry = messageID == 0 && d.Sender.Rejected(sendErr)
	case channel == domain.ChannelTelegram && messageID <= 0:
		sendErr = ErrMissingMessageID
	default:
		sentAt = now.UTC().Format(time.RFC3339Nano)
	}
	saveErr = repo.FinishReminderBatch(saveCtx, channel, attempts, messageID, sentAt, retry)
	if saveErr != nil || sendErr != nil {
		return 0, sendErr, saveErr, retry
	}
	if msg.Reference != "" {
		d.Recipients.RecordMaintenanceSent(saveCtx, msg.User.ID, d.Scope.CarID, msg.Reference, target, messageID, now)
	}
	return len(attempts), nil, nil, false
}
