package reminders

import (
	"context"
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type checkRepo struct {
	busy          bool
	lease         string
	recovered     bool
	released      bool
	pruned        bool
	recurringRead bool
	policies      []domain.InsurancePolicy
}

func (r *checkRepo) BeginReminderCheck(_ context.Context, lease string) (string, bool, error) {
	r.lease = lease
	return "2026-12-01", !r.busy, nil
}

func (r *checkRepo) EndReminderCheck(ctx context.Context, lease string) error {
	r.released = ctx.Err() == nil && lease == r.lease
	return nil
}

func (r *checkRepo) RecoverReminderOutbox(_ context.Context, lease string) error {
	r.recovered = lease == r.lease
	return nil
}

func (r *checkRepo) PruneReminderOutbox(_ context.Context, lease string) error {
	r.pruned = lease == r.lease
	return nil
}

func (*checkRepo) Maintenance(context.Context, string) (domain.Car, []domain.MaintenanceItem, error) {
	return domain.Car{}, nil, nil
}

func (*checkRepo) DueReminders(context.Context, string) ([]domain.ScheduledReminder, error) {
	return nil, nil
}

func (*checkRepo) Warranties(context.Context, string) ([]domain.Warranty, error) {
	return nil, nil
}

func (r *checkRepo) InsurancePolicies(context.Context) ([]domain.InsurancePolicy, error) {
	return r.policies, nil
}

func (r *checkRepo) DueRecurringTemplates(context.Context, string) ([]domain.ExpenseTemplate, error) {
	r.recurringRead = true
	return nil, nil
}

func TestCheckLeaseAndQuietHours(t *testing.T) {
	t.Parallel()
	check := Check{
		Clock:        func() time.Time { return time.Date(2026, 12, 11, 23, 0, 0, 0, time.UTC) },
		InSendWindow: func(now time.Time) bool { return now.Hour() < 21 },
		CheckWeather: true,
	}
	noDelivery := func(context.Context, Candidates) (domain.ReminderCheckResult, error) {
		t.Fatal("unexpected delivery")
		return domain.ReminderCheckResult{}, nil
	}
	busy := &checkRepo{busy: true}
	if _, err := CheckReminders(t.Context(), busy, check, noDelivery); !errors.Is(err, ErrBusy) || busy.recovered || busy.released {
		t.Fatalf("busy lease: %+v %v", busy, err)
	}
	empty := &checkRepo{}
	if _, err := CheckReminders(t.Context(), empty, check, noDelivery); err != nil || empty.recurringRead || !empty.pruned || !empty.released {
		t.Fatalf("quiet scan: %+v %v", empty, err)
	}
}

func TestCheckReleasesLeaseAfterCancellation(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	repo := &checkRepo{policies: []domain.InsurancePolicy{
		{InsurancePolicyInput: domain.InsurancePolicyInput{EndDate: "2026-12-12"}},
		{InsurancePolicyInput: domain.InsurancePolicyInput{EndDate: "2027-12-12"}},
	}}
	check := Check{
		Clock:        func() time.Time { return time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC) },
		InSendWindow: func(time.Time) bool { return true },
	}
	_, err := CheckReminders(ctx, repo, check, func(ctx context.Context, c Candidates) (domain.ReminderCheckResult, error) {
		if !repo.recovered || !repo.recurringRead || c.Lease != repo.lease || c.PromptedFor != "2026-12-01" || len(c.Policies) != 1 || c.Policies[0].EndDate != "2026-12-12" {
			t.Fatalf("invalid candidates: %+v", c)
		}
		cancel()
		return domain.ReminderCheckResult{}, ctx.Err()
	})
	if !errors.Is(err, context.Canceled) || !repo.released || repo.pruned {
		t.Fatalf("canceled scan: %+v %v", repo, err)
	}
}
