package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestDocumentPaymentRollsBackWithScheduleAndReplaysOnce(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Title: "ОСАГО", Kind: domain.MaintenanceDocument, IntervalKm: new(int64(1000)), DueOdometerKm: new(int64(10000)),
	}, visitDay)
	if err != nil {
		t.Fatal(err)
	}
	input := domain.CompleteMaintenanceInput{WorkInput: domain.WorkInput{
		DoneDate: visitDay, Amount: new(domain.Kopecks(120000)), OdometerKm: new(int64(9999500)),
	}}
	complete := func() (CompleteMaintenanceResult, bool, error) {
		return car.CompleteMaintenance(ctx, item.ID, input, "renew", visitDay, nil)
	}
	// The derived next mileage exceeds the limit after creating the log and payment.
	if _, created, err := complete(); err == nil || created {
		t.Fatalf("invalid schedule: created=%t, %v", created, err)
	}
	if expenses, err := car.Expenses(ctx, ""); err != nil || len(expenses) != 0 {
		t.Fatalf("payment survived rollback: %+v, %v", expenses, err)
	}
	input.OdometerKm = new(int64(10500))
	result, created, err := complete()
	if err != nil || !created || result.Expense == nil || result.Expense.Category != domain.Insurance ||
		result.Log.Kind != domain.LogDocument || result.Log.ExpenseID == nil || *result.Log.ExpenseID != result.Expense.ID ||
		result.Item.DueOdometerKm == nil || *result.Item.DueOdometerKm != 11500 {
		t.Fatalf("completion: %+v, %v", result, err)
	}
	if replay, created, err := complete(); err != nil || created || replay.Log.ID != result.Log.ID || replay.Expense == nil || replay.Expense.ID != result.Expense.ID {
		t.Fatalf("replay: %+v, %v", replay, err)
	}
	if expenses, err := car.Expenses(ctx, ""); err != nil || len(expenses) != 1 {
		t.Fatalf("payments: %+v, %v", expenses, err)
	}
}
