package reminders

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"

	"checkin/server/internal/domain"
)

type MaintenanceReminderState struct {
	Assignee domain.User
	Key      string
	Snoozed  bool
}

// ReminderIntent is an in-memory snapshot. Only the event key and delivery
// metadata cross the database boundary. Retries rebuild content from live rows.
type ReminderIntent struct {
	Weather        *domain.WeatherTrigger
	Scheduled      *domain.ScheduledReminder
	Recurring      *domain.ExpenseTemplate
	Warranty       *domain.Warranty
	Insurance      *domain.InsurancePolicy
	InsuranceLead  int
	Item           *domain.MaintenanceItem
	MaintenanceKey string
	RecipientID    domain.UserID
	Stage          domain.ReminderStage
	MileageFor     string
}

// Key is the outbox dedup identity. Retries and digests use the same value.
func (i ReminderIntent) Key() string {
	switch {
	case i.Weather != nil:
		return i.Weather.Key()
	case i.Scheduled != nil:
		r := i.Scheduled
		return fmt.Sprintf("scheduled:%d:%s:%x", r.ID, r.RemindOn, sha256.Sum256([]byte(r.Title)))
	case i.Recurring != nil:
		return fmt.Sprintf("recurring:%d:%s", i.Recurring.ID, *i.Recurring.NextDueDate)
	case i.Warranty != nil:
		w := i.Warranty
		cycle, _ := json.Marshal([]any{w.ExpenseID, w.ServiceLogID, w.StartDate, w.Months, w.StartKm, w.DistanceKm})
		return fmt.Sprintf("warranty:%s:%x", w.ID, sha256.Sum256(cycle))
	case i.Insurance != nil:
		return domain.InsuranceReminderKey(i.Insurance.ID, i.InsuranceLead, i.Insurance.EndDate)
	case i.Item != nil:
		return i.MaintenanceKey
	default:
		return "mileage:" + i.MileageFor
	}
}

func (i ReminderIntent) RequiresSendHours() bool {
	return (i.Item != nil && i.Item.AssignedUserID != nil) || i.Recurring != nil || i.Weather != nil || (i.Scheduled != nil && i.Scheduled.WeatherFollowUp)
}
