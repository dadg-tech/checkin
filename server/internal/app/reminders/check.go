// Package reminders coordinates manual and scheduled checks for one car.
package reminders

import (
	"context"
	"crypto/rand"
	"errors"
	"log/slog"
	"time"

	"checkin/server/internal/domain"
)

var ErrBusy = errors.New("another worker is checking this car")

// CheckStore is scoped to the authorized car. A lease must be checked again
// when preparing a delivery because a candidate may have changed since this scan.
type CheckStore interface {
	BeginReminderCheck(ctx context.Context, lease string) (promptedFor string, acquired bool, err error)
	EndReminderCheck(ctx context.Context, lease string) error
	RecoverReminderOutbox(ctx context.Context, lease string) error
	PruneReminderOutbox(ctx context.Context, lease string) error
	Maintenance(ctx context.Context, today string) (domain.Car, []domain.MaintenanceItem, error)
	DueReminders(ctx context.Context, today string) ([]domain.ScheduledReminder, error)
	Warranties(ctx context.Context, today string) ([]domain.Warranty, error)
	InsurancePolicies(ctx context.Context) ([]domain.InsurancePolicy, error)
	DueRecurringTemplates(ctx context.Context, today string) ([]domain.ExpenseTemplate, error)
}

type Check struct {
	Clock        func() time.Time
	InSendWindow func(time.Time) bool
	CheckWeather bool
}

type Candidates struct {
	Lease       string
	PromptedFor string
	Today       string
	Car         domain.Car
	Items       []domain.MaintenanceItem
	Scheduled   []domain.ScheduledReminder
	Warranties  []domain.Warranty
	Policies    []domain.InsurancePolicy
	Recurring   []domain.ExpenseTemplate
}

// Deliver runs under the lease. Only a completed scan may prune pending events.
type Deliver func(context.Context, Candidates) (domain.ReminderCheckResult, error)

func CheckReminders(ctx context.Context, repo CheckStore, check Check, deliver Deliver) (domain.ReminderCheckResult, error) {
	var result domain.ReminderCheckResult
	lease := rand.Text()
	promptedFor, acquired, err := repo.BeginReminderCheck(ctx, lease)
	if err != nil {
		return result, err
	}
	if !acquired {
		return result, ErrBusy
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
	today := check.Clock().Format(time.DateOnly)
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
	candidates := Candidates{
		Lease: lease, PromptedFor: promptedFor, Today: today, Car: car,
		Items: items, Scheduled: scheduled, Warranties: warranties,
	}
	for _, policy := range policies {
		if _, _, due := domain.InsuranceReminderWindow(today, policy.EndDate); due {
			candidates.Policies = append(candidates.Policies, policy)
		}
	}
	inWindow := check.InSendWindow(check.Clock())
	if inWindow {
		candidates.Recurring, err = repo.DueRecurringTemplates(ctx, today)
		if err != nil {
			return result, err
		}
	}
	if !(check.CheckWeather && inWindow) && len(items)+len(scheduled)+len(warranties)+len(candidates.Policies)+len(candidates.Recurring) == 0 {
		return result, repo.PruneReminderOutbox(ctx, lease)
	}
	return deliver(ctx, candidates)
}
