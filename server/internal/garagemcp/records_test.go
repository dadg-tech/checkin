package garagemcp

import (
	"encoding/json"
	"maps"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func recordHistoryCall(t *testing.T, client *mcp.ClientSession, args map[string]any, wantError bool) store.RecordHistory {
	t.Helper()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: "get_record_history", Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError != wantError {
		t.Fatalf("get_record_history(%v): unexpected result %+v", args, result.Content)
	}
	if wantError {
		return store.RecordHistory{}
	}
	data, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var out store.RecordHistory
	if err := json.Unmarshal(data, &out); err != nil {
		t.Fatalf("invalid history %s: %v", data, err)
	}
	return out
}

func TestMCPRecordEditTools(t *testing.T) {
	t.Parallel()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	editor := newScopedTestSession(t, db, owner.UserID, store.MCPEditRecords)
	tools, err := editor.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, tool := range tools.Tools {
		names = append(names, tool.Name)
		if tool.Annotations == nil {
			t.Fatalf("%s lacks annotations", tool.Name)
		}
		if tool.Name == "get_record_history" {
			if !tool.Annotations.ReadOnlyHint {
				t.Fatalf("history tool is not read-only: %+v", tool.Annotations)
			}
			continue
		}
		if tool.Annotations.ReadOnlyHint || tool.Annotations.DestructiveHint == nil || !*tool.Annotations.DestructiveHint || !tool.Annotations.IdempotentHint {
			t.Fatalf("unexpected annotations for %s: %+v", tool.Name, tool.Annotations)
		}
	}
	slices.Sort(names)
	want := []string{"delete_service_log", "get_record_history", "restore_record", "update_odometer_reading", "update_service_log"}
	if !slices.Equal(names, want) {
		t.Fatalf("edit_records tools = %v, want %v", names, want)
	}

	logReceipt := expenseCall(t, writer, "add_service_log", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "log-1", "kind": "service",
		"title": "Масло", "doneDate": "2026-01-10", "odometerKm": 80000, "comment": "старый",
	}, false)
	logID := logReceipt.ID
	change := map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "edit-log",
		"title": "Замена масла", "doneDate": "2026-01-11", "odometerKm": 80500, "comment": "новый",
	}
	expenseCall(t, editor, "update_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "empty-edit",
	}, true)
	bad := maps.Clone(change)
	bad["idempotencyKey"], bad["doneDate"] = "future", "2999-01-01"
	expenseCall(t, editor, "update_service_log", bad, true)
	bad = maps.Clone(change)
	bad["idempotencyKey"], bad["title"] = "blank", "   "
	expenseCall(t, editor, "update_service_log", bad, true)
	bad = maps.Clone(change)
	bad["idempotencyKey"], bad["carId"] = "foreign", 999
	expenseCall(t, editor, "update_service_log", bad, true)
	if got := expenseCall(t, editor, "update_service_log", change, false); got.ID != logID || !got.Created {
		t.Fatalf("update service log = %+v", got)
	}
	if got := expenseCall(t, editor, "update_service_log", change, false); got.ID != logID || got.Created {
		t.Fatalf("update replay = %+v", got)
	}
	changed := maps.Clone(change)
	changed["title"] = "Другое"
	expenseCall(t, editor, "update_service_log", changed, true)
	history := recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "serviceLogId": logID}, false)
	if history.RecordType != store.RecordTypeServiceLog || history.RecordID != logID || history.Deleted ||
		len(history.Items) != 1 || history.Items[0].Action != "update" || len(history.Items[0].Changes) != 4 ||
		history.Items[0].Actor == nil || history.Items[0].Actor.ID != owner.UserID {
		t.Fatalf("service log history = %+v", history)
	}
	if got := expenseCall(t, editor, "delete_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "delete-log",
	}, false); got.ID != logID {
		t.Fatalf("delete service log = %+v", got)
	}
	if logs, err := car.ServiceLogs(t.Context()); err != nil || len(logs) != 0 {
		t.Fatalf("logs after delete = %+v err=%v", logs, err)
	}
	history = recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "serviceLogId": logID}, false)
	if !history.Deleted || history.DeletedAt == nil || len(history.Items) != 2 || history.Items[1].Action != "delete" {
		t.Fatalf("history after delete = %+v", history)
	}
	if got := expenseCall(t, editor, "restore_record", map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "restore-log",
	}, false); got.ID != logID || !got.Created {
		t.Fatalf("restore service log = %+v", got)
	}
	if got := expenseCall(t, editor, "restore_record", map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "restore-log",
	}, false); got.ID != logID || got.Created {
		t.Fatalf("restore replay = %+v", got)
	}
	expenseCall(t, editor, "restore_record", map[string]any{
		"carId": owner.CarID, "serviceLogId": logID, "idempotencyKey": "restore-log-again",
	}, true)
	history = recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "serviceLogId": logID}, false)
	if history.Deleted || len(history.Items) != 3 || history.Items[2].Action != "restore" {
		t.Fatalf("history after restore = %+v", history)
	}

	reading := expenseCall(t, writer, "add_odometer_reading", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "reading-1", "recordedDate": "2026-01-01", "odometerKm": 50000,
	}, false)
	readingChange := map[string]any{
		"carId": owner.CarID, "readingId": reading.ID, "idempotencyKey": "edit-reading",
		"recordedDate": "2026-01-02", "odometerKm": 50100,
	}
	futureReading := maps.Clone(readingChange)
	futureReading["idempotencyKey"], futureReading["recordedDate"] = "future-reading", "2999-01-01"
	expenseCall(t, editor, "update_odometer_reading", futureReading, true)
	if got := expenseCall(t, editor, "update_odometer_reading", readingChange, false); got.ID != reading.ID || !got.Created {
		t.Fatalf("update reading = %+v", got)
	}
	if got := expenseCall(t, editor, "update_odometer_reading", readingChange, false); got.ID != reading.ID || got.Created {
		t.Fatalf("update reading replay = %+v", got)
	}
	readingHistory := recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "readingId": reading.ID}, false)
	if readingHistory.RecordType != store.RecordTypeOdometerReading || len(readingHistory.Items) != 1 ||
		readingHistory.Items[0].Action != "update" || len(readingHistory.Items[0].Changes) != 2 {
		t.Fatalf("reading history = %+v", readingHistory)
	}
	if saved, err := car.Readings(t.Context()); err != nil || len(saved) != 2 || saved[0].OdometerKm != 80500 ||
		saved[1].ID != reading.ID || saved[1].OdometerKm != 50100 || saved[1].RecordedDate != "2026-01-02" {
		t.Fatalf("readings = %+v err=%v", saved, err)
	}
	for _, args := range []map[string]any{
		{"carId": owner.CarID},
		{"carId": owner.CarID, "serviceLogId": logID, "readingId": reading.ID},
		{"carId": owner.CarID, "expenseId": 0},
		{"serviceLogId": logID},
	} {
		recordHistoryCall(t, editor, args, true)
		restore := maps.Clone(args)
		restore["idempotencyKey"] = "bad-target"
		expenseCall(t, editor, "restore_record", restore, true)
	}

	empty := maps.Clone(readingChange)
	delete(empty, "recordedDate")
	delete(empty, "odometerKm")
	expenseCall(t, editor, "update_odometer_reading", empty, true)
}

func TestMCPRecordEditFamilyProtection(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:records")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	editor := newScopedTestSession(t, db, other.UserID, store.MCPEditRecords|store.MCPWrite)
	client := newScopedTestSession(t, db, owner.UserID, store.MCPEditRecords|store.MCPWrite)
	log := expenseCall(t, client, "add_service_log", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "owner-log", "kind": "repair", "title": "Ремонт", "doneDate": "2026-01-10",
	}, false)
	title := "Чужой"
	if got := expenseCall(t, editor, "update_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": log.ID, "idempotencyKey": "foreign-edit", "title": title,
	}, true); got.ID != 0 {
		t.Fatal("unexpected receipt")
	}
	expenseCall(t, editor, "delete_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": log.ID, "idempotencyKey": "foreign-delete",
	}, true)
	recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "serviceLogId": log.ID}, true)
	recordHistoryCall(t, client, map[string]any{"carId": owner.CarID, "serviceLogId": log.ID}, false)
	expenseCall(t, client, "update_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": log.ID, "idempotencyKey": "owner-edit", "title": "Владелец",
	}, false)
	recordHistoryCall(t, client, map[string]any{"carId": owner.CarID, "serviceLogId": log.ID}, false)

	own := expenseCall(t, editor, "add_service_log", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "editor-log", "kind": "repair", "title": "Своя работа", "doneDate": "2026-01-11",
	}, false)
	expenseCall(t, editor, "update_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": own.ID, "idempotencyKey": "editor-edit", "title": "Своя правка",
	}, false)
	recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "serviceLogId": own.ID}, false)
	expenseCall(t, editor, "delete_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": own.ID, "idempotencyKey": "editor-delete",
	}, false)
	expenseCall(t, editor, "restore_record", map[string]any{
		"carId": owner.CarID, "serviceLogId": own.ID, "idempotencyKey": "editor-restore",
	}, false)
	expenseCall(t, client, "delete_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": own.ID, "idempotencyKey": "owner-delete-editor",
	}, false)
	expenseCall(t, editor, "restore_record", map[string]any{
		"carId": owner.CarID, "serviceLogId": own.ID, "idempotencyKey": "editor-restore-owner-deleted",
	}, false)

	expense := expenseCall(t, client, "add_expense", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "owner-expense", "date": "2026-01-12", "category": "wash", "amountKopecks": 1000,
	}, false)
	recordHistoryCall(t, editor, map[string]any{"carId": owner.CarID, "expenseId": expense.ID}, true)
	recordHistoryCall(t, client, map[string]any{"carId": owner.CarID, "expenseId": expense.ID}, false)
}

func TestMCPRecordEditsRejectLinkedAndRestoreExpense(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	records := newScopedTestSession(t, db, owner.UserID, store.MCPEditRecords|store.MCPEditExpenses)
	paid := expenseCall(t, writer, "add_service_log", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "paid-log", "kind": "service", "title": "Платное ТО",
		"doneDate": "2026-01-13", "amountKopecks": 500000,
	}, false)
	expenseCall(t, records, "update_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": paid.ID, "idempotencyKey": "linked-edit", "title": "Нельзя",
	}, true)
	expenseCall(t, records, "delete_service_log", map[string]any{
		"carId": owner.CarID, "serviceLogId": paid.ID, "idempotencyKey": "linked-delete",
	}, true)

	var linkedExpenseID int64
	if err := db.DB.QueryRowContext(ctx, `SELECT expense_id FROM service_logs WHERE car_id = ? AND id = ?`, owner.CarID, paid.ID).Scan(&linkedExpenseID); err != nil {
		t.Fatal(err)
	}
	amount := "1250.50"
	expenseCall(t, records, "update_expense", map[string]any{
		"carId": owner.CarID, "expenseId": linkedExpenseID, "idempotencyKey": "linked-expense-edit", "amountRubles": amount,
	}, true)
	standalone := expenseCall(t, writer, "add_expense", map[string]any{
		"carId": owner.CarID, "idempotencyKey": "standalone", "date": "2026-01-14", "category": "fuel",
		"amountRubles": "25.00", "litersMl": 20000, "odometerKm": 70000, "isFullTank": true, "comment": "старый",
	}, false)
	expenseCall(t, records, "update_expense", map[string]any{
		"carId": owner.CarID, "expenseId": standalone.ID, "idempotencyKey": "expense-edit",
		"amountRubles": "30.00", "comment": "новый",
	}, false)
	history := recordHistoryCall(t, records, map[string]any{"carId": owner.CarID, "expenseId": standalone.ID}, false)
	if history.RecordType != store.RecordTypeExpense || len(history.Items) != 1 || history.Items[0].Action != "update" ||
		history.Items[0].Actor == nil || history.Items[0].Actor.ID != owner.UserID {
		t.Fatalf("expense history = %+v", history)
	}
	expenseCall(t, records, "delete_expense", map[string]any{
		"carId": owner.CarID, "expenseId": standalone.ID, "idempotencyKey": "expense-delete",
	}, false)
	if rows, err := car.Expenses(ctx, "2026-01"); err != nil || len(rows) != 1 || rows[0].ID != linkedExpenseID {
		t.Fatalf("expenses after delete = %+v err=%v", rows, err)
	}
	expenseCall(t, records, "restore_record", map[string]any{
		"carId": owner.CarID, "expenseId": standalone.ID, "idempotencyKey": "expense-restore",
	}, false)
	rows, err := car.Expenses(ctx, "2026-01")
	if err != nil || len(rows) != 2 {
		t.Fatalf("restored expense = %+v err=%v", rows, err)
	}
	found := false
	for _, row := range rows {
		if row.ID == standalone.ID && row.Amount == 3000 {
			found = true
		}
	}
	if !found {
		t.Fatalf("restored expense missing = %+v", rows)
	}
	history = recordHistoryCall(t, records, map[string]any{"carId": owner.CarID, "expenseId": standalone.ID}, false)
	if history.Deleted || len(history.Items) != 3 || history.Items[2].Action != "restore" {
		t.Fatalf("history after restore = %+v", history)
	}
	if carState, err := car.Car(ctx); err != nil || carState.OdometerKm != 70000 {
		t.Fatalf("odometer after restore = %+v err=%v", carState, err)
	}
}
