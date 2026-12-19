package store

import (
	"errors"
	"reflect"
	"testing"

	"checkin/server/internal/domain"
)

func TestAutomationFuel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 101)
	const key = "automation:fuel"
	const date = "2026-12-01"
	km, liters := int64(1000), int64(20000)
	fill := domain.Expense{
		Date: date, Category: domain.Fuel, Amount: 100000, LitersML: &liters, OdometerKm: &km,
		IsFullTank: true, Source: domain.Manual,
	}
	saved, created, err := car.CreateAutomationFuel(ctx, fill, key)
	if err != nil || !created {
		t.Fatalf("create fill: created=%t err=%v", created, err)
	}
	if _, _, err := car.CreateReading(ctx, 1200, "2026-12-02"); err != nil {
		t.Fatal(err)
	}
	replay, created, err := car.CreateAutomationFuel(ctx, fill, key)
	if err != nil || created || !reflect.DeepEqual(replay, saved) {
		t.Fatalf("replay fill after later reading: %+v, created=%t err=%v", replay, created, err)
	}
	for _, change := range []struct {
		name  string
		apply func(*domain.Expense)
	}{
		{"amount", func(e *domain.Expense) { e.Amount++ }},
		{"liters", func(e *domain.Expense) {
			changed := liters + 1
			e.LitersML = &changed
		}},
		{"full tank", func(e *domain.Expense) { e.IsFullTank = false }},
		{"missed previous", func(e *domain.Expense) { e.MissedPrevious = true }},
	} {
		t.Run(change.name, func(t *testing.T) {
			changed := fill
			change.apply(&changed)
			if _, _, err := car.CreateAutomationFuel(t.Context(), changed, key); !errors.Is(err, ErrIdempotencyConflict) {
				t.Fatalf("changed fill: %v", err)
			}
		})
	}
	fill.Date = "2026-12-03"
	if _, _, err := car.CreateAutomationFuel(ctx, fill, "automation:new-fuel"); !isAutomationOdometerError(err) {
		t.Fatalf("lower fill: %v", err)
	}
	expenses, err := car.Expenses(ctx, "")
	if err != nil || len(expenses) != 1 || expenses[0].ID != saved.ID {
		t.Fatalf("expenses after rejected fill: %+v, err=%v", expenses, err)
	}
	readings, err := car.Readings(ctx)
	if err != nil || len(readings) != 2 || readings[1].ExpenseID == nil || *readings[1].ExpenseID != saved.ID {
		t.Fatalf("readings after rejected fill: %+v, err=%v", readings, err)
	}
	km = 1200
	if _, created, err := car.CreateAutomationFuel(ctx, fill, "automation:new-fuel"); err != nil || !created {
		t.Fatalf("equal odometer after rejected attempt: created=%t err=%v", created, err)
	}
}

func TestAutomationReading(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := provisionTestCar(t, openStoreForCarTest(t), 101)
	const key = "automation:reading"
	const date = "2026-12-02"
	saved, created, err := car.CreateAutomationReading(ctx, 1000, date, key)
	if err != nil || !created {
		t.Fatalf("create reading: created=%t err=%v", created, err)
	}
	if _, _, err := car.CreateReading(ctx, 1200, date); err != nil {
		t.Fatal(err)
	}
	replay, created, err := car.CreateAutomationReading(ctx, 1000, date, key)
	if err != nil || created || replay != saved {
		t.Fatalf("replay after higher reading: %+v, created=%t err=%v", replay, created, err)
	}
	if _, _, err := car.CreateAutomationReading(ctx, 1001, date, key); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed reading: %v", err)
	}
	if _, _, err := car.CreateAutomationReading(ctx, 1000, "2026-12-01", key); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed date: %v", err)
	}
	const nextKey = "automation:reading-next"
	if _, _, err := car.CreateAutomationReading(ctx, 1199, "2026-12-03", nextKey); !isAutomationOdometerError(err) {
		t.Fatalf("lower reading: %v", err)
	}
	current, err := car.Car(ctx)
	if err != nil || current.OdometerKm != 1200 {
		t.Fatalf("odometer after lower reading: %d, err=%v", current.OdometerKm, err)
	}
	if _, created, err := car.CreateAutomationReading(ctx, 1200, date, nextKey); err != nil || !created {
		t.Fatalf("equal reading after rejected attempt: created=%t err=%v", created, err)
	}
	readings, err := car.Readings(ctx)
	if err != nil || len(readings) != 3 {
		t.Fatalf("readings with replay and rejected attempt: %+v, err=%v", readings, err)
	}
}

func TestAutomationCarScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	foreign := db.ForCar(domain.CarScope{UserID: other.scope.UserID, CarID: owner.scope.CarID})
	const key = "automation:scoped"
	const date = "2026-12-02"
	km, liters := int64(1000), int64(20000)
	fill := domain.Expense{
		Date: date, Category: domain.Fuel, Amount: 100000, LitersML: &liters, OdometerKm: &km,
		IsFullTank: true, Source: domain.Manual,
	}
	assertBlocked := func(t *testing.T, car *CarStore, key string) {
		t.Helper()
		if _, _, err := car.CreateAutomationFuel(t.Context(), fill, key); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unexpected fuel access: %v", err)
		}
		if _, _, err := car.CreateAutomationReading(t.Context(), km, date, key); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unexpected reading access: %v", err)
		}
	}
	t.Run("foreign", func(t *testing.T) { assertBlocked(t, foreign, key) })
	for _, car := range []*CarStore{owner, other} {
		if _, created, err := car.CreateAutomationFuel(ctx, fill, key); err != nil || !created {
			t.Fatalf("scoped fuel key: created=%t err=%v", created, err)
		}
		if _, created, err := car.CreateAutomationReading(ctx, km, date, key); err != nil || !created {
			t.Fatalf("scoped reading key: created=%t err=%v", created, err)
		}
	}
	if err := db.ArchiveCar(ctx, owner.scope.UserID, owner.scope.CarID); err != nil {
		t.Fatal(err)
	}
	t.Run("archived", func(t *testing.T) { assertBlocked(t, owner, "automation:archived") })
	if _, created, err := owner.CreateAutomationFuel(ctx, fill, key); err != nil || created {
		t.Fatalf("stored fill after archive: created=%t err=%v", created, err)
	}
	if _, created, err := owner.CreateAutomationReading(ctx, km, date, key); err != nil || created {
		t.Fatalf("stored reading after archive: created=%t err=%v", created, err)
	}
}

func isAutomationOdometerError(err error) bool {
	var validation *domain.ValidationError
	return errors.As(err, &validation) && validation.Field == "odometerKm"
}
