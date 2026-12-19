package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestRetrofitMigrationPreservesPaymentsAndUnrelatedReceipts(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 49)
	car := migrationCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	id := migrationValue[int64](t, db, `INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2026-03-01', 'service', 320001, '', '') RETURNING id`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO mcp_action_receipts (car_id, request_key, request_digest, result_id)
		VALUES (?, 'http:other:key', X'01', ?)`, car.scope.CarID, id)
	if _, err := provider.UpTo(ctx, 50); err != nil {
		t.Fatal(err)
	}
	projectID := migrationValue[int64](t, db, `INSERT INTO retrofit_projects
		(car_id, created_by_user_id, title, status, notes, items)
		VALUES (?, ?, 'Камера', 'planned', '', '[]') RETURNING id`, car.scope.CarID, car.scope.UserID)
	migrationExec(t, db, `INSERT INTO retrofit_project_expenses (car_id, project_id, expense_id)
		VALUES (?, ?, ?)`, car.scope.CarID, projectID, id)
	migrationExec(t, db, `INSERT INTO mcp_action_receipts (car_id, request_key, request_digest, result_id)
		VALUES (?, 'http:retrofit:key', X'02', ?)`, car.scope.CarID, projectID)
	if _, err := provider.DownTo(ctx, 49); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if amount := migrationValue[int64](t, db, "SELECT amount_kopecks FROM expenses WHERE id = ?", id); amount != 320001 {
		t.Fatalf("payment after downgrade: %d", amount)
	}
	if keys := migrationValue[string](t, db, "SELECT group_concat(request_key) FROM mcp_action_receipts"); keys != "http:other:key" {
		t.Fatalf("remaining receipt keys: %q", keys)
	}
}

func TestRetrofitEditorKeepsOwnerPayment(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 888).scope.UserID
	editor := grantTestEditor(t, db, scope)
	ownerCtx, editorCtx := WithActor(ctx, owner.scope.UserID), WithActor(ctx, scope.ActorID)
	payment := orderForTest(t, ownerCtx, owner).ExpenseID

	original := RetrofitProjectInput{Title: "Камера", Status: "planned", Items: []RetrofitItem{}, ExpenseIDs: []int64{}}
	project, _, err := editor.CreateRetrofitProject(editorCtx, original, "camera")
	if err != nil {
		t.Fatal(err)
	}
	input := original
	input.ExpenseIDs = []int64{payment}
	if _, err := editor.UpdateRetrofitProject(editorCtx, project.ID, input, project.Version); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor attached owner's payment: %v", err)
	}
	linked, err := owner.UpdateRetrofitProject(ownerCtx, project.ID, input, project.Version)
	if err != nil {
		t.Fatal(err)
	}
	input.Status = "in_progress"
	edited, err := editor.UpdateRetrofitProject(editorCtx, project.ID, input, linked.Version)
	if err != nil || len(edited.Expenses) != 1 || edited.Expenses[0].ID != payment {
		t.Fatalf("editing without changing links: %+v, %v", edited, err)
	}
	input.ExpenseIDs = []int64{}
	if _, err := editor.UpdateRetrofitProject(editorCtx, project.ID, input, edited.Version); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor detached owner's payment: %v", err)
	}
	if err := editor.DeleteRetrofitProject(editorCtx, project.ID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor deleted owner's link with the project: %v", err)
	}
	if _, err := owner.UpdateRetrofitProject(ownerCtx, project.ID, input, edited.Version); err != nil {
		t.Fatal(err)
	}
	if err := editor.DeleteRetrofitProject(editorCtx, project.ID); err != nil {
		t.Fatal(err)
	}
	if _, created, err := editor.CreateRetrofitProject(editorCtx, original, "camera"); created || !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("replayed create after deletion: created=%t, %v", created, err)
	}
}

func TestRetrofitLinkConflictRollsBackAndReplayKeepsEdits(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	original := RetrofitProjectInput{Title: "Свет", Status: "planned", Items: []RetrofitItem{}, ExpenseIDs: []int64{}}
	project, _, err := car.CreateRetrofitProject(ctx, original, "light")
	if err != nil {
		t.Fatal(err)
	}
	other := original
	other.Title, other.ExpenseIDs = "Камера", []int64{orderForTest(t, ctx, car).ExpenseID}
	if _, _, err := car.CreateRetrofitProject(ctx, other, "camera"); err != nil {
		t.Fatal(err)
	}
	input := original
	input.Title, input.ExpenseIDs = "Фары", []int64{orderForTest(t, ctx, car).ExpenseID}
	edited, err := car.UpdateRetrofitProject(ctx, project.ID, input, project.Version)
	if err != nil || edited.Version != project.Version+1 {
		t.Fatalf("update: %+v, %v", edited, err)
	}
	if _, err := car.UpdateRetrofitProject(ctx, project.ID, original, project.Version); !errors.Is(err, ErrRetrofitConflict) {
		t.Fatalf("stale edit: %v", err)
	}
	// Try to replace the original link with one free payment and one already in use.
	other.ExpenseIDs = []int64{orderForTest(t, ctx, car).ExpenseID, other.ExpenseIDs[0]}
	if _, err := car.UpdateRetrofitProject(ctx, project.ID, other, edited.Version); !errors.Is(err, ErrRetrofitExpenseTaken) {
		t.Fatalf("reused payment: %v", err)
	}
	replayed, created, err := car.CreateRetrofitProject(ctx, original, "light")
	if err != nil || created || replayed.ID != project.ID || replayed.Version != edited.Version || replayed.Title != input.Title ||
		len(replayed.Expenses) != 1 || replayed.Expenses[0].ID != input.ExpenseIDs[0] {
		t.Fatalf("replay after failed edits: %+v, created=%t, %v", replayed, created, err)
	}
}
