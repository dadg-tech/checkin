package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestWorkshopsCarAndAuthorScope(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 301)
	other := provisionTestCar(t, db, 302)
	scope := owner.scope
	scope.Role = string(domain.RoleEditor)
	scope.ActorID = other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	ctx := t.Context()
	input := domain.WorkshopInput{Name: "Авто Дом", Rating: new(4)}

	if _, _, err := owner.CreateExpenseWithTemplate(ctx, domain.Expense{
		Category: domain.Service, Date: "2026-12-01", Source: domain.Manual, Amount: 120000, Comment: "Авто Дом",
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	first, err := owner.CreateWorkshop(ctx, input)
	if err != nil || first.CreatedBy == nil || first.CreatedBy.ID != owner.scope.UserID || first.VisitCount != 1 || first.TotalSpentKopecks != 120000 {
		t.Fatalf("owner workshop = %+v, %v", first, err)
	}
	second, err := editor.CreateWorkshop(WithActor(ctx, scope.ActorID), domain.WorkshopInput{Name: "Мастер"})
	if err != nil || second.CreatedBy == nil || second.CreatedBy.ID != scope.ActorID {
		t.Fatalf("editor workshop = %+v, %v", second, err)
	}
	if items, err := editor.Workshops(ctx, "2026-12-10"); err != nil || len(items) != 2 || items[0].ID != first.ID {
		t.Fatalf("editor list = %+v, %v", items, err)
	}
	if _, err := editor.UpdateWorkshop(ctx, first.ID, input); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("update another author's workshop: %v", err)
	}
	if err := editor.DeleteWorkshop(ctx, first.ID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("delete another author's workshop: %v", err)
	}
	if _, err := other.UpdateWorkshop(ctx, first.ID, input); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update another car's workshop: %v", err)
	}
	if items, err := other.Workshops(ctx, "2026-12-10"); err != nil || len(items) != 0 {
		t.Fatalf("other car list = %+v, %v", items, err)
	}
	if _, err := owner.UpdateWorkshop(ctx, second.ID, input); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := editor.DeleteWorkshop(ctx, second.ID); err != nil {
			t.Fatal(err)
		}
	}
}

func TestWorkshopsIncludeAllReceiptsForSharedVisit(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 303)
	ctx := t.Context()
	const day = "2026-12-01"
	saveReceipt := func(amount domain.Kopecks, comment string) int64 {
		t.Helper()
		expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
			Category: domain.Service, Date: day, Source: domain.Manual, Amount: amount, Comment: comment,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		return expense.ID
	}
	first := saveReceipt(120000, "")
	second := saveReceipt(50000, "Авто Дом")
	third := saveReceipt(30000, "")
	firstLog := insertLinkedLog(t, car, nil, day, nil)
	secondLog := insertLinkedLog(t, car, nil, day, nil)
	migrationExec(t, db, `
		INSERT INTO service_log_payments (car_id, service_log_id, expense_id)
		VALUES (?1, ?2, ?4), (?1, ?3, ?4);
		INSERT INTO pilot_additional_payments (car_id, service_log_id, expense_id)
		VALUES (?1, ?2, ?5), (?1, ?2, ?6);
	`, car.scope.CarID, firstLog, secondLog, first, second, third)
	summary, err := car.CreateWorkshop(ctx, domain.WorkshopInput{Name: "Авто Дом"})
	if err != nil || summary.VisitCount != 1 || summary.TotalSpentKopecks != 200000 {
		t.Fatalf("visit with split receipts: %+v, %v", summary, err)
	}
}
