package store

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"math/big"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestExpenseDetailsRoundTripAndExternalDedup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 111)
	ctx = WithActor(ctx, car.scope.UserID)

	base, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-04-10", Category: domain.Service, Amount: 50000, Source: domain.Manual,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	unitPrice := domain.Kopecks(2500)
	external := "bank-op-1"
	ml := int64(30000)
	created, inserted, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-05", DatePrecision: domain.DateMonth, Category: domain.Fuel, Subcategory: "fuel_card",
		Amount: 4500, LitersML: &ml, IsFullTank: false, TankStatus: domain.TankUnknown,
		Source: domain.Sber, ExternalTransactionID: &external, Comment: "АЗС",
		LineItems: []domain.ExpenseLineItem{
			{Kind: "part", Name: "Фильтр", Quantity: 2, UnitPriceKopecks: &unitPrice, AmountKopecks: 5000},
			{Kind: "work", Name: "Замена", Quantity: 1, AmountKopecks: 3000},
		},
		Links: []domain.ExpenseLink{
			{Type: "related", TargetType: "expense", TargetID: base.ID},
			{Type: "receipt", TargetType: "line_item", TargetID: 1},
		},
	}, "", nil)
	if err != nil || !inserted {
		t.Fatalf("create details: %+v inserted=%v err=%v", created, inserted, err)
	}
	if created.Date != "2024-05-01" || created.DatePrecision != domain.DateMonth ||
		created.TankStatus != domain.TankUnknown || created.IsFullTank ||
		created.ExternalTransactionID == nil || *created.ExternalTransactionID != external ||
		len(created.LineItems) != 2 || created.LineItems[1].AmountKopecks != 3000 ||
		len(created.Links) != 2 {
		t.Fatalf("stored details = %+v", created)
	}
	monthRows, err := car.Expenses(ctx, "2024-05")
	if err != nil || len(monthRows) != 1 || len(monthRows[0].LineItems) != 2 || len(monthRows[0].Links) != 2 {
		t.Fatalf("month details = %+v err=%v", monthRows, err)
	}
	duplicate, again, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-05", DatePrecision: domain.DateMonth, Category: domain.Fuel, Subcategory: "fuel_card",
		Amount: 4500, LitersML: &ml, IsFullTank: false, TankStatus: domain.TankUnknown,
		Source: domain.Sber, ExternalTransactionID: &external, Comment: "АЗС",
		LineItems: created.LineItems, Links: created.Links,
	}, "", nil)
	if err != nil || again || duplicate.ID != created.ID {
		t.Fatalf("external duplicate = %+v again=%v err=%v", duplicate, again, err)
	}
	changed := created.Amount + 1
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-05", DatePrecision: domain.DateMonth, Category: domain.Fuel, Subcategory: "fuel_card",
		Amount: changed, LitersML: &ml, IsFullTank: false, TankStatus: domain.TankUnknown,
		Source: domain.Sber, ExternalTransactionID: &external, Comment: "АЗС",
		LineItems: created.LineItems, Links: created.Links,
	}, "", nil); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed external duplicate err=%v", err)
	}
}

func TestExpenseRefundAndTankUnknownAnalytics(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 112)
	ctx = WithActor(ctx, car.scope.UserID)

	original, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-01-10", Category: domain.Wash, Amount: 10000, Source: domain.Manual,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	refundID := original.ID
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-01-12", Category: domain.Wash, Amount: 4000, Source: domain.Manual,
		RefundOfExpenseID: &refundID, RefundReason: "Повреждение кузова",
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	summary, err := car.SummaryForPeriod(ctx, "2026-01", domain.SummaryMonth)
	if err != nil || summary.TotalKopecks.Cmp(big.NewInt(6000)) != 0 {
		t.Fatalf("refund summary = %+v err=%v", summary, err)
	}
	cost := summary.OwnershipCost
	if cost == nil || cost.FuelWashKopecks.Cmp(big.NewInt(6000)) != 0 {
		t.Fatalf("refund ownership cost = %+v", cost)
	}

	odo1, odo2, odo3 := int64(1000), int64(1300), int64(1600)
	l1, l2, l3 := int64(40000), int64(20000), int64(25000)
	for _, e := range []domain.Expense{
		{Date: "2026-02-01", Category: domain.Fuel, Amount: 4000, LitersML: &l1, OdometerKm: &odo1, Source: domain.Manual, TankStatus: domain.TankFull},
		{Date: "2026-02-02", Category: domain.Fuel, Amount: 2000, LitersML: &l2, OdometerKm: &odo2, Source: domain.Sber, TankStatus: domain.TankUnknown},
		{Date: "2026-02-03", Category: domain.Fuel, Amount: 2500, LitersML: &l3, OdometerKm: &odo3, Source: domain.Manual, TankStatus: domain.TankFull},
	} {
		if _, _, err := car.CreateExpenseWithTemplate(ctx, e, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	history, err := car.FuelHistory(ctx, "2026-02-01", "2026-02-28")
	if err != nil {
		t.Fatal(err)
	}
	for _, point := range history.Consumption {
		if point.LitersPer100Km != nil {
			t.Fatalf("unknown tank distorted consumption: %+v", history.Consumption)
		}
	}
	feb, err := car.SummaryForPeriod(ctx, "2026-02", domain.SummaryMonth)
	if err != nil || feb.FuelCount != 3 || feb.TotalLiters != 85 {
		t.Fatalf("unknown fuel summary = %+v err=%v", feb, err)
	}
}

func TestMCPExpenseLegacyReceiptsReplay(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 113)
	ctx = WithActor(ctx, car.scope.UserID)

	ml := int64(21000)
	km := int64(10210)
	amount := domain.Kopecks(125050)
	date, category, full, comment := "2024-01-15", domain.Fuel, false, ""
	expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: date, Category: category, Amount: amount, LitersML: &ml, OdometerKm: &km,
		IsFullTank: full, Source: domain.Manual,
	}, "mcp:add_expense:old", nil)
	if err != nil {
		t.Fatal(err)
	}
	oldInput := []any{car.scope.ActorID, expense.Date, expense.Category, expense.Amount, expense.LitersML, expense.OdometerKm, expense.IsFullTank, expense.Comment}
	raw, _ := json.Marshal(oldInput)
	digest := sha256.Sum256(raw)
	migrationExec(t, db, `INSERT INTO mcp_action_receipts(car_id, request_key, request_digest, result_id)
		VALUES (?, 'mcp:add_expense:old', ?, ?)`, car.scope.CarID, digest[:], expense.ID)
	changes := ExpenseChanges{
		Date: &date, Category: &category, Amount: &amount, LitersML: &ml, OdometerKm: &km,
		IsFullTank: &full, Comment: &comment,
	}
	id, inserted, err := car.MCPAddExpense(ctx, changes, "mcp:add_expense:old")
	if err != nil || inserted || id != expense.ID {
		t.Fatalf("legacy add replay id=%d inserted=%v err=%v", id, inserted, err)
	}

	updatedAmount := domain.Kopecks(125100)
	newDate := "2024-01-16"
	legacyPatch := struct {
		Date       *string
		Category   *domain.Category
		Amount     *domain.Kopecks
		LitersML   *int64
		OdometerKm *int64
		IsFullTank *bool
		Comment    *string
	}{Date: &newDate, Amount: &updatedAmount}
	raw, _ = json.Marshal([]any{expense.ID, []any{car.scope.ActorID, legacyPatch}})
	digest = sha256.Sum256(raw)
	migrationExec(t, db, `INSERT INTO mcp_action_receipts(car_id, request_key, request_digest, result_id)
		VALUES (?, 'mcp:update_expense:old', ?, ?)`, car.scope.CarID, digest[:], expense.ID)
	patch := ExpenseChanges{Date: &newDate, Amount: &updatedAmount}
	id, inserted, err = car.MCPUpdateExpense(ctx, expense.ID, patch, "mcp:update_expense:old")
	if err != nil || inserted || id != expense.ID {
		t.Fatalf("legacy update replay id=%d inserted=%v err=%v", id, inserted, err)
	}
	saved, err := car.ExpenseByID(ctx, expense.ID)
	if err != nil || saved.Amount != amount || saved.Date != date {
		t.Fatalf("legacy replay mutated expense: %+v err=%v", saved, err)
	}
	changedAmount := amount + 1
	conflicting := ExpenseChanges{Amount: &changedAmount}
	if _, _, err := car.MCPUpdateExpense(ctx, expense.ID, conflicting, "mcp:update_expense:old"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("legacy receipt accepted changed payload: %v", err)
	}
	newPatch := ExpenseChanges{TankStatus: new(domain.TankUnknown)}
	newRaw, _ := json.Marshal([]any{car.scope.ActorID, newPatch})
	if string(newRaw) == "" {
		t.Fatal("empty digest")
	}
}

func TestExpenseDatePrecisionMonthInSummaryAndMonthly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 114)
	ctx = WithActor(ctx, car.scope.UserID)
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-03", DatePrecision: domain.DateMonth, Category: domain.TireExpense,
		Amount: 30000, Source: domain.Manual, Subcategory: "tire_set",
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	summary, err := car.SummaryForPeriod(ctx, "2026-03", domain.SummaryMonth)
	if err != nil || summary.TotalKopecks.Cmp(big.NewInt(30000)) != 0 || len(summary.ByCategory) != 1 ||
		summary.ByCategory[0].Category != domain.TireExpense {
		t.Fatalf("month precision summary = %+v err=%v", summary, err)
	}
	points, err := car.MonthlyExpenses(ctx, time.Date(2026, time.March, 1, 0, 0, 0, 0, time.UTC))
	if err != nil || len(points) == 0 || points[len(points)-1].TotalKopecks.Cmp(big.NewInt(30000)) != 0 {
		t.Fatalf("month precision monthly = %+v err=%v", points, err)
	}
}
