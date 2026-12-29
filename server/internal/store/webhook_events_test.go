package store

import (
	"encoding/json"
	"slices"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func subscribeJournal(t *testing.T, db *Store, car *CarStore, filter *int64) func(...string) []domain.WebhookDelivery {
	t.Helper()
	hook, err := db.CreateWebhook(t.Context(), car.scope.UserID, WebhookInput{URL: "https://hooks.example.test/events", CarID: filter, Events: domain.WebhookEvents}, "encrypted")
	if err != nil {
		t.Fatal(err)
	}
	return func(want ...string) []domain.WebhookDelivery {
		t.Helper()
		items, err := db.WebhookDeliveries(t.Context(), car.scope.UserID, hook.ID)
		if err != nil {
			t.Fatal(err)
		}
		slices.Reverse(items)
		var got []string
		for _, d := range items {
			got = append(got, d.EventType)
			var envelope struct {
				Data map[string]any `json:"data"`
			}
			if err := json.Unmarshal(d.Payload, &envelope); err != nil {
				t.Fatal(err)
			}
			for key := range envelope.Data {
				switch key {
				case "id", "carId", "date", "category", "amountMinor", "currency", "liters", "odometerKm", "createdAt", "updatedAt", "refundOfExpenseId", "batchLimitReached":
				default:
					t.Fatalf("unexpected webhook field %q", key)
				}
			}
		}
		if !slices.Equal(got, want) {
			t.Fatalf("events = %v, want %v", got, want)
		}
		return items
	}
}

func TestWebhookFamilyReceiptAndCurrentAccess(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 97211)
	other := provisionTestCar(t, db, 97212)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	ctx := WithActor(t.Context(), scope.ActorID)
	check := subscribeJournal(t, db, owner, nil)
	foreign := subscribeJournal(t, db, other, nil)
	filtered := subscribeJournal(t, db, owner, new(int64(scope.CarID)))
	rows := []domain.Expense{
		{Date: "2026-01-01", Category: domain.Fuel, Amount: 50000, LitersML: new(int64(12500)), OdometerKm: new(int64(100)), Comment: "private note", Source: domain.Manual},
		{Date: "2026-01-01", Category: domain.Wash, Amount: 200, Source: domain.Manual},
	}
	if _, _, err := editor.CreateReceiptExpenses(ctx, "bad", [32]byte{}, []domain.Expense{rows[0], {}}); err == nil {
		t.Fatal("expected rollback")
	}
	check()
	for range 2 {
		if _, _, err := editor.CreateReceiptExpenses(ctx, "receipt", [32]byte{}, rows); err != nil {
			t.Fatal(err)
		}
	}
	foreign()
	items := check("expense.created", "expense.created", "odometer.updated")
	filtered("expense.created", "expense.created", "odometer.updated")
	var env struct{ Data recordWebhookData }
	if err := json.Unmarshal(items[0].Payload, &env); err != nil || env.Data.Amount == nil || *env.Data.Amount != 50000 || env.Data.Currency != "RUB" || env.Data.Liters == nil || *env.Data.Liters != 12.5 || env.Data.CarID != scope.CarID {
		t.Fatalf("expense = %s, %v", items[0].Payload, err)
	}
	now := WebhookTime(time.Now().Add(time.Hour))
	if jobs, err := db.DueWebhookDeliveries(ctx, now, 50); err != nil || len(jobs) != 6 {
		t.Fatalf("due = %d, %v", len(jobs), err)
	}
	migrationExec(t, db, "UPDATE cars SET archived_at = ? WHERE id = ?", now, scope.CarID)
	check()
	if jobs, err := db.DueWebhookDeliveries(ctx, now, 50); err != nil || len(jobs) != 0 {
		t.Fatalf("archived due = %d, %v", len(jobs), err)
	}
	if claimed, err := db.ClaimWebhookDelivery(ctx, items[0].ID, now, now); err != nil || claimed {
		t.Fatalf("archived claim = %t, %v", claimed, err)
	}
}

func TestWebhookServiceTripAndRestore(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97213)
	ctx := WithActor(t.Context(), car.scope.UserID)
	check := subscribeJournal(t, db, car, nil)
	for range 2 {
		if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{Kind: domain.LogRepair, Title: "private title", WorkInput: domain.WorkInput{
			DoneDate: "2026-01-01", OdometerKm: new(int64(100)), Amount: new(domain.Kopecks(20000)), Comment: "private note"}}, "repair"); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if _, _, err := car.StartTrip(ctx, StartTripInput{Name: "private", OdometerKm: 120}, "trip"); err != nil {
			t.Fatal(err)
		}
	}
	check("expense.created", "odometer.updated", "service.completed", "odometer.updated")
	id, _, err := car.MCPAddExpense(ctx, ExpenseChanges{Date: new("2026-02-01"), Category: new(domain.Wash), Amount: new(domain.Kopecks(500))}, "wash")
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, _, err := car.MCPUpdateExpense(ctx, id, ExpenseChanges{Amount: new(domain.Kopecks(600))}, "edit"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := car.UpdateExpense(ctx, id, func(e *domain.Expense) error { return nil }); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPDeleteExpense(ctx, id, "delete"); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, _, err := car.MCPRestoreRecord(ctx, RecordTypeExpense, id, "restore"); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := car.DeleteExpenseWithAttachments(ctx, id); err != nil {
		t.Fatal(err)
	}
	check("expense.created", "odometer.updated", "service.completed", "odometer.updated", "expense.created", "expense.updated", "expense.deleted", "expense.created", "expense.deleted")
}

func TestWebhookBoundedImportAndBankUndo(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97214)
	ctx := WithActor(t.Context(), car.scope.UserID)
	check := subscribeJournal(t, db, car, nil)
	var rows []domain.Expense
	var want []string
	for i := range importWebhookLimit + 5 {
		rows = append(rows, domain.Expense{Date: "2026-01-01", Category: domain.Wash, Source: domain.Manual, Amount: domain.Kopecks(100 + i), OdometerKm: new(int64(100 + i))})
		if i < importWebhookLimit {
			want = append(want, "expense.created")
		}
	}
	if result, err := car.ImportExpenses(ctx, rows, false); err != nil || result.Imported != len(rows) {
		t.Fatalf("import = %+v, %v", result, err)
	}
	want = append(want, "odometer.updated")
	check(want...)
	bank, err := car.ImportBank(ctx, "bank", []domain.BankItem{bankPurchase("a"), bankPurchase("a")})
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := car.UndoBank(ctx, bank.Batch.ID); err != nil {
			t.Fatal(err)
		}
	}
	check(append(want, "expense.created", "expense.deleted")...)
}

func TestWebhookTelegramFollowUpAndUndo(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	other := secondIntakeCar(t, db, car)
	excluded := subscribeJournal(t, db, car, new(int64(other.scope.CarID)))
	check := subscribeJournal(t, db, car, new(int64(car.scope.CarID)))
	const date = "2026-01-15"
	batch, err := car.SaveTelegramIntake(ctx, 777, 51, domain.IntakeData{
		Source: domain.Voice, Date: date, Category: domain.Fuel, Amount: 85000,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.SaveTelegramPhotoReading(ctx, 777, 52, 42000, date, true); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, batch.BatchID); err != nil {
		t.Fatal(err)
	}
	items := check("expense.created", "expense.updated", "odometer.updated", "expense.deleted", "odometer.updated")
	var env struct{ Data odometerWebhookData }
	if err := json.Unmarshal(items[4].Payload, &env); err != nil || env.Data.OdometerKm != 0 || env.Data.Date != nil {
		t.Fatalf("reset = %s, %v", items[4].Payload, err)
	}
	excluded()
}

func TestWebhookReceiptLimitAndRefund(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97215)
	ctx := WithActor(t.Context(), car.scope.UserID)
	check := subscribeJournal(t, db, car, nil)
	var rows []domain.Expense
	var want []string
	for i := range importWebhookLimit + 5 {
		rows = append(rows, domain.Expense{Date: "2026-01-01", Category: domain.Wash, Source: domain.Manual, Amount: domain.Kopecks(100 + i)})
		if i < importWebhookLimit {
			want = append(want, "expense.created")
		}
	}
	saved, _, err := car.CreateReceiptExpenses(ctx, "long receipt", [32]byte{}, rows)
	if err != nil || len(saved) != len(rows) {
		t.Fatalf("receipt = %d, %v", len(saved), err)
	}
	data := func(d domain.WebhookDelivery) recordWebhookData {
		t.Helper()
		var env struct{ Data recordWebhookData }
		if err := json.Unmarshal(d.Payload, &env); err != nil {
			t.Fatal(err)
		}
		return env.Data
	}
	for i, d := range check(want...) {
		if got := data(d); got.LimitReached != (i == importWebhookLimit-1) || got.RefundOf != nil {
			t.Fatalf("event %d = %+v", i, got)
		}
	}
	refund := domain.Expense{Date: "2026-01-02", Category: domain.Wash, Source: domain.Manual, Amount: 50, RefundOfExpenseID: &saved[0].ID, RefundReason: "returned"}
	if _, _, err := car.CreateReceiptExpenses(ctx, "refund", [32]byte{1}, []domain.Expense{refund}); err != nil {
		t.Fatal(err)
	}
	items := check(append(want, "expense.created")...)
	if got := data(items[len(items)-1]); got.RefundOf == nil || *got.RefundOf != saved[0].ID || got.LimitReached {
		t.Fatalf("refund = %+v", got)
	}
}
