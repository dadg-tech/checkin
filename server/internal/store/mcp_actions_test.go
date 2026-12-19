package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestMCPActionCommitAndStaleReminder(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	const today = "2026-12-11"
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.IntervalMonths, task.DueDate = "Масло", new(int64(1)), new(today)
	first, err := car.CreateMaintenance(ctx, task, today)
	if err != nil {
		t.Fatal(err)
	}
	second, err := other.CreateMaintenance(ctx, task, today)
	if err != nil {
		t.Fatal(err)
	}

	input := domain.PostponeMaintenanceInput{PostponeDays: new(int64(7))}
	const key = "postpone"
	if _, _, err := car.MCPPostponeMaintenance(ctx, second.ID, input, key, today); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign item was visible: %v", err)
	}
	// A receipt conflict at the end of the transaction must also roll back the schedule change.
	migrationExec(t, db, `CREATE TRIGGER reject_receipt BEFORE INSERT ON mcp_action_receipts
		BEGIN SELECT RAISE(ABORT, 'receipt unavailable'); END`)
	if _, _, err := car.MCPPostponeMaintenance(ctx, first.ID, input, key, today); err == nil {
		t.Fatal("failed receipt should abort the action")
	}
	migrationExec(t, db, "DROP TRIGGER reject_receipt")
	current, err := car.maintenanceForTest(ctx, first.ID)
	if err != nil || current.UpdatedAt != first.UpdatedAt {
		t.Fatalf("failed action changed item %+v, err=%v", current, err)
	}
	for _, op := range []struct {
		car *CarStore
		id  int64
	}{{car, first.ID}, {other, second.ID}} {
		if _, created, err := op.car.MCPPostponeMaintenance(ctx, op.id, input, key, today); err != nil || !created {
			t.Fatalf("postpone for car %d: created=%v, err=%v", op.car.scope.CarID, created, err)
		}
	}

	done := domain.CompleteMaintenanceInput{WorkInput: domain.WorkInput{DoneDate: today}}
	if _, _, err := car.CompleteMaintenanceVersion(ctx, first.ID, done, "done", domain.MaintenanceVersion(first)); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("accepted a button from before the schedule change: %v", err)
	}
	current, err = car.maintenanceForTest(ctx, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	version := domain.MaintenanceVersion(current)
	saved, created, err := car.CompleteMaintenanceVersion(ctx, first.ID, done, "done", version)
	if err != nil || !created || saved.Item.DueDate == nil || *saved.Item.DueDate != "2027-01-11" {
		t.Fatalf("completion %+v, created=%v, err=%v", saved, created, err)
	}
	replay, created, err := car.CompleteMaintenanceVersion(ctx, first.ID, done, "done", version)
	if err != nil || created || replay.Log.ID != saved.Log.ID {
		t.Fatalf("retry %+v, created=%v, err=%v", replay, created, err)
	}
	if _, _, err := car.CompleteMaintenanceVersion(ctx, first.ID, done, "different", version); !errors.Is(err, ErrStaleReminder) {
		t.Fatalf("accepted the previous cycle's button: %v", err)
	}
}
