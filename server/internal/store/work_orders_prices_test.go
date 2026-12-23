package store

import (
	"errors"
	"math"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestWorkOrderPriceValidationAndRollback(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	order := orderForTest(t, ctx, car)
	price := PriceBreakdown{"engine_oil", 100_000, 3_100_001, true}
	order.Works[0].PriceBreakdown = &price
	order.Works[0].Title = "Замена масла"
	invalid := func(input WorkOrderInput) {
		t.Helper()
		var validation *domain.ValidationError
		if _, created, err := car.CommitWorkOrder(ctx, input, "check", visitDay); created ||
			!errors.As(err, &validation) || validation.Field != "priceBreakdown" {
			t.Fatalf("invalid price accepted: %t %v", created, err)
		}
	}
	invalid(order) // no club consent
	if err := car.JoinBMWClub(ctx, BMWClubConsent{true, "G28/320LI/B48", ""}); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []PriceBreakdown{
		{"unknown", 100_000, 3_100_001, true},
		{"engine_oil", 0, 3_200_001, false},
		{"engine_oil", 3_200_002, -1, false},
		{"engine_oil", 3_200_000, 0, false},
		{"engine_oil", math.MaxInt64, math.MaxInt64, true},
	} {
		order.Works[0].PriceBreakdown = &bad
		invalid(order)
	}
	order.Works[0].PriceBreakdown = &price
	order.Works[0].Amount = nil
	invalid(order) // single-job fallback is not an explicit line price
	part := PriceBreakdown{"engine_oil", 100_000, 0, true}
	order.Works = []WorkOrderLine{{Title: "Масло", Amount: new(domain.Kopecks(100_000)), PriceBreakdown: &part}}
	order.Works = append(order.Works, order.Works[0])
	invalid(order)                            // same confirmed operation twice
	order.Works[1] = WorkOrderLine{Title: ""} // fail after saving first split
	if _, created, err := car.CommitWorkOrder(ctx, order, "check", visitDay); err == nil || created {
		t.Fatalf("partial order accepted: %t, %v", created, err)
	}
	if count := migrationValue[int](t, db, "SELECT count(*) FROM work_order_prices"); count != 0 {
		t.Fatal("rolled-back order left a price")
	}
	order.Works = order.Works[:1]
	visit, created, err := car.CommitWorkOrder(ctx, order, "check", visitDay)
	if err != nil || !created || len(visit.LogIDs) != 1 || visit.PriceBreakdowns[visit.LogIDs[0]] != part {
		t.Fatalf("commit = %+v, %t, %v", visit, created, err)
	}
	if err := car.LeaveBMWClub(ctx); err != nil {
		t.Fatal(err)
	}
	replay, created, err := car.CommitWorkOrder(ctx, order, "check", visitDay)
	if err != nil || created || len(replay.PriceBreakdowns) != 1 || replay.PriceBreakdowns[visit.LogIDs[0]].Share {
		t.Fatalf("replay after revocation = %+v, %t, %v", replay, created, err)
	}
	part.Share = false
	if _, _, err := car.CommitWorkOrder(ctx, order, "check", visitDay); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("new price accepted on replay: %v", err)
	}
}

func TestWorkOrderPriceTelegramAndEditor(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	consent := BMWClubConsent{true, "G28/320LI/B48", ""}
	if err := owner.JoinBMWClub(ctx, consent); err != nil {
		t.Fatal(err)
	}
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 888).scope.UserID
	editor := grantTestEditor(t, db, scope)
	editorCtx := WithActor(ctx, scope.ActorID)
	if _, err := editor.BMWClub(editorCtx, time.Now()); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor can read prices: %v", err)
	}
	sharedVisit := confirmClubPrice(t, owner, "owner-price", visitDay, PriceBreakdown{"engine_oil", 120000, 50000, true})
	visible, err := editor.WorkOrder(editorCtx, sharedVisit.ExpenseID)
	if err != nil || len(visible.PriceBreakdowns) != 1 || visible.PriceBreakdowns[sharedVisit.LogIDs[0]].Share {
		t.Fatalf("editor should see the price without the owner's club consent: %+v, %v", visible, err)
	}
	order := orderForTest(t, editorCtx, editor)
	price := PriceBreakdown{"cabin_filter", 200_000, 0, true}
	order.Works[0].Amount = new(domain.Kopecks(price.LaborKopecks))
	order.Works[0].PriceBreakdown = &price
	if _, _, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor shared a price: %v", err)
	}
	price.Share = false
	if _, _, err := editor.CommitWorkOrder(editorCtx, order, "editor", visitDay); err != nil {
		t.Fatalf("editor private price refused: %v", err)
	}
	batch, err := owner.SaveTelegramIntake(ctx, 777, 555, domain.IntakeData{
		Category: domain.Service, Date: visitDay, Amount: 250_000, IsWorkOrder: true,
		Works: []domain.IntakeWorkItem{{Title: "Фильтр", Amount: new(domain.Kopecks(200_000))}, {Title: "Осмотр"}},
	}, nil)
	if err != nil || len(batch.ServiceLogs) != 2 || batch.Expense == nil {
		t.Fatalf("batch = %+v, %v", batch, err)
	}
	order = WorkOrderInput{ExpenseID: batch.Expense.ID, PaidKopecks: batch.Expense.Amount, PaidDate: visitDay}
	for _, job := range batch.ServiceLogs {
		order.Works = append(order.Works, WorkOrderLine{Title: job.Title, ServiceLogID: &job.ID})
	}
	price.Share = true
	order.Works[1].PriceBreakdown = &price
	if _, _, err := owner.CommitWorkOrder(ctx, order, "bot", visitDay); err == nil {
		t.Fatal("accepted a price on a Telegram job without an amount")
	}
	order.Works[0].PriceBreakdown, order.Works[1].PriceBreakdown = &price, nil
	visit, created, err := owner.CommitWorkOrder(ctx, order, "bot", visitDay)
	if err != nil || !created || len(visit.PriceBreakdowns) != 1 || visit.PriceBreakdowns[batch.ServiceLogs[0].ID] != price {
		t.Fatalf("supplement = %+v, %t, %v", visit, created, err)
	}
}

func TestWorkOrderDiscPriceRejectsPadsEvenWithExplicitCode(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	ctx = WithActor(ctx, car.scope.UserID)
	if err := car.JoinBMWClub(ctx, BMWClubConsent{true, "G30/520I/B48", ""}); err != nil {
		t.Fatal(err)
	}
	order := orderForTest(t, ctx, car)
	line := &order.Works[0]
	line.PriceBreakdown = &PriceBreakdown{"front_discs", 100_000, 3_100_001, true}
	for _, title := range []string{"Диски + колодки", "Замена дисков и тормозных колодок", "Замена дисков с колодками", "Замена пары дисков"} {
		line.Title = title
		if title == "Замена пары дисков" {
			line.Parts = []PartInput{{Name: "Передние колодки", SKU: "TEST-123", Zone: "brakes"}}
		}
		var validation *domain.ValidationError
		if _, created, err := car.CommitWorkOrder(ctx, order, "mixed", visitDay); created ||
			!errors.As(err, &validation) || validation.Field != "priceBreakdown" {
			t.Fatalf("bundled price %q: %t, %v", title, created, err)
		}
	}
	line.Title = "Замена пары передних дисков без колодок"
	line.Parts = nil
	if _, created, err := car.CommitWorkOrder(ctx, order, "mixed", visitDay); err != nil || !created {
		t.Fatalf("corrected price: %t, %v", created, err)
	}
}

func TestWorkOrderPricesMigrationDoesNotPublishHistory(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 50)
	car := migrationCar(t, db, 101)
	ctx := t.Context()
	if err := car.JoinBMWClub(ctx, BMWClubConsent{true, "G28/320LI/B48", ""}); err != nil {
		t.Fatal(err)
	}
	expenseID := migrationValue[int64](t, db, `INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, ?, 'service', 3200001, '', '') RETURNING id`, car.scope.CarID, visitDay)
	order := WorkOrderInput{ExpenseID: expenseID, PaidDate: visitDay, PaidKopecks: 3200001, OdometerKm: new(int64(93000))}
	logID := insertLinkedLog(t, car, nil, visitDay, &order.PaidKopecks)
	migrationExec(t, db, `INSERT INTO service_log_payments(car_id, service_log_id, expense_id)
		VALUES (?, ?, ?)`, car.scope.CarID, logID, order.ExpenseID)
	migrationExec(t, db, `INSERT INTO work_orders(car_id, expense_id, text, created_at, request_key, request_hash, log_ids)
		VALUES (?, ?, '', ?, 'legacy', ?, ?)`, car.scope.CarID, order.ExpenseID, visitDay, make([]byte, 32), jsonIDList([]int64{logID}))
	if _, err := provider.UpTo(ctx, 51); err != nil {
		t.Fatal(err)
	}
	checkLegacyOrder := func() {
		t.Helper()
		if id := migrationValue[int64](t, db, `SELECT `+sqlJSONExtractFirstInt(db.IsPostgres(), "log_ids")+` FROM work_orders
			WHERE car_id = ? AND expense_id = ? AND `+sqlJSONArrayLen(db.IsPostgres(), "log_ids")+` = 1`, car.scope.CarID, order.ExpenseID); id != logID {
			t.Fatalf("legacy order log ID = %d", id)
		}
		if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM work_order_prices"); count != 0 {
			t.Fatalf("migration published %d existing prices", count)
		}
	}
	checkLegacyOrder()
	payment := migrationValue[int64](t, db, `INSERT INTO expenses(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, ?, 'service', 350000, '', '') RETURNING id`, car.scope.CarID, visitDay)
	newLog := insertLinkedLog(t, car, nil, visitDay, new(domain.Kopecks(350000)))
	migrationExec(t, db, `INSERT INTO service_log_payments(car_id, service_log_id, expense_id) VALUES (?, ?, ?)`,
		car.scope.CarID, newLog, payment)
	migrationExec(t, db, `INSERT INTO work_orders(car_id, expense_id, text, created_at, request_key, request_hash, log_ids)
		VALUES (?, ?, '', ?, 'new', ?, ?)`, car.scope.CarID, payment, visitDay, make([]byte, 32), jsonIDList([]int64{newLog}))
	migrationExec(t, db, `INSERT INTO work_order_prices(car_id, service_log_id, operation, labor_kopecks, materials_kopecks, shared_car_id)
		VALUES (?1, ?2, 'engine_oil', 100000, 250000, ?1)`, car.scope.CarID, newLog)
	if _, err := provider.DownTo(ctx, 50); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, "SELECT count(*) FROM work_orders"); count != 2 {
		t.Fatalf("lost work orders after rollback: %d", count)
	}
	if _, err := provider.UpTo(ctx, 51); err != nil {
		t.Fatal(err)
	}
	checkLegacyOrder()
	assertMigrationForeignKeys(t, db)
}
