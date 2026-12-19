package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestParkingSessionAccessExpenseAndWarningLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 102).scope.UserID
	editor := grantTestEditor(t, db, scope)
	now := time.Now().UTC().Truncate(time.Second)
	in := domain.StartParkingInput{SpotNote: " P2 ", DurationMinutes: new(30)}
	first, _, err := owner.StartParking(ctx, in, nil, now)
	if err != nil || first.SpotNote != "P2" || first.CreatedBy == nil || first.CreatedBy.ID != scope.UserID {
		t.Fatalf("start: %+v, %v", first, err)
	}
	if _, _, err = editor.StartParking(ctx, in, nil, now); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor replaced owner's parking: %v", err)
	}
	if _, err = editor.UpdateParking(ctx, first.ID, domain.UpdateParkingInput{ClearTimer: true}, now); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor updated owner's parking: %v", err)
	}
	if _, err = owner.FinishParking(ctx, first.ID, now); err != nil {
		t.Fatal(err)
	}
	p, _, err := editor.StartParking(ctx, in, nil, now)
	if err != nil {
		t.Fatal(err)
	}
	checkWarnings := func(at time.Time, want int) []DueParkingWarning {
		t.Helper()
		warnings, err := db.ClaimDueParkingWarnings(ctx, at, 10)
		if err != nil || len(warnings) != want {
			t.Fatalf("warnings at %v: %+v, %v", at, warnings, err)
		}
		return warnings
	}
	warnAt := now.Add(20 * time.Minute)
	checkWarnings(warnAt.Add(-time.Second), 0)
	warnings := checkWarnings(warnAt, 1)
	if warnings[0].Session.ID != p.ID || warnings[0].TelegramID != 102 {
		t.Fatalf("wrong warning recipient: %+v", warnings)
	}
	checkWarnings(warnAt, 0)
	if err := db.ReleaseParkingWarning(ctx, p.ID, warnings[0].ClaimToken); err != nil {
		t.Fatal(err)
	}
	beforeExtension := checkWarnings(warnAt, 1)[0]
	p, err = editor.UpdateParking(ctx, p.ID, domain.UpdateParkingInput{ExtendMinutes: new(30)}, warnAt)
	if err != nil || p.WarnSentAt != nil || p.ExpiresAt == nil || *p.ExpiresAt != parkingTime(now.Add(time.Hour)) {
		t.Fatalf("extend: %+v, %v", p, err)
	}
	if _, err := editor.ClaimedParkingWarning(ctx, p.ID, beforeExtension.ClaimToken); !errors.Is(err, ErrNotFound) {
		t.Fatalf("claim survived timer extension: %v", err)
	}
	checkWarnings(now.Add(50*time.Minute), 1)
	input := domain.RecordParkingExpenseInput{AmountKopecks: 15000, Finish: true}
	p, e, created, err := editor.SaveParkingExpense(ctx, p.ID, input, "tap", now)
	if err != nil || !created || p.ExpenseID == nil || *p.ExpenseID != e.ID || p.EndedAt == nil ||
		e.Category != domain.Parking || e.CreatedBy == nil || e.CreatedBy.ID != scope.ActorID {
		t.Fatalf("save expense: %+v, %+v, %v, %v", p, e, created, err)
	}
	_, again, created, err := editor.RecordParkingExpense(ctx, p.ID, 20000, "", "", "", now)
	if err != nil || created || again.ID != e.ID || again.Amount != e.Amount {
		t.Fatalf("replay expense: %+v, %v, %v", again, created, err)
	}
	active, err := owner.ActiveParking(ctx)
	if err != nil || active != nil {
		t.Fatalf("active after finish: %+v, %v", active, err)
	}
}

func TestParkingWarningRecoversStaleClaim(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	start := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	p, _, err := car.StartParking(ctx, domain.StartParkingInput{DurationMinutes: new(30)}, nil, start)
	if err != nil {
		t.Fatal(err)
	}
	claim := func(at time.Time, count int) []DueParkingWarning {
		t.Helper()
		warnings, err := db.ClaimDueParkingWarnings(ctx, at, 1)
		if err != nil || len(warnings) != count {
			t.Fatalf("claims at %v: %+v, %v", at, warnings, err)
		}
		return warnings
	}
	due := start.Add(20 * time.Minute)
	first := claim(due, 1)[0]
	if first.ClaimToken == "" || first.Session.WarnSentAt != nil {
		t.Fatalf("unconfirmed claim: %+v", first)
	}
	claim(due.Add(119*time.Second), 0)
	recoveredAt := due.Add(2 * time.Minute)
	recovered := claim(recoveredAt, 1)[0]
	if recovered.ClaimToken == first.ClaimToken || recovered.Session.ID != p.ID {
		t.Fatalf("recovered claim: %+v", recovered)
	}
	if err := db.ConfirmParkingWarningSent(ctx, p.ID, first.ClaimToken, due); err != nil {
		t.Fatal(err)
	}
	if err := db.ReleaseParkingWarning(ctx, p.ID, first.ClaimToken); err != nil {
		t.Fatal(err)
	}
	current, err := car.ClaimedParkingWarning(ctx, p.ID, recovered.ClaimToken)
	if err != nil || current.WarnSentAt != nil {
		t.Fatalf("stale worker changed the current claim: %+v, %v", current, err)
	}
	if err := db.ConfirmParkingWarningSent(ctx, p.ID, recovered.ClaimToken, recoveredAt); err != nil {
		t.Fatal(err)
	}
	confirmed, err := car.ParkingByID(ctx, p.ID)
	if err != nil || confirmed.WarnSentAt == nil || *confirmed.WarnSentAt != parkingTime(recoveredAt) {
		t.Fatalf("confirmation: %+v, %v", confirmed, err)
	}
	claim(recoveredAt.Add(2*time.Minute), 0)
}
