package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestLegacyRecordReplaysIntoReceipt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	hash := [32]byte{1, 2, 3}
	otherHash := [32]byte{4, 5, 6}

	expense := domain.Expense{Date: "2026-12-01", Category: domain.Fuel, Amount: 100000, Source: domain.Manual, IsFullTank: true}
	saved, created, err := car.CreateExpenseWithTemplate(ctx, expense, "legacy-expense", nil)
	if err != nil || !created {
		t.Fatalf("legacy expense: created=%t err=%v", created, err)
	}
	replayed, created, err := car.CreateExpenseWithReceipt(ctx, expense, "legacy-expense", nil, nil, nil, hash, nil)
	if err != nil || created || replayed.ID != saved.ID {
		t.Fatalf("legacy expense replay: %+v created=%t err=%v", replayed, created, err)
	}
	if _, _, err := car.CreateExpenseWithReceipt(ctx, expense, "legacy-expense", nil, nil, nil, otherHash, nil); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("legacy expense different payload: %v", err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM idempotency_receipts WHERE operation = ? AND idempotency_key = ?", IdempotencyExpenseCreate, "legacy-expense"); count != 1 {
		t.Fatalf("legacy expense receipts = %d", count)
	}

	odometer := int64(50000)
	symptom := domain.Symptom{Date: "2026-12-01", OdometerKm: &odometer, Note: "Стук"}
	savedSymptom, created, err := car.CreateSymptom(ctx, symptom, "legacy-symptom", "engine")
	if err != nil || !created {
		t.Fatalf("legacy symptom: created=%t err=%v", created, err)
	}
	replayedSymptom, created, err := car.CreateSymptomWithReceipt(ctx, symptom, "legacy-symptom", hash, 0, "engine")
	if err != nil || created || replayedSymptom.ID != savedSymptom.ID {
		t.Fatalf("legacy symptom replay: %+v created=%t err=%v", replayedSymptom, created, err)
	}
	changed := symptom
	changed.Note = "Другой"
	if _, _, err := car.CreateSymptomWithReceipt(ctx, changed, "legacy-symptom", otherHash, 0, "engine"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("legacy symptom changed note: %v", err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM idempotency_receipts WHERE operation = ? AND idempotency_key = ?", IdempotencySymptomCreate, "legacy-symptom"); count != 1 {
		t.Fatalf("legacy symptom receipts = %d", count)
	}
}
