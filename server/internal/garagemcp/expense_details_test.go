package garagemcp

import (
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestMCPExpenseDetailsFields(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	editor := newScopedTestSession(t, db, owner.UserID, store.MCPEditExpenses)
	type args = map[string]any

	original := expenseCall(t, writer, "add_expense", args{
		"carId": owner.CarID, "idempotencyKey": "details-original", "date": "2024-07-10",
		"category": "service", "amountKopecks": 100000, "comment": "ТО",
	}, false)
	details := expenseCall(t, writer, "add_expense", args{
		"carId": owner.CarID, "idempotencyKey": "details-1", "date": "2024-07", "datePrecision": "month",
		"category": "fuel", "amountKopecks": 4500, "litersMl": 30000, "tankStatus": "unknown",
		"source": "sber", "externalTransactionId": "bank-op-7", "subcategory": "fuel_card",
		"lineItems": []map[string]any{
			{"kind": "work", "name": "Замена масла", "quantity": 1, "amountKopecks": 3000},
			{"kind": "part", "name": "Фильтр", "quantity": 1, "unitPriceKopecks": 1500, "amountKopecks": 1500},
		},
	}, false)
	rows, err := car.Expenses(ctx, "2024-07")
	if err != nil || len(rows) != 2 {
		t.Fatalf("rows=%d err=%v", len(rows), err)
	}
	var saved domain.Expense
	for _, e := range rows {
		if e.ID == details.ID {
			saved = e
		}
	}
	if saved.Date != "2024-07-01" || saved.DatePrecision != domain.DateMonth ||
		saved.TankStatus != domain.TankUnknown || saved.IsFullTank ||
		saved.Source != domain.Sber || saved.ExternalTransactionID == nil || *saved.ExternalTransactionID != "bank-op-7" ||
		len(saved.LineItems) != 2 || saved.LineItems[1].AmountKopecks != 1500 {
		t.Fatalf("saved details=%+v", saved)
	}
	refund := expenseCall(t, writer, "add_expense", args{
		"carId": owner.CarID, "idempotencyKey": "details-refund", "date": "2024-07-11",
		"category": "service", "amountKopecks": 25000,
		"refundOfExpenseId": original.ID, "refundReason": "Частичный возврат",
		"links": []map[string]any{
			{"type": "related", "targetType": "expense", "targetId": original.ID},
		},
	}, false)
	var refunded domain.Expense
	rows, err = car.Expenses(ctx, "2024-07")
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range rows {
		if e.ID == refund.ID {
			refunded = e
		}
	}
	if !refunded.IsRefund || refunded.RefundOfExpenseID == nil || *refunded.RefundOfExpenseID != original.ID ||
		refunded.RefundReason != "Частичный возврат" || len(refunded.Links) != 1 || refunded.Links[0].TargetID != original.ID {
		t.Fatalf("refund details=%+v", refunded)
	}
	timeline, err := readCarTimeline(ctx, car, timelineInput{Year: "2024"})
	if err != nil {
		t.Fatal(err)
	}
	var precise, linked bool
	for _, event := range timeline.Items {
		if event.Type == store.TimelineExpense && event.ID == details.ID {
			precise = event.DatePrecision == domain.DateMonth
		}
		if event.Type == store.TimelineExpense && event.ID == refund.ID {
			linked = event.RefundOfExpenseID != nil && *event.RefundOfExpenseID == original.ID
		}
	}
	if !precise || !linked {
		t.Fatalf("missing precision or refund on timeline: %+v", timeline)
	}
	change := args{
		"carId": owner.CarID, "expenseId": details.ID, "idempotencyKey": "details-edit",
		"tankStatus": "full", "lineItems": []map[string]any{
			{"kind": "work", "name": "Замена масла", "quantity": 1, "amountKopecks": 4500},
		},
	}
	if got := expenseCall(t, editor, "update_expense", change, false); got != details {
		t.Fatalf("update receipt=%+v", got)
	}
	saved, err = car.ExpenseByID(ctx, details.ID)
	if err != nil || saved.TankStatus != domain.TankFull || !saved.IsFullTank || len(saved.LineItems) != 1 {
		t.Fatalf("updated details=%+v err=%v", saved, err)
	}
}
