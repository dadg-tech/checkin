package garagemcp

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func expenseCall(t *testing.T, client *mcp.ClientSession, name string, args map[string]any, wantError bool) writeReceipt {
	t.Helper()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError != wantError {
		t.Fatalf("%s(%v): unexpected tool result %+v", name, args, result.Content)
	}
	if wantError {
		return writeReceipt{}
	}
	var receipt writeReceipt
	data, err := json.Marshal(result.StructuredContent)
	if err != nil || json.Unmarshal(data, &receipt) != nil || receipt.ID <= 0 {
		t.Fatalf("invalid receipt %s, err=%v", data, err)
	}
	return receipt
}

func TestMCPExpenseCorrections(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	editor := newScopedTestSession(t, db, owner.UserID, store.MCPEditExpenses)
	tools, err := editor.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 2 {
		t.Fatalf("edit scope tools=%v, err=%v", tools, err)
	}
	for _, tool := range tools.Tools {
		a := tool.Annotations
		if a == nil || a.DestructiveHint == nil || !*a.DestructiveHint || a.ReadOnlyHint || !a.IdempotentHint {
			t.Fatalf("unexpected annotations for %s: %+v", tool.Name, a)
		}
	}

	type args = map[string]any
	add := args{"carId": owner.CarID, "date": "2024-01-15", "category": "fuel", "idempotencyKey": "one", "litersMl": 21000, "odometerKm": 10210, "isFullTank": false}
	for _, invalid := range []args{
		{}, {"amountRubles": "0.00"}, {"amountRubles": "1.234"}, {"amountRubles": "92233720368547758.08"},
		{"amountRubles": "12.00", "amountKopecks": 1200}, {"amountKopecks": 1200, "category": "wash", "litersMl": nil},
	} {
		in := maps.Clone(add)
		maps.Copy(in, invalid)
		expenseCall(t, writer, "add_expense", in, true)
	}
	add["amountRubles"] = "1250,50"
	first := expenseCall(t, writer, "add_expense", add, false)
	if !first.Created {
		t.Fatal("first expense was not created")
	}
	rows, err := car.Expenses(ctx, "2024-01")
	if err != nil || len(rows) != 1 || rows[0].Amount != 125050 || rows[0].IsFullTank {
		t.Fatalf("partial fill %+v err=%v", rows, err)
	}
	delete(add, "amountRubles")
	add["amountKopecks"] = 125050
	if got := expenseCall(t, writer, "add_expense", add, false); got.ID != first.ID || got.Created {
		t.Fatalf("currency replay=%+v", got)
	}
	delete(add, "isFullTank")
	expenseCall(t, writer, "add_expense", add, true)
	add["isFullTank"] = false

	change := args{"carId": owner.CarID, "expenseId": first.ID, "idempotencyKey": "one"}
	expenseCall(t, editor, "update_expense", change, true)
	change["date"] = "2999-12-01"
	expenseCall(t, editor, "update_expense", change, true)
	delete(change, "date")
	change["amountRubles"] = "1250.99"
	change["isFullTank"] = true
	change["carId"] = other.CarID
	expenseCall(t, editor, "update_expense", change, true)
	change["carId"] = owner.CarID
	if got := expenseCall(t, editor, "update_expense", change, false); got != first {
		t.Fatalf("change=%+v", got)
	}
	change["amountRubles"] = "1251"
	expenseCall(t, editor, "update_expense", change, true)
	next := maps.Clone(change)
	next["idempotencyKey"] = "next"
	next["odometerKm"] = 10999
	expenseCall(t, editor, "update_expense", next, false)
	change["amountRubles"] = "1250.99"
	if got := expenseCall(t, editor, "update_expense", change, false); got.ID != first.ID || got.Created {
		t.Fatalf("edit replay=%+v", got)
	}
	rows, err = car.Expenses(ctx, "2024-01")
	if err != nil || len(rows) != 1 || rows[0].Amount != 125100 || !rows[0].IsFullTank || rows[0].LitersML == nil || *rows[0].LitersML != 21000 {
		t.Fatalf("edited expense %+v err=%v", rows, err)
	}
	if c, err := car.Car(ctx); err != nil || c.OdometerKm != 10999 {
		t.Fatalf("odometer=%d err=%v", c.OdometerKm, err)
	}

	remove := args{"carId": owner.CarID, "expenseId": first.ID, "idempotencyKey": "one"}
	if got := expenseCall(t, editor, "delete_expense", remove, false); got != first {
		t.Fatalf("delete=%+v", got)
	}
	if got := expenseCall(t, editor, "delete_expense", remove, false); got.ID != first.ID || got.Created {
		t.Fatalf("delete replay=%+v", got)
	}
	if got := expenseCall(t, writer, "add_expense", add, false); got.ID != first.ID || got.Created {
		t.Fatalf("late add=%+v", got)
	}
	if rows, err := car.Expenses(ctx, "2024-01"); err != nil || len(rows) != 0 {
		t.Fatalf("after delete %+v err=%v", rows, err)
	}
	if c, err := car.Car(ctx); err != nil || c.OdometerKm != 0 {
		t.Fatalf("after delete odometer=%d err=%v", c.OdometerKm, err)
	}
	if err := db.ArchiveCar(ctx, owner.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	add["idempotencyKey"] = "archived"
	expenseCall(t, writer, "add_expense", add, true)
	if rows, err := car.Expenses(ctx, "2024-01"); err != nil || len(rows) != 0 {
		t.Fatalf("archived car changed %+v err=%v", rows, err)
	}
}

func TestMCPExpenseProtection(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:edits")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	editor := newScopedTestSession(t, db, other.UserID, store.MCPEditExpenses|store.MCPWrite)
	client := newScopedTestSession(t, db, owner.UserID, store.MCPEditExpenses|store.MCPWrite)
	type args = map[string]any
	add := args{"category": "fuel", "amountRubles": "25", "date": "2024-01-01", "carId": owner.CarID, "idempotencyKey": "owner"}
	owned := expenseCall(t, client, "add_expense", add, false)
	change := args{"expenseId": owned.ID, "carId": owner.CarID, "idempotencyKey": "owner", "amountKopecks": 123}
	remove := args{"expenseId": owned.ID, "carId": owner.CarID, "idempotencyKey": "owner"}
	expenseCall(t, editor, "delete_expense", remove, true)
	expenseCall(t, editor, "update_expense", change, true)
	expenseCall(t, client, "update_expense", change, false)
	expenseCall(t, editor, "update_expense", change, true)
	add["idempotencyKey"] = "editor"
	own := expenseCall(t, editor, "add_expense", add, false)
	change["expenseId"], change["idempotencyKey"] = own.ID, "editor"
	expenseCall(t, editor, "update_expense", change, false)
	remove["expenseId"] = own.ID
	expenseCall(t, editor, "delete_expense", remove, false)
	remove["expenseId"], remove["idempotencyKey"] = owned.ID, "attachment"
	file, err := car.CreateAttachment(ctx, domain.Attachment{ExpenseID: &owned.ID, FilePath: "test.png", OriginalName: "file.png", ContentType: "image/png", SizeBytes: 10})
	if err != nil {
		t.Fatal(err)
	}
	expenseCall(t, client, "delete_expense", remove, true)
	if saved, err := car.Attachment(ctx, file.ID); err != nil || saved.FilePath != file.FilePath {
		t.Fatalf("lost attachment: %+v err=%v", saved, err)
	}
	rows, err := car.Expenses(ctx, "2024-01")
	if err != nil || len(rows) != 1 || !rows[0].IsFullTank || rows[0].Amount != 123 {
		t.Fatalf("unexpected surviving row %+v, err=%v", rows, err)
	}

	work, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Масло", WorkInput: domain.WorkInput{DoneDate: "2024-01-20", Amount: new(domain.Kopecks(500000))},
	}, "linked")
	if err != nil || work.Log.ExpenseID == nil {
		t.Fatalf("expense missing from log: %+v, err=%v", work.Log, err)
	}
	change["expenseId"], change["idempotencyKey"] = *work.Log.ExpenseID, "linked"
	remove["expenseId"], remove["idempotencyKey"] = *work.Log.ExpenseID, "linked"
	expenseCall(t, client, "update_expense", change, true)
	expenseCall(t, client, "delete_expense", remove, true)
}

func TestMCPExpenseEditReadOnly(t *testing.T) {
	t.Parallel()
	db, owner, _ := newTestGarage(t)
	token, digest := GenerateToken()
	if _, err := db.IssueMCPToken(t.Context(), owner.UserID, "edits", digest[:], time.Now(), store.MCPEditExpenses); err != nil {
		t.Fatal(err)
	}
	handler := NewHTTPHandler(db, "", func(context.Context, domain.UserID) error { return domain.ErrAccessReadOnly })
	for _, name := range []string{"update_expense", "delete_expense"} {
		body := fmt.Sprintf(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":%q,"arguments":{"carId":%d,"expenseId":1,"idempotencyKey":"edit"}}}`, name, owner.CarID)
		requireReadOnly(t, handler, token, body)
	}
}

func TestMCPExpenseTelegramIntake(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	client := newScopedTestSession(t, db, owner.UserID, store.MCPEditExpenses)
	for i, linked := range []bool{true, false} {
		data := domain.IntakeData{Source: domain.Voice, Date: "2024-01-20", Category: domain.Service, Amount: 15000}
		if linked {
			data.Works = []domain.IntakeWorkItem{{Title: "Шиномонтаж"}}
		}
		batch, err := car.SaveTelegramIntake(ctx, testOwnerTelegramID, i+1, data, nil)
		if err != nil || batch.Expense == nil || len(batch.ServiceLogs) != len(data.Works) {
			t.Fatalf("unexpected Telegram intake: %+v, err=%v", batch, err)
		}
		args := map[string]any{"carId": owner.CarID, "expenseId": batch.Expense.ID, "idempotencyKey": fmt.Sprintf("intake-%d", i)}
		t.Run(fmt.Sprintf("update-linked-%t", linked), func(t *testing.T) {
			change := maps.Clone(args)
			change["category"] = "wash"
			expenseCall(t, client, "update_expense", change, linked)
		})
		t.Run(fmt.Sprintf("delete-linked-%t", linked), func(t *testing.T) {
			expenseCall(t, client, "delete_expense", args, linked)
		})
	}
	rows, err := car.Expenses(ctx, "2024-01")
	if err != nil || len(rows) != 1 || rows[0].Category != domain.Service {
		t.Fatalf("expected only the original service payment: %+v, err=%v", rows, err)
	}
}
