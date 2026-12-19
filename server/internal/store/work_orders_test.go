package store

import (
	"context"
	"errors"
	"slices"
	"testing"

	"checkin/server/internal/domain"
)

const visitDay = "2026-09-10"

func orderForTest(t *testing.T, ctx context.Context, car *CarStore) WorkOrderInput {
	t.Helper()
	expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: visitDay, Category: domain.Service, Amount: 3200001, Source: domain.Manual,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return WorkOrderInput{
		ExpenseID: expense.ID, PaidDate: expense.Date, PaidKopecks: expense.Amount, OdometerKm: new(int64(93000)),
		Works: []WorkOrderLine{{Title: "ТО", Amount: new(expense.Amount)}},
	}
}

func TestWorkOrderAtomicVisitAndReplay(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Колодки", IntervalMonths: new(int64(12)), IntervalKm: new(int64(10000)), DueOdometerKm: new(int64(92500)),
	}, visitDay, "brakes")
	if err != nil {
		t.Fatal(err)
	}
	issue, err := car.CreateIssue(ctx, domain.CarIssue{
		Title: "Скрип", Severity: domain.SeverityMedium, ReportedDate: visitDay, MaintenanceItemID: &item.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	estimate, _, err := car.SaveEstimate(ctx, SaveEstimateInput{IssueID: &issue.ID, Text: "Замена колодок 20 000"}, "agreed")
	if err != nil {
		t.Fatal(err)
	}
	stock, _, err := car.CreateSupply(ctx, domain.CreateSupplyInput{
		Name: "Масло", Location: domain.SupplyGarage, Unit: domain.SupplyMilliliters, Quantity: 5000, PurchaseDate: "2026-01-01",
	}, "stock")
	if err != nil {
		t.Fatal(err)
	}
	order := orderForTest(t, ctx, car)
	file, err := car.CreateAttachment(ctx, domain.Attachment{
		ExpenseID: &order.ExpenseID, FilePath: "order.pdf", OriginalName: "order.pdf", ContentType: "application/pdf", SizeBytes: 100,
	})
	if err != nil {
		t.Fatal(err)
	}
	order.EstimateID = &estimate.ID
	order.Text = "Замена колодок 20 000\nЗамена масла 12 000,01"
	order.Works = []WorkOrderLine{
		{Title: "Замена колодок", Amount: new(domain.Kopecks(2000000)), IssueID: &issue.ID, MaintenanceItemID: &item.ID,
			Parts: []PartInput{{Name: "  Передние   колодки  ", SKU: "00-123", Manufacturer: "ATE", Side: "left", Axle: "front",
				Zone: "brakes", Amount: new(domain.Kopecks(1500000))}}},
		{Title: "Замена масла", Amount: new(domain.Kopecks(1200001)), Zones: []domain.ServiceZone{"engine"},
			Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 4000}}},
	}
	// Warranty validation is last. Even then no earlier writes may survive.
	order.Warranty = &WorkOrderWarranty{Title: "Гарантия СТО", Months: 121, DistanceKm: new(int64(5000))}
	if _, created, err := car.CommitWorkOrder(ctx, order, "visit", visitDay); err == nil || created {
		t.Fatalf("invalid warranty accepted: %v", err)
	}
	for _, table := range []string{"service_logs", "service_log_payments", "odometer_readings", "installed_parts", "supply_uses", "work_orders"} {
		if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM "+table); count != 0 {
			t.Fatalf("%s has %d rows after rollback", table, count)
		}
	}
	if got, err := issueByID(ctx, db.DB, car.scope.CarID, issue.ID); err != nil || got.Status != domain.IssueOpen {
		t.Fatalf("issue after rollback = %+v, %v", got, err)
	}
	if got, err := car.maintenanceForTest(ctx, item.ID); err != nil || got.LastDoneDate != nil {
		t.Fatalf("maintenance after rollback = %+v, %v", got, err)
	}
	order.Warranty.Months = 6
	result, created, err := car.CommitWorkOrder(ctx, order, "visit", visitDay)
	if err != nil || !created || len(result.LogIDs) != 2 || result.ExpenseID != order.ExpenseID {
		t.Fatalf("commit = %+v, created=%t, %v", result, created, err)
	}
	if replay, created, err := car.CommitWorkOrder(ctx, order, "visit", visitDay); err != nil || created || !slices.Equal(replay.LogIDs, result.LogIDs) {
		t.Fatalf("replay = %+v, created=%t, %v", replay, created, err)
	}
	changed := order
	changed.Text = "Другие работы"
	if _, _, err := car.CommitWorkOrder(ctx, changed, "visit", visitDay); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("different request with same key: %v", err)
	}
	if _, _, err := car.CommitWorkOrder(ctx, order, "again", visitDay); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("reuse of payment and estimate: %v", err)
	}
	if got, err := car.Expenses(ctx, ""); err != nil || len(got) != 1 || got[0].Amount != order.PaidKopecks || got[0].AttachmentCount != 1 {
		t.Fatalf("expenses = %+v, %v", got, err)
	}
	if got, err := car.Readings(ctx); err != nil || len(got) != 1 || got[0].OdometerKm != 93000 {
		t.Fatalf("mileage = %+v, %v", got, err)
	}
	if got, err := car.maintenanceForTest(ctx, item.ID); err != nil || got.DueDate == nil || *got.DueDate != "2027-09-10" ||
		got.DueOdometerKm == nil || *got.DueOdometerKm != 103000 || got.LastAmountKopecks == nil || *got.LastAmountKopecks != 2000000 {
		t.Fatalf("maintenance = %+v, %v", got, err)
	}
	if got, err := issueByID(ctx, db.DB, car.scope.CarID, issue.ID); err != nil || got.Status != domain.IssueResolved || got.ResolvedLogID == nil || *got.ResolvedLogID != result.LogIDs[0] {
		t.Fatalf("issue = %+v, %v", got, err)
	}
	if got, err := car.Parts(ctx); err != nil || len(got) != 1 || got[0].Name != "Передние колодки" || got[0].SKU != "00-123" ||
		got[0].Manufacturer != "ATE" || got[0].Side != "left" || got[0].Axle != "front" ||
		got[0].ExpenseID == nil || *got[0].ExpenseID != order.ExpenseID || got[0].ServiceLogID != result.LogIDs[0] {
		t.Fatalf("installed parts = %+v, %v", got, err)
	}
	if got, err := car.Warranties(ctx, visitDay); err != nil || len(got) != 1 || got[0].ExpenseID == nil || *got[0].ExpenseID != order.ExpenseID ||
		got[0].EndDate != "2027-03-10" || got[0].EndKm == nil || *got[0].EndKm != 98000 || got[0].AttachmentCount != 1 {
		t.Fatalf("warranty = %+v, %v", got, err)
	}
	if got, err := car.Supplies(ctx); err != nil || len(got) != 1 || got[0].Quantity != 1000 {
		t.Fatalf("stock = %+v, %v", got, err)
	}
	book, err := car.ServiceBook(ctx)
	if err != nil || len(book.Works) != 2 || len(book.Works[0].Supplies) != 1 {
		t.Fatalf("book = %+v, %v", book.Works, err)
	}
	for _, work := range book.Works {
		if len(work.Attachments) != 1 || work.Attachments[0].ID != file.ID || work.Evidence != "attachment" {
			t.Fatalf("missing payment document in work %+v", work)
		}
	}
	view, err := car.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 2 || len(view.Expenses) != 0 || len(view.Assignments) != 3 {
		t.Fatalf("map = %+v, %v", view, err)
	}
	for _, log := range view.Logs {
		if log.ExpenseID == nil || *log.ExpenseID != order.ExpenseID || log.Receipt == nil || !log.Receipt.Shared ||
			log.Receipt.Amount != order.PaidKopecks || log.Amount == nil || *log.Amount >= order.PaidKopecks {
			t.Fatalf("payment incorrectly attributed to %+v", log)
		}
	}
	second := orderForTest(t, ctx, car)
	second.EstimateID = &estimate.ID
	if _, _, err := car.CommitWorkOrder(ctx, second, "second", visitDay); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("reused estimate with a different payment: %v", err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestWorkOrderCarScopeAndBalances(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	other := secondIntakeCar(t, db, car)
	order := orderForTest(t, ctx, car)
	foreign := orderForTest(t, ctx, other)
	foreignID := insertPlanItem(t, other, "Чужое дело", new(visitDay), nil, nil)
	estimate, _, err := other.SaveEstimate(ctx, SaveEstimateInput{Text: "Масло 3 000"}, "quote")
	if err != nil {
		t.Fatal(err)
	}
	stock, _, err := car.CreateSupply(ctx, domain.CreateSupplyInput{
		Name: "Фильтры", Location: domain.SupplyGarage, Unit: domain.SupplyPieces, Quantity: 1, PurchaseDate: "2026-01-01", Amount: &order.PaidKopecks,
	}, "stock")
	if err != nil {
		t.Fatal(err)
	}
	bot, err := car.SaveTelegramIntake(ctx, 777, 401, domain.IntakeData{
		Category: domain.Service, Amount: order.PaidKopecks, Date: visitDay, Works: []domain.IntakeWorkItem{{Title: "Уже записанная работа"}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, mutate := range map[string]func(*WorkOrderInput){
		"foreign payment":     func(in *WorkOrderInput) { in.ExpenseID = foreign.ExpenseID },
		"foreign estimate":    func(in *WorkOrderInput) { in.EstimateID = &estimate.ID },
		"foreign maintenance": func(in *WorkOrderInput) { in.Works[0].MaintenanceItemID = &foreignID },
		"stock purchase":      func(in *WorkOrderInput) { in.ExpenseID = *stock.ExpenseID; in.PaidDate = stock.PurchaseDate },
		"bot order":           func(in *WorkOrderInput) { in.ExpenseID = bot.Expense.ID },
		"stale date":          func(in *WorkOrderInput) { in.PaidDate = "2026-09-11" },
		"overpayment": func(in *WorkOrderInput) {
			in.Works = append(in.Works, WorkOrderLine{Title: "Лишняя работа", Amount: new(domain.Kopecks(1))})
		},
		"overdraw": func(in *WorkOrderInput) {
			use := []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 1}}
			in.Works[0].Supplies = use
			in.Works = append(in.Works, WorkOrderLine{Title: "Фильтр", Supplies: use})
		},
	} {
		input := order
		input.Works = slices.Clone(order.Works)
		mutate(&input)
		if _, created, err := car.CommitWorkOrder(ctx, input, "commit", visitDay); err == nil || created {
			t.Errorf("%s unexpectedly accepted", name)
		}
	}
	if got, err := car.Supplies(ctx); err != nil || len(got) != 1 || got[0].Quantity != 1 {
		t.Fatalf("stock after rejection = %+v, %v", got, err)
	}
	if got, err := car.ServiceMap(ctx); err != nil || len(got.Expenses) != 2 || len(got.Logs) != 1 ||
		!slices.Equal(got.UnavailablePaymentIDs, []int64{*stock.ExpenseID}) {
		t.Fatalf("unlinked payments = %+v, %v", got, err)
	}
	for index, garage := range []*CarStore{car, other} {
		if _, created, err := garage.CommitWorkOrder(ctx, []WorkOrderInput{order, foreign}[index], "commit", visitDay); err != nil || !created {
			t.Fatalf("per-car idempotency: created=%t, %v", created, err)
		}
	}
}

func TestWorkOrderEditorLinksAndDeletedLogs(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	user := provisionTestCar(t, db, 888).scope.UserID
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), user
	editor := grantTestEditor(t, db, scope)
	editorCtx := WithActor(ctx, user)
	order := orderForTest(t, editorCtx, editor)
	ownerItem := insertPlanItem(t, owner, "Масло", new(visitDay), nil, nil)
	issue, err := editor.CreateIssue(editorCtx, domain.CarIssue{
		Title: "Течь", Severity: domain.SeverityMedium, ReportedDate: visitDay,
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := owner.UpdateIssue(ctx, issue.ID, func(i *domain.CarIssue) { i.MaintenanceItemID = &ownerItem }); err != nil {
		t.Fatal(err)
	}
	for _, line := range []WorkOrderLine{
		{Title: "Масло", MaintenanceItemID: &ownerItem},
		{Title: "Проверка", IssueID: &issue.ID},
	} {
		order.Works[0] = line
		if _, _, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay); !errors.Is(err, ErrRecordForbidden) {
			t.Fatalf("editor linked someone else's maintenance: %v", err)
		}
	}
	order.Works[0] = WorkOrderLine{Title: "Фильтр", Parts: []PartInput{{Zone: "engine", Name: "Фильтр", SKU: "A123"}}}
	if _, _, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor installed a part: %v", err)
	}
	order.Works[0].Parts = nil
	order.Warranty = &WorkOrderWarranty{Title: "Фильтр", Months: 6}
	if _, _, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor created a warranty: %v", err)
	}
	order.Warranty = nil
	result, created, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay)
	if err != nil || !created || len(result.LogIDs) != 1 {
		t.Fatalf("editor commit = %+v, %v", result, err)
	}
	logs, err := editor.ServiceLogs(editorCtx)
	if err != nil || len(logs) != 1 || logs[0].Amount == nil || *logs[0].Amount != order.PaidKopecks ||
		logs[0].CreatedBy == nil || logs[0].CreatedBy.ID != user {
		t.Fatalf("single job missing price or author: %+v, %v", logs, err)
	}
	if _, err := editor.DeleteServiceLogWithAttachments(editorCtx, result.LogIDs[0]); err != nil {
		t.Fatal(err)
	}
	if got, err := owner.ServiceMap(ctx); err != nil || len(got.Expenses) != 1 || !slices.Equal(got.UnavailablePaymentIDs, []int64{order.ExpenseID}) {
		t.Fatalf("order after log deletion = %+v, %v", got, err)
	}
	if _, _, err := editor.CommitWorkOrder(editorCtx, order, "retry", visitDay); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("duplicated order after deleting log: %v", err)
	}
}

func TestWorkOrderCompletesTelegramJobsOnce(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе", IntervalMonths: new(int64(6)),
	}, visitDay, "engine")
	if err != nil {
		t.Fatal(err)
	}
	batch, err := car.SaveTelegramIntake(ctx, 777, 77, domain.IntakeData{
		Date: visitDay, Category: domain.Service, Amount: 920001, OdometerKm: new(int64(81000)), IsWorkOrder: true,
		Works: []domain.IntakeWorkItem{
			{Title: "Замена моторного масла", Amount: new(domain.Kopecks(300001))},
			{Title: "Осмотр подвески", Amount: new(domain.Kopecks(75000))},
		},
	}, &domain.Attachment{FilePath: "attachments/visit.pdf", OriginalName: "visit.pdf", ContentType: "application/pdf", SizeBytes: 100})
	if err != nil || len(batch.ServiceLogs) != 2 || len(batch.UpdatedMaintenance) != 1 {
		t.Fatalf("intake = %+v, %v", batch, err)
	}
	// A later change to the schedule must survive both visit review and old undo buttons.
	later, err := car.UpdateMaintenance(ctx, item.ID, visitDay, func(item *domain.MaintenanceItem) { item.DueDate = new("2027-07-10") })
	if err != nil {
		t.Fatal(err)
	}
	issue, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Подвеска", Severity: domain.SeverityLow, ReportedDate: visitDay})
	if err != nil {
		t.Fatal(err)
	}
	stock, _, err := car.CreateSupply(ctx, domain.CreateSupplyInput{Name: "Масло", Location: domain.SupplyTrunk, Unit: domain.SupplyMilliliters, Quantity: 5000, PurchaseDate: "2026-01-01"}, "oil")
	if err != nil {
		t.Fatal(err)
	}
	estimate, _, err := car.SaveEstimate(ctx, SaveEstimateInput{Text: "Работы 9 000", MaintenanceItemID: &item.ID}, "quote")
	if err != nil {
		t.Fatal(err)
	}
	oil, inspection := batch.ServiceLogs[0], batch.ServiceLogs[1]
	order := WorkOrderInput{
		ExpenseID: batch.Expense.ID, PaidDate: batch.Expense.Date, PaidKopecks: batch.Expense.Amount, EstimateID: &estimate.ID,
		Works: []WorkOrderLine{
			{Title: oil.Title, ServiceLogID: &oil.ID, Supplies: []domain.SupplyUse{{SupplyID: stock.ID, Quantity: 4500}}},
			{Title: inspection.Title, ServiceLogID: &inspection.ID, IssueID: &issue.ID, Parts: []PartInput{{Zone: "front", Name: "Рычаг", SKU: "ABC-01"}}},
		},
		Warranty: &WorkOrderWarranty{Title: "Сервис", Months: 6, DistanceKm: new(int64(10000))},
	}
	for name, change := range map[string]func(*WorkOrderInput){
		"missing job":      func(o *WorkOrderInput) { o.Works = o.Works[:1] },
		"repeated job":     func(o *WorkOrderInput) { o.Works[1] = o.Works[0] },
		"new job":          func(o *WorkOrderInput) { o.Works[1].ServiceLogID = nil },
		"unrelated job":    func(o *WorkOrderInput) { o.Works[0].ServiceLogID = new(int64(999)) },
		"changed price":    func(o *WorkOrderInput) { o.Works[0].Amount = new(domain.Kopecks(200000)) },
		"changed mileage":  func(o *WorkOrderInput) { o.OdometerKm = new(int64(81001)) },
		"reschedule":       func(o *WorkOrderInput) { o.Works[0].MaintenanceItemID = &item.ID },
		"invalid warranty": func(o *WorkOrderInput) { o.Warranty = &WorkOrderWarranty{Title: "Ошибка", Months: 0} },
	} {
		input := order
		input.Works = slices.Clone(order.Works)
		change(&input)
		if _, _, err := car.CommitWorkOrder(ctx, input, "review", visitDay); err == nil {
			t.Errorf("%s accepted", name)
		}
	}
	for _, wantCreated := range []bool{true, false} {
		result, created, err := car.CommitWorkOrder(ctx, order, "review", visitDay)
		if err != nil || created != wantCreated || !slices.Equal(result.LogIDs, []int64{oil.ID, inspection.ID}) {
			t.Fatalf("review %+v, created=%v, %v", result, created, err)
		}
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, batch.BatchID); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("stale undo: %v", err)
	}
	state, err := db.TelegramState(ctx, 777)
	if err != nil || state.LastIntakeBatchID != nil || state.LastExpenseID != nil || state.LastAttachmentID != nil {
		t.Fatalf("stale undo prompt: %+v, %v", state, err)
	}
	if got, err := car.maintenanceForTest(ctx, item.ID); err != nil || got.UpdatedAt != later.UpdatedAt || *got.DueDate != *later.DueDate {
		t.Fatalf("schedule changed: %+v, %v", got, err)
	}
	if got, err := car.Supplies(ctx); err != nil || len(got) != 1 || got[0].Quantity != 500 {
		t.Fatalf("stock: %+v, %v", got, err)
	}
	if got, err := car.Parts(ctx); err != nil || len(got) != 1 || got[0].ServiceLogID != inspection.ID || got[0].ExpenseID == nil || *got[0].ExpenseID != order.ExpenseID {
		t.Fatalf("parts: %+v, %v", got, err)
	}
	if got, err := car.Warranties(ctx, visitDay); err != nil || len(got) != 1 || got[0].EndKm == nil || *got[0].EndKm != 91000 {
		t.Fatalf("warranty: %+v, %v", got, err)
	}
	if got, err := car.Issues(ctx, "resolved"); err != nil || len(got) != 1 || got[0].ResolvedLogID == nil || *got[0].ResolvedLogID != inspection.ID {
		t.Fatalf("issues: %+v, %v", got, err)
	}
	if got, err := car.Expenses(ctx, ""); err != nil || len(got) != 1 || got[0].ID != order.ExpenseID {
		t.Fatalf("payment: %+v, %v", got, err)
	}
	if got, err := car.ServiceBook(ctx); err != nil || len(got.Works) != 2 || len(got.Works[0].Attachments) != 1 || len(got.Readings) != 1 {
		t.Fatalf("book: %+v, %v", got, err)
	}
	view, err := car.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 2 || len(view.Expenses) != 0 || len(view.Assignments) != 2 {
		t.Fatalf("service map: %+v, %v", view, err)
	}
	for _, log := range view.Logs {
		if log.Receipt == nil || !log.Receipt.Shared || log.ExpenseID == nil || *log.ExpenseID != order.ExpenseID || log.Amount == nil ||
			log.ID == oil.ID && *log.Amount != *oil.Amount || log.ID == inspection.ID && *log.Amount != *inspection.Amount {
			t.Fatalf("incorrect payment: %+v", log)
		}
	}
	if _, err := car.DeleteExpenseWithAttachments(ctx, order.ExpenseID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, batch.BatchID); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("undo after payment deletion: %v", err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestWorkOrderTelegramAuthorAndOriginalPrices(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 889).scope.UserID
	editor := grantTestEditor(t, db, scope)
	editorCtx := WithActor(ctx, scope.ActorID)
	// Simulate a family payment whose records have different authors.
	batch, err := owner.SaveTelegramIntake(ctx, 777, 101, domain.IntakeData{
		Date: visitDay, Category: domain.Service, Amount: 150000,
		Works: []domain.IntakeWorkItem{{Title: "Проверка", Amount: new(domain.Kopecks(50000))}, {Title: "Регулировка"}},
	}, nil)
	if err != nil || len(batch.ServiceLogs) != 2 {
		t.Fatalf("batch: %+v, %v", batch, err)
	}
	first := batch.ServiceLogs[0]
	if _, err := owner.DeleteServiceLogWithAttachments(ctx, batch.ServiceLogs[1].ID); err != nil {
		t.Fatal(err)
	}
	input := WorkOrderInput{ExpenseID: batch.Expense.ID, PaidKopecks: batch.Expense.Amount, PaidDate: visitDay,
		Works: []WorkOrderLine{{ServiceLogID: &first.ID, Title: first.Title}}}
	migrationExec(t, db, "UPDATE expenses SET created_by_user_id = ? WHERE id = ?", scope.ActorID, input.ExpenseID)
	if _, _, err := editor.CommitWorkOrder(editorCtx, input, "supplement", visitDay); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("foreign work allowed: %v", err)
	}
	itemID := insertPlanItem(t, owner, "ТО", new(visitDay), nil, nil)
	migrationExec(t, db, "UPDATE service_logs SET created_by_user_id = ?, maintenance_item_id = ? WHERE id = ?", scope.ActorID, itemID, first.ID)
	if _, _, err := editor.CommitWorkOrder(editorCtx, input, "supplement", visitDay); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("foreign linked item allowed: %v", err)
	}
	if _, _, err := owner.CommitWorkOrder(ctx, input, "supplement", visitDay); err != nil {
		t.Fatal(err)
	}
	view, err := owner.ServiceMap(ctx)
	if err != nil || len(view.Logs) != 1 || view.Logs[0].Receipt == nil || !view.Logs[0].Receipt.Shared || view.Logs[0].Amount == nil || *view.Logs[0].Amount != 50000 {
		t.Fatalf("deleted line reassigned the whole receipt: %+v, %v", view, err)
	}
}

func TestWorkOrderScheduleSurvivesUndoOfEarlierIntake(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	var items []domain.MaintenanceItem
	for _, title := range []string{"Замена масла в двигателе", "Замена салонного фильтра"} {
		item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: title, IntervalMonths: new(int64(6)),
		}, "2026-05-01")
		if err != nil {
			t.Fatal(err)
		}
		items = append(items, item)
	}
	first, err := car.SaveTelegramIntake(ctx, 777, 79, domain.IntakeData{
		Date: "2026-06-10", Category: domain.Service, Amount: 100000,
		Works: []domain.IntakeWorkItem{{Title: items[0].Title}, {Title: items[1].Title}},
	}, nil)
	if err != nil || len(first.UpdatedMaintenance) != 2 {
		t.Fatalf("intake = %+v, %v", first, err)
	}
	order := orderForTest(t, ctx, car)
	order.Works[0].MaintenanceItemID = &items[0].ID
	if _, _, err = car.CommitWorkOrder(ctx, order, "later-visit", visitDay); err != nil {
		t.Fatal(err)
	}
	undo, err := car.UndoTelegramIntake(ctx, 777, first.BatchID)
	if err != nil || !undo.ExpenseDeleted || undo.ServiceLogsDeleted != 2 ||
		len(undo.RestoredMaintenance) != 1 || undo.RestoredMaintenance[0].ID != items[1].ID {
		t.Fatalf("undo = %+v, %v", undo, err)
	}
	got, err := car.maintenanceForTest(ctx, items[0].ID)
	if err != nil || got.LastDoneDate == nil || *got.LastDoneDate != visitDay ||
		got.DueDate == nil || *got.DueDate != "2027-03-10" || got.LastDoneOdometerKm == nil || *got.LastDoneOdometerKm != *order.OdometerKm {
		t.Fatalf("later visit schedule = %+v, %v", got, err)
	}
}

func TestWorkOrderSingleJobProtectsTelegramPayment(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	batch, err := car.SaveTelegramIntake(ctx, 777, 78, domain.IntakeData{
		Date: visitDay, Category: domain.Service, Amount: 810000,
	}, &domain.Attachment{FilePath: "attachments/single.pdf", OriginalName: "single.pdf", ContentType: "application/pdf", SizeBytes: 150})
	if err != nil || len(batch.ServiceLogs) != 0 || batch.Expense == nil {
		t.Fatalf("payment intake = %+v, %v", batch, err)
	}
	job := domain.CreateServiceLogInput{
		Title: "Замена свечей", Kind: domain.LogRepair,
		WorkInput: domain.WorkInput{DoneDate: visitDay, ExpenseID: &batch.Expense.ID},
	}
	if _, created, err := car.CreateServiceLog(ctx, job, "link"); err != nil || !created {
		t.Fatalf("linked job: created=%v, %v", created, err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, batch.BatchID); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("stale intake undo: %v", err)
	}
	if _, err := car.DeleteTelegramExpense(ctx, 777, batch.Expense.ID); !errors.Is(err, ErrWorkOrderConflict) {
		t.Fatalf("stale expense undo: %v", err)
	}
	if state, err := db.TelegramState(ctx, 777); err != nil || state.LastIntakeBatchID != nil || state.LastExpenseID != nil || state.LastAttachmentID != nil {
		t.Fatalf("stale undo prompt: %+v, %v", state, err)
	}
	if book, err := car.ServiceBook(ctx); err != nil || len(book.Works) != 1 || len(book.Works[0].Attachments) != 1 {
		t.Fatalf("linked job or attachment lost: %+v, %v", book.Works, err)
	}
}

func TestWorkOrderEditorCannotRemoveOwnerRecords(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, owner.scope.UserID)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 890).scope.UserID
	editor := grantTestEditor(t, db, scope)
	editorCtx := WithActor(ctx, scope.ActorID)
	order := orderForTest(t, editorCtx, editor)
	if _, _, err := owner.CommitWorkOrder(ctx, order, "owner-visit", visitDay); err != nil {
		t.Fatal(err)
	}
	if _, err := editor.DeleteExpenseWithAttachments(editorCtx, order.ExpenseID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor deleted owner's order: %v", err)
	}
	edit := func(e *domain.Expense) error { e.Amount++; return nil }
	if _, err := editor.UpdateExpense(editorCtx, order.ExpenseID, edit); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor changed owner's payment: %v", err)
	}
	if _, err := owner.UpdateExpense(ctx, order.ExpenseID, func(e *domain.Expense) error {
		e.Category = domain.Fuel
		return nil
	}); err == nil {
		t.Fatal("changed the category of a committed service payment")
	}
	if _, err := owner.UpdateExpense(ctx, order.ExpenseID, edit); err != nil {
		t.Fatal(err)
	}

	order = orderForTest(t, editorCtx, editor)
	visit, _, err := editor.CommitWorkOrder(editorCtx, order, "editor-visit", visitDay)
	if err != nil {
		t.Fatal(err)
	}
	logID := visit.LogIDs[0]
	if err := owner.SavePart(ctx, newRecordUUID(), PartInput{
		ServiceLogID: logID, Zone: "engine", Name: "Фильтр", SKU: "W712",
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := editor.DeleteServiceLogWithAttachments(editorCtx, logID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor deleted owner's installed part: %v", err)
	}
	if _, err := owner.DeleteServiceLogWithAttachments(ctx, logID); err != nil {
		t.Fatal(err)
	}
}
