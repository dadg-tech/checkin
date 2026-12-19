package store

import (
	"errors"
	"fmt"
	"slices"
	"testing"

	"checkin/server/internal/domain"
)

func TestServiceMapMigrationKeepsFullHistory(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 31)
	ctx := t.Context()
	car := migrationCar(t, db, 101)
	const count = 105
	for i := 1; i <= count; i++ {
		title := fmt.Sprintf("Работа %d", i)
		migrationExec(t, db, `INSERT INTO service_logs (car_id, kind, title, done_date, created_at, updated_at)
			VALUES (?, 'repair', ?, '2022-10-01', '2022-10-01', '2022-10-01')`, car.scope.CarID, title)
		migrationExec(t, db, `INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
			VALUES (?, '2021-09-01', 'service', ?, ?, '2021-09-01', '2021-09-01')`, car.scope.CarID, i, title)
	}
	if _, err := provider.UpTo(ctx, 32); err != nil {
		t.Fatal(err)
	}
	checkHistory := func() {
		t.Helper()
		logs := migrationValue[int](t, db, `SELECT count(*) FROM service_logs WHERE car_id = ? AND service_zones = '[]'`, car.scope.CarID)
		expenses := migrationValue[int](t, db, `SELECT count(*) FROM expenses WHERE car_id = ? AND service_zones = '[]'`, car.scope.CarID)
		if logs != count || expenses != count {
			t.Fatalf("migration kept %d logs and %d expenses without assignments", logs, expenses)
		}
	}
	checkHistory()
	migrationExec(t, db, `UPDATE service_logs SET service_zones = '["body"]' WHERE car_id = ? AND title = 'Работа 1'`, car.scope.CarID)
	if _, err := provider.DownTo(ctx, 31); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int](t, db, "SELECT COUNT(*) FROM service_logs"); got != count {
		t.Fatalf("downgraded work count = %d", got)
	}
	if _, err := provider.UpTo(ctx, 32); err != nil {
		t.Fatal(err)
	}
	checkHistory()
	assertMigrationForeignKeys(t, db)
}

func TestServiceMapShowsFullHistoryInOrder(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	car := provisionTestCar(t, db, 101)
	const count = 105
	for i := 1; i <= count; i++ {
		title := fmt.Sprintf("Работа %d", i)
		migrationExec(t, db, `INSERT INTO service_logs (car_id, kind, title, done_date, created_at, updated_at)
			VALUES (?, 'repair', ?, '2022-10-01', '2022-10-01', '2022-10-01')`, car.scope.CarID, title)
		migrationExec(t, db, `INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
			VALUES (?, '2021-09-01', 'service', ?, ?, '2021-09-01', '2021-09-01')`, car.scope.CarID, i, title)
	}
	view, err := car.ServiceMap(ctx)
	if err != nil || len(view.Assignments) != 0 || len(view.Logs) != count || len(view.Expenses) != count {
		t.Fatalf("upgraded history has %d logs, %d expenses, %d assignments, err=%v", len(view.Logs), len(view.Expenses), len(view.Assignments), err)
	}
	if view.Logs[0].Title != "Работа 105" || view.Logs[count-1].Title != "Работа 1" || view.Expenses[0].Amount != count || view.Expenses[count-1].Amount != 1 {
		t.Fatal("history order changed")
	}
	if err := car.SetServiceZones(ctx, "log", view.Logs[count-1].ID, []domain.ServiceZone{"body"}); err != nil {
		t.Fatal(err)
	}
	if book, err := car.ServiceBook(ctx); err != nil || len(book.Works) != count {
		t.Fatalf("service book has %d logs, err=%v", len(book.Works), err)
	}
}

func TestServiceMapSharedTelegramOrder(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе", IntervalMonths: new(int64(12)),
	}, "2026-12-11", "engine")
	if err != nil {
		t.Fatal(err)
	}
	workAmount := domain.Kopecks(300000)
	batch, err := car.SaveTelegramIntake(ctx, 777, 51, domain.IntakeData{
		Source: domain.Voice, Date: "2026-12-11", Category: domain.Service, Amount: 850000,
		Works: []domain.IntakeWorkItem{
			{Title: "Замена моторного масла", Amount: &workAmount},
			{Title: "Замена передних тормозных колодок"},
		},
	}, &domain.Attachment{
		FilePath: "attachments/intake.jpg", OriginalName: "order.jpg", ContentType: "image/jpeg", SizeBytes: 123,
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(batch.ServiceLogs) != 2 || batch.Expense == nil || len(batch.UpdatedMaintenance) != 1 || batch.UpdatedMaintenance[0].Item.ID != item.ID {
		t.Fatalf("unexpected Telegram batch: %+v", batch)
	}
	expenseID := batch.Expense.ID
	firstID, secondID := batch.ServiceLogs[0].ID, batch.ServiceLogs[1].ID
	if err := car.SetServiceZones(ctx, "expense", expenseID, []domain.ServiceZone{"front"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("assigned an already linked expense, err=%v", err)
	}
	if err := car.SetServiceZones(ctx, "log", secondID, []domain.ServiceZone{"front", "brakes"}); err != nil {
		t.Fatal(err)
	}
	view, err := car.ServiceMap(ctx)
	if err != nil || len(view.Expenses) != 0 || len(view.Logs) != 2 || len(view.Assignments) != 3 {
		t.Fatalf("expected two logs and no extra receipt: %+v, err=%v", view, err)
	}
	if !slices.ContainsFunc(view.Assignments, func(a ZoneAssignment) bool {
		return a.Target == "log" && a.ID == firstID && slices.Equal(a.Zones, []domain.ServiceZone{"engine"})
	}) {
		t.Fatalf("bot did not copy maintenance zones: %+v", view.Assignments)
	}
	for _, log := range view.Logs {
		if log.ExpenseID != nil || log.Receipt == nil || log.Receipt.ExpenseID != expenseID || !log.Receipt.Shared || log.Receipt.Amount != 850000 {
			t.Fatalf("missing shared payment on %+v", log)
		}
		if log.ID == firstID && (log.Amount == nil || *log.Amount != workAmount) || log.ID == secondID && log.Amount != nil {
			t.Fatalf("wrong line amount: %+v", log)
		}
	}
	second := secondIntakeCar(t, db, car)
	if err := second.SetServiceZones(ctx, "log", firstID, []domain.ServiceZone{"rear"}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("another car could edit an assignment: %v", err)
	}
	if view, err := second.ServiceMap(ctx); err != nil || len(view.Assignments)+len(view.Logs)+len(view.Expenses) != 0 {
		t.Fatalf("leaked history to second car: %+v, err=%v", view, err)
	}
	if _, err := car.UpdateExpense(ctx, expenseID, func(e *domain.Expense) error { e.Amount = 50000; return nil }); err != nil {
		t.Fatal(err)
	}
	view, err = car.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 2 {
		t.Fatalf("updated order: %+v, err=%v", view, err)
	}
	for _, log := range view.Logs {
		if log.Amount != nil || log.Receipt.Amount != 50000 {
			t.Fatalf("stale line price survived edit: %+v", log)
		}
	}
	if _, err := car.DeleteServiceLogWithAttachments(ctx, firstID); err != nil {
		t.Fatal(err)
	}
	view, err = car.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 1 || !view.Logs[0].Receipt.Shared || view.Logs[0].Amount != nil || len(view.Expenses) != 0 {
		t.Fatalf("deleted line reassigned the entire order: %+v, err=%v", view, err)
	}
}

func TestServiceMapTelegramSingleAndStandaloneExpenses(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	single, err := car.SaveTelegramIntake(ctx, 777, 51, domain.IntakeData{
		Source: domain.Voice, Date: "2026-12-11", Category: domain.Service, Amount: 15000,
		Works: []domain.IntakeWorkItem{{Title: "Шиномонтаж"}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	standalone, err := car.SaveTelegramIntake(ctx, 777, 52, domain.IntakeData{
		Source: domain.Voice, Date: "2026-12-11", Category: domain.Service, Amount: 27000,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	view, err := car.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 1 || len(view.Expenses) != 1 || view.Expenses[0].ID != standalone.Expense.ID {
		t.Fatalf("single Telegram work and separate expense: %+v, err=%v", view, err)
	}
	if log := view.Logs[0]; log.Receipt == nil || log.Receipt.ExpenseID != single.Expense.ID || log.Receipt.Shared || log.Amount == nil || *log.Amount != 15000 {
		t.Fatalf("single work payment: %+v", log)
	}
}
