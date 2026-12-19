package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func TestGeneratedExpensesUseCarLedger(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	if _, err := db.DB.ExecContext(ctx, "UPDATE cars SET currency='EUR' WHERE id=?", car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	today := domain.Today()
	now := time.Now()
	check := func(id int64, amount domain.Kopecks) {
		t.Helper()
		saved, err := car.ExpenseByID(ctx, id)
		if err != nil || saved.Amount != amount || saved.LedgerCurrency != "EUR" || saved.Exchange != nil {
			t.Fatalf("expected %d EUR cents on expense %d, got %+v, %v", amount, id, saved, err)
		}
	}
	template, _, err := car.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Permit", Category: domain.Parking, Amount: new(domain.Kopecks(1532)),
		RecurrenceKind: "monthly", RecurrenceDay: new(now.Day()),
	}, "template")
	if err != nil || template.NextDueDate == nil {
		t.Fatalf("template: %+v %v", template, err)
	}
	due := *template.NextDueDate
	id, created, err := car.ConfirmRecurringTemplate(ctx, template.ID, "confirm", due, "", now)
	if err != nil || !created {
		t.Fatalf("confirm: %v %v", created, err)
	}
	check(id, 1532)
	replay, created, err := car.ConfirmRecurringTemplate(ctx, template.ID, "confirm", due, "", now)
	if err != nil || created || replay != id {
		t.Fatalf("replay: %d %v %v", replay, created, err)
	}

	item, created, err := car.CreateSupply(ctx, domain.CreateSupplyInput{
		Name: "Oil", Location: domain.SupplyGarage, Unit: domain.SupplyMilliliters,
		Quantity: 1000, PurchaseDate: today, Amount: new(domain.Kopecks(1821)),
	}, "supply")
	if err != nil || !created || item.ExpenseID == nil {
		t.Fatalf("supply: %+v %v", item, err)
	}
	check(*item.ExpenseID, 1821)

	result, created, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Inspection",
		WorkInput: domain.WorkInput{DoneDate: today, Amount: new(domain.Kopecks(3650))},
	}, "service")
	if err != nil || !created || result.Expense == nil || result.Log.ExpenseID == nil || result.Expense.LedgerCurrency != "EUR" {
		t.Fatalf("service: %+v %v", result, err)
	}
	check(*result.Log.ExpenseID, 3650)

	planID := insertPlanItem(t, car, "Filter", &today, nil, nil)
	completion, created, err := car.CompleteMaintenance(ctx, planID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: today, Amount: new(domain.Kopecks(1300))},
	}, "completion", today, nil)
	if err != nil || !created || completion.Expense == nil {
		t.Fatalf("completion: %+v %v", completion, err)
	}
	check(completion.Expense.ID, 1300)
	issue, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Rattle", ReportedDate: today, Severity: domain.SeverityMedium})
	if err != nil {
		t.Fatal(err)
	}
	resolution, created, err := car.ResolveIssue(ctx, issue.ID, domain.ResolveIssueInput{
		WorkInput: domain.WorkInput{DoneDate: today, Amount: new(domain.Kopecks(2860))},
	}, "resolution", today)
	if err != nil || !created || resolution.Expense == nil {
		t.Fatalf("issue: %+v %v", resolution, err)
	}
	check(resolution.Expense.ID, 2860)

	scope := car.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 102).scope.UserID
	editor := grantTestEditor(t, db, scope)
	editCtx := WithActor(t.Context(), scope.ActorID)
	parking, _, err := editor.StartParking(editCtx, domain.StartParkingInput{SpotNote: "P2"}, nil, now)
	if err != nil {
		t.Fatal(err)
	}
	_, charge, created, err := editor.RecordParkingExpense(editCtx, parking.ID, 870, today, "", "parking", now)
	if err != nil || !created || charge.CreatedBy == nil || charge.CreatedBy.ID != scope.ActorID {
		t.Fatalf("parking: %+v %v", charge, err)
	}
	check(charge.ID, 870)

	tx, err := db.DB.BeginTx(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback()
	work := domain.WorkInput{DoneDate: today, Amount: new(domain.Kopecks(3500))}
	ids, err := car.preparePilotPayments(ctx, tx, pilot.Request{Draft: pilot.Draft{Kind: "issue"}, Title: "Brakes"}, &work, []pilot.Payment{{Amount: 1000}, {Amount: 2500}})
	if err != nil || len(ids) != 1 || work.ExpenseID == nil {
		t.Fatalf("split payment: %v %v", ids, err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	check(*work.ExpenseID, 1000)
	check(ids[0], 2500)

	// A standalone request using the same category and template still needs
	// its own currency. The template ID alone never authorizes relabeling.
	for _, code := range []string{"", "USD", "RUB"} {
		_, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: today, Amount: 1532, Category: domain.Parking, Source: domain.Manual, LedgerCurrency: code}, "direct", &template.ID)
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != "ledgerCurrency" {
			t.Fatalf("accepted %q on EUR car: %v", code, err)
		}
	}
}
