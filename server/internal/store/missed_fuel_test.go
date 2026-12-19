package store

import (
	"errors"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func missedFuelFill(t *testing.T, car *CarStore, date string, km int64) domain.Expense {
	t.Helper()
	e := domain.Expense{Date: date, Category: domain.Fuel, Amount: 245000, Source: domain.Manual}
	if km > 0 {
		e.IsFullTank, e.LitersML, e.OdometerKm = true, new(int64(35000)), &km
	}
	saved, _, err := car.CreateExpenseWithTemplate(t.Context(), e, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestMissedFuelMileageAndAtomicSave(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 102)
	ctx := WithActor(t.Context(), car.scope.UserID)
	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	missedFuelFill(t, car, "2026-11-25", 10000)
	missedFuelFill(t, car, "2026-12-02", 10500)
	// A single calendar interval is insufficient. A second tank of 35 l
	// over 500 km establishes consumption of 7 l/100 km.
	if _, _, err := car.CreateReading(ctx, 11100, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	if r, err := car.ClaimMissedFuel(ctx, now); err != nil || r != nil {
		t.Fatalf("premature suggestion at exactly 1.2 tanks: %+v %v", r, err)
	}
	if _, _, err := car.CreateReading(ctx, 11140, "2026-12-12"); err != nil {
		t.Fatal(err)
	}
	r, err := car.ClaimMissedFuel(ctx, now)
	if err != nil || r == nil || r.Amount != 245000 || r.DistanceKm != 640 || r.LastDate != "2026-12-02" {
		t.Fatalf("mileage estimate: %+v %v", r, err)
	}
	if _, _, err := car.SaveMissedFuel(ctx, r.ID, nil, 101, 0); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("unsent reminder: %v", err)
	}
	if err := car.FinishMissedFuel(ctx, r.ID, new(int64(51))); err != nil {
		t.Fatal(err)
	}
	foreign := WithActor(ctx, other.scope.UserID)
	if _, _, err := other.SaveMissedFuel(foreign, r.ID, nil, 102, 0); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("cross-car callback: %v", err)
	}
	if err := car.DismissMissedFuel(foreign, r.ID, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-account dismissal: %v", err)
	}

	var group sync.WaitGroup
	var created atomic.Int64
	for range 5 {
		group.Go(func() {
			e, inserted, err := car.SaveMissedFuel(ctx, r.ID, nil, 101, 0)
			if err != nil || e.Date != "2026-12-12" || e.Amount != r.Amount || e.Category != domain.Fuel ||
				e.LitersML != nil || e.OdometerKm != nil || e.IsFullTank || e.CreatedBy == nil || e.CreatedBy.ID != car.scope.UserID {
				t.Errorf("saved fuel: %+v %v", e, err)
			}
			if inserted {
				created.Add(1)
			}
		})
	}
	group.Wait()
	if created.Load() != 1 {
		t.Fatalf("created %d expenses", created.Load())
	}
	if err := car.DismissMissedFuel(ctx, r.ID, now); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("dismissed saved expense: %v", err)
	}
	expenses, err := car.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 2 {
		t.Fatalf("expenses after retries: %+v %v", expenses, err)
	}
	if _, err := car.DeleteExpenseWithAttachments(ctx, expenses[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.SaveMissedFuel(ctx, r.ID, nil, 101, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("resurrected deleted expense: %v", err)
	}
}

func TestMissedFuelCalendarAndDismissal(t *testing.T) {
	t.Parallel()
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	now := time.Date(2026, 12, 14, 10, 0, 0, 0, time.UTC)
	for _, date := range []string{"2026-11-11", "2026-11-21", "2026-12-01"} {
		missedFuelFill(t, car, date, 0)
	}
	template := domain.ExpenseTemplate{Name: "АЗС", Category: domain.Fuel, Amount: new(domain.Kopecks(300050))}
	if _, _, err := car.CreateTemplateWithKey(ctx, template, ""); err != nil {
		t.Fatal(err)
	}
	if r, err := car.ClaimMissedFuel(ctx, now.AddDate(0, 0, -1)); err != nil || r != nil {
		t.Fatalf("premature reminder at 12 days: %+v %v", r, err)
	}
	r, err := car.ClaimMissedFuel(ctx, now)
	if err != nil || r == nil || r.Amount != *template.Amount || r.DistanceKm != 0 {
		t.Fatalf("calendar estimate: %+v %v", r, err)
	}
	if err := car.FinishMissedFuel(ctx, r.ID, nil); err != nil {
		t.Fatal(err)
	}
	deliver := func(at time.Time) *MissedFuelReminder {
		t.Helper()
		r, err := car.ClaimMissedFuel(ctx, at)
		if err != nil || r == nil {
			t.Fatalf("claim: %+v %v", r, err)
		}
		if err := car.FinishMissedFuel(ctx, r.ID, new(int64(10))); err != nil {
			t.Fatal(err)
		}
		return r
	}
	r = deliver(now)
	if err := car.DismissMissedFuel(ctx, r.ID, now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.SaveMissedFuel(ctx, r.ID, nil, r.TelegramID, 0); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("saved dismissed reminder: %v", err)
	}
	if r, err := car.ClaimMissedFuel(ctx, now.AddDate(0, 0, 6)); err != nil || r != nil {
		t.Fatalf("ignored dismissal: %+v %v", r, err)
	}
	old := deliver(now.AddDate(0, 0, 7))
	current := deliver(now.AddDate(0, 0, 10))
	if _, err := car.MissedFuel(ctx, old.ID); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("superseded reminder: %v", err)
	}
	missedFuelFill(t, car, current.Date, 0)
	if _, _, err := car.SaveMissedFuel(ctx, current.ID, nil, r.TelegramID, 0); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("duplicated newly recorded fill: %v", err)
	}
}
