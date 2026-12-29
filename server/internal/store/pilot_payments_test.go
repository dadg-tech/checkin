package store

import (
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func TestPilotSplitPaymentsOnLinkedIssue(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	enablePartners(t, db)
	owner := provisionTestCar(t, db, 81)
	other := provisionTestCar(t, db, 82)
	ctx := WithActor(t.Context(), owner.scope.UserID)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	editorCtx := WithActor(ctx, other.scope.UserID)
	today := pilot.Now()[:10]
	yesterday := domain.AddCalendarDays(today, -1)
	item := insertPlanItem(t, owner, "Проверка тормозов", &today, nil, nil)
	issue, err := owner.CreateIssue(ctx, domain.CarIssue{
		Title: "Скрип", ReportedDate: yesterday, Severity: domain.SeverityMedium, MaintenanceItemID: &item,
	})
	if err != nil {
		t.Fatal(err)
	}
	visits := owner.Pilot(testPartners)
	r, _, err := visits.Create(ctx, pilot.Draft{Kind: "issue", SourceID: issue.ID, Partners: []string{"shop"}}, "issue")
	if err != nil {
		t.Fatal(err)
	}
	report := pilot.Report{Date: today, Amount: 200000, Details: "Проверили тормоза"}
	seedPilotOffer(t, owner, r.ID, pilot.Offer{
		Partner: testPartners[0], Slot: domain.AddCalendarDays(today, 1) + "T12:00",
		Turnkey: report.Amount, Details: report.Details,
	})
	if _, err := visits.Action(ctx, r.ID, "book", testPilotChoice(t, owner, r.ID), pilot.Confirm{}); err != nil {
		t.Fatal(err)
	}
	seedPilotReport(t, owner, r.ID, report)
	km := int64(42000)
	makePayment := func(car *CarStore, date string, amount domain.Kopecks, odometer *int64) pilot.Payment {
		t.Helper()
		e, _, err := car.CreateExpenseWithTemplate(editorCtx, domain.Expense{
			Date: date, Category: domain.Service, Amount: amount, IsFullTank: true, Source: domain.Manual, OdometerKm: odometer,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		return pilot.Payment{ExpenseID: e.ID, Amount: int64(amount)}
	}
	foreign := makePayment(other, today, 200000, nil)
	prepaid := makePayment(editor, yesterday, 50000, nil)
	paid := makePayment(editor, today, 100000, &km)
	confirm := func(payments []pilot.Payment) (pilot.Request, error) {
		return visits.Action(ctx, r.ID, "confirm", pilot.Option{}, pilot.Confirm{
			Report: report, Payments: payments, OdometerKm: &km, AcceptChanges: true,
		})
	}
	for name, lines := range map[string][]pilot.Payment{
		"empty":     {},
		"underpaid": {paid},
		"overpaid":  {paid, {Amount: 100001}},
		"foreign":   {foreign},
		"duplicate": {paid, paid},
		"negative":  {{ExpenseID: -1, Amount: 200000}},
		"stale":     {{ExpenseID: paid.ExpenseID, Amount: 200000}},
		"guessed":   {{Amount: 100000}, {ExpenseID: paid.ExpenseID + 1, Amount: 100000}},
	} {
		if _, err := confirm(lines); err == nil {
			t.Fatalf("accepted %s payment", name)
		}
	}
	lines := []pilot.Payment{prepaid, {Amount: 50000}, paid}
	removeFault := installFaultTrigger(t, db, "fail_link", "pilot_additional_payments", "INSERT", "")
	if _, err := confirm(lines); err == nil {
		t.Fatal("expected link failure")
	}
	removeFault()
	if n := migrationValue[int](t, db, `SELECT (SELECT count(*) FROM service_logs)
		+ (SELECT count(*) FROM expenses) + (SELECT count(*) FROM service_payment_links)`); n != 3 {
		t.Fatalf("partial confirmation after failure, row count = %d", n)
	}
	if open, err := owner.Issues(ctx, "open"); err != nil || len(open) != 1 {
		t.Fatalf("issue was resolved after rollback: %+v %v", open, err)
	}
	if date := migrationValue[string](t, db, "SELECT COALESCE(last_done_date,'') FROM maintenance_items WHERE id=?", item); date != "" {
		t.Fatalf("maintenance changed after rollback: %s", date)
	}
	journal := subscribeJournal(t, db, owner, nil)
	saved, err := confirm(lines)
	if err != nil || len(saved.Payments) != 3 || !slices.Contains(saved.Payments, prepaid) || !slices.Contains(saved.Payments, paid) {
		t.Fatalf("missing linked payments: %+v %v", saved, err)
	}
	events := journal("expense.created", "service.completed")
	var completed struct{ Data recordWebhookData }
	if err := json.Unmarshal(events[1].Payload, &completed); err != nil || completed.Data.Amount == nil || int64(*completed.Data.Amount) != report.Amount {
		t.Fatalf("split visit event = %s, %v", events[1].Payload, err)
	}
	if replay, err := confirm(lines); err != nil || replay.LogID != saved.LogID || !slices.Equal(saved.Payments, replay.Payments) {
		t.Fatalf("replayed visit: %+v %v", replay, err)
	}
	garage, err := owner.ServiceMap(ctx)
	if err != nil || len(garage.Expenses) != 0 || len(garage.Logs) != 1 || garage.Logs[0].Amount == nil || *garage.Logs[0].Amount != 200000 {
		t.Fatalf("service map: %+v %v", garage, err)
	}
	if amt := migrationValue[int64](t, db, "SELECT amount_kopecks FROM service_logs WHERE id=?", saved.LogID); amt != report.Amount {
		t.Fatalf("stored total = %d", amt)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM odometer_readings"); n != 1 {
		t.Fatalf("duplicated mileage readings: %d", n)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM warranties"); n != 0 {
		t.Fatalf("invented warranty: %d", n)
	}
	if date := migrationValue[string](t, db, "SELECT last_done_date FROM maintenance_items WHERE id=?", item); date != today {
		t.Fatalf("linked maintenance unfinished: %s", date)
	}
	if total := migrationValue[int64](t, db, paidWork(db.IsPostgres())+`
		SELECT sum(e.amount_kopecks) FROM paid_work p JOIN expenses e ON e.id=p.expense_id
		WHERE p.maintenance_item_id=?2`, owner.scope.CarID, item); total != report.Amount {
		t.Fatalf("payments attributed to maintenance: %d", total)
	}
	if date := migrationValue[string](t, db, "SELECT entry_date FROM expenses WHERE id=?", prepaid.ExpenseID); date != yesterday {
		t.Fatalf("prepayment date changed: %s", date)
	}
	for _, p := range saved.Payments {
		if _, err := editor.DeleteExpenseWithAttachments(editorCtx, p.ExpenseID); !errors.Is(err, ErrRecordForbidden) {
			t.Fatalf("editor could delete owner's payment %d: %v", p.ExpenseID, err)
		}
		if _, _, err := owner.CreateServiceLog(ctx, domain.CreateServiceLogInput{
			Title: "Повтор", Kind: domain.LogRepair, WorkInput: domain.WorkInput{DoneDate: today, ExpenseID: &p.ExpenseID},
		}, "reuse"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("could reuse payment %d: %v", p.ExpenseID, err)
		}
	}
	if _, err := owner.DeleteExpenseWithAttachments(ctx, paid.ExpenseID); err != nil {
		t.Fatal(err)
	}
	garage, err = owner.ServiceMap(ctx)
	if err != nil || len(garage.Expenses) != 0 || len(garage.Logs) != 1 || garage.Logs[0].Amount == nil || *garage.Logs[0].Amount != 100000 {
		t.Fatalf("remaining payments after deleting primary: %+v %v", garage, err)
	}
	if replay, err := confirm(lines); err != nil || replay.LogID != saved.LogID || len(replay.Payments) != 2 || slices.Contains(replay.Payments, paid) {
		t.Fatalf("a retry recreated a deleted payment: %+v %v", replay, err)
	}
	if _, err := owner.DeleteServiceLogWithAttachments(ctx, saved.LogID); err != nil {
		t.Fatal(err)
	}
	if n := migrationValue[int](t, db, "SELECT count(*) FROM service_payment_links"); n != 0 {
		t.Fatalf("dangling links after deleting the job: %d", n)
	}
	assertMigrationForeignKeys(t, db)
}

func TestPilotPaymentChoices(t *testing.T) {
	t.Parallel()
	for name, amounts := range map[string][]int64{
		"one existing": {200000}, "several new": {150000, 50000},
	} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			db := openStoreForCarTest(t)
			enablePartners(t, db)
			car := provisionTestCar(t, db, 11)
			visits := car.Pilot(testPartners)
			today := pilot.Now()[:10]
			item := insertPlanItem(t, car, "Диагностика", &today, nil, nil)
			r, _, err := visits.Create(ctx, pilot.Draft{Kind: "maintenance", SourceID: item, Partners: []string{"shop"}}, "visit")
			if err != nil {
				t.Fatal(err)
			}
			report := pilot.Report{Date: today, Details: r.Title, Amount: 200000}
			seedPilotOffer(t, car, r.ID, pilot.Offer{
				Partner: testPartners[0], Slot: domain.AddCalendarDays(today, 1) + "T12:00", Turnkey: report.Amount,
			})
			if _, err := visits.Action(ctx, r.ID, "book", testPilotChoice(t, car, r.ID), pilot.Confirm{}); err != nil {
				t.Fatal(err)
			}
			seedPilotReport(t, car, r.ID, report)
			input := pilot.Confirm{Report: report}
			for _, amount := range amounts {
				payment := pilot.Payment{Amount: amount}
				if len(amounts) == 1 {
					payment.ExpenseID = recordPayment(t, car, today, domain.Service, domain.Kopecks(amount)).ID
					// A matching expense appeared since the client read the board.
					stale := pilot.Confirm{Report: report, Payments: []pilot.Payment{{Amount: amount}}}
					if _, err := visits.Action(ctx, r.ID, "confirm", pilot.Option{}, stale); !errors.Is(err, ErrServicePaymentsChanged) {
						t.Fatalf("matching payment appeared during review: %v", err)
					}
				}
				input.Payments = append(input.Payments, payment)
			}
			saved, err := visits.Action(ctx, r.ID, "confirm", pilot.Option{}, input)
			if err != nil || len(saved.Payments) != len(amounts) {
				t.Fatalf("payment choices: %+v %v", saved, err)
			}
			if len(amounts) == 1 && saved.Payments[0] != input.Payments[0] {
				t.Fatalf("payment was replaced: %+v", saved.Payments)
			}
			if expenses, err := car.Expenses(ctx, ""); err != nil || len(expenses) != len(amounts) {
				t.Fatalf("expenses: %+v %v", expenses, err)
			}
		})
	}
}
