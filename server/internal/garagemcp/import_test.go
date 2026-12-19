package garagemcp

import (
	"encoding/json"
	"fmt"
	"maps"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func importCall(t *testing.T, client *mcp.ClientSession, name string, args map[string]any, out any, wantError bool) {
	t.Helper()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatal(err)
	}
	if result.IsError != wantError {
		data, _ := json.Marshal(result.Content)
		t.Fatalf("%s(%v): unexpected tool result %s", name, args, data)
	}
	if wantError || out == nil {
		return
	}
	data, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, out); err != nil {
		t.Fatalf("%s: invalid structured content %s: %v", name, data, err)
	}
}

func TestMCPImportExpensesFortyRowsAndScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	session := newScopedTestSession(t, db, owner.UserID, store.MCPImportExpenses)

	tools, err := session.ListTools(ctx, nil)
	if err != nil || len(tools.Tools) != 4 {
		t.Fatalf("import scope tools=%v err=%v", tools, err)
	}
	expected := map[string][3]bool{
		"preview_import_expenses": {false, false, false},
		"commit_import_expenses":  {false, false, true},
		"get_import_status":       {true, false, true},
		"rollback_import":         {false, true, true},
	}
	for _, tool := range tools.Tools {
		want, ok := expected[tool.Name]
		a := tool.Annotations
		if !ok || a == nil || a.ReadOnlyHint != want[0] || a.DestructiveHint == nil || *a.DestructiveHint != want[1] || a.IdempotentHint != want[2] {
			t.Fatalf("unexpected tool/annotations %s: %+v", tool.Name, a)
		}
		meta, _ := json.Marshal(tool.Meta)
		if !strings.Contains(string(meta), `"import_expenses"`) {
			t.Fatalf("tool %s misses import_expenses OAuth metadata: %s", tool.Name, meta)
		}
	}

	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	writeTools, err := writer.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, tool := range writeTools.Tools {
		if _, ok := expected[tool.Name]; ok {
			t.Fatalf("write token discovered %s", tool.Name)
		}
	}

	rows := make([]map[string]any, 0, 40)
	for i := range 40 {
		rows = append(rows, map[string]any{
			"date": "2024-01-15", "category": "wash",
			"amountKopecks": 1000 + i, "comment": fmt.Sprintf("import row %d", i+1),
		})
	}
	var preview store.MCPImportStatus
	importCall(t, session, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": rows,
	}, &preview, false)
	if preview.ImportID <= 0 || preview.Status != "preview" || preview.Total != 40 || preview.Ready != 40 || len(preview.Rows) != 40 {
		t.Fatalf("preview=%+v", preview)
	}

	importCall(t, session, "preview_import_expenses", map[string]any{
		"carId": other.CarID, "rows": rows[:1],
	}, nil, true)

	var status store.MCPImportStatus
	importCall(t, session, "get_import_status", map[string]any{
		"carId": owner.CarID, "importId": preview.ImportID,
	}, &status, false)
	if status.ImportID != preview.ImportID || status.Status != "preview" || status.Ready != 40 {
		t.Fatalf("status=%+v", status)
	}

	var committed importActionResult
	commitArgs := map[string]any{
		"carId": owner.CarID, "importId": preview.ImportID, "idempotencyKey": "forty-rows",
	}
	importCall(t, session, "commit_import_expenses", commitArgs, &committed, false)
	if committed.Replayed || committed.Status != "committed" || committed.Created != 40 || committed.Error != 0 || committed.CreatedKopecks != preview.TotalKopecks {
		t.Fatalf("commit=%+v", committed)
	}
	for _, row := range committed.Rows {
		if row.Status != "created" || row.ExpenseID == nil {
			t.Fatalf("row report=%+v", row)
		}
	}
	expenses, err := car.Expenses(ctx, "2024-01")
	if err != nil || len(expenses) != 40 {
		t.Fatalf("expenses=%d err=%v", len(expenses), err)
	}

	var replay importActionResult
	importCall(t, session, "commit_import_expenses", commitArgs, &replay, false)
	if !replay.Replayed || replay.Created != 40 || replay.ImportID != preview.ImportID {
		t.Fatalf("replay=%+v", replay)
	}
	expenses, err = car.Expenses(ctx, "2024-01")
	if err != nil || len(expenses) != 40 {
		t.Fatalf("replayed expenses=%d err=%v", len(expenses), err)
	}

	conflictArgs := maps.Clone(commitArgs)
	conflictArgs["skipRows"] = []int{1}
	importCall(t, session, "commit_import_expenses", conflictArgs, nil, true)
	secondKey := maps.Clone(commitArgs)
	secondKey["idempotencyKey"] = "forty-rows-second"
	importCall(t, session, "commit_import_expenses", secondKey, nil, true)

	var rollback importActionResult
	rollbackArgs := map[string]any{
		"carId": owner.CarID, "importId": preview.ImportID, "idempotencyKey": "rollback-forty",
	}
	importCall(t, session, "rollback_import", rollbackArgs, &rollback, false)
	if rollback.Replayed || rollback.Status != "rolled_back" || rollback.RolledBack != 40 {
		t.Fatalf("rollback=%+v", rollback)
	}
	expenses, err = car.Expenses(ctx, "2024-01")
	if err != nil || len(expenses) != 0 {
		t.Fatalf("after rollback expenses=%d err=%v", len(expenses), err)
	}
	var rollbackReplay importActionResult
	importCall(t, session, "rollback_import", rollbackArgs, &rollbackReplay, false)
	if !rollbackReplay.Replayed || rollbackReplay.Status != "rolled_back" {
		t.Fatalf("rollback replay=%+v", rollbackReplay)
	}
}

func TestMCPImportExpenseDetailsAndExternalId(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	session := newScopedTestSession(t, db, owner.UserID, store.MCPImportExpenses)
	rows := []map[string]any{
		{
			"date": "2024-07", "category": "fuel", "amountKopecks": 4500,
			"litersMl": 30000, "tankStatus": "unknown", "source": "sber",
			"externalTransactionId": "bank-op-1", "comment": "АЗС",
		},
		{
			"date": "2024-07-02", "category": "wash", "amountKopecks": 999,
			"source": "sber", "externalTransactionId": "bank-op-1", "comment": "same bank op",
		},
		{
			"date": "2024-07-03", "category": "service", "amountKopecks": 8000,
			"lineItems": []map[string]any{
				{"kind": "work", "name": "Замена масла", "quantity": 1, "amountKopecks": 5000},
				{"kind": "part", "name": "Фильтр", "quantity": 1, "amountKopecks": 3000},
			},
		},
		{"date": "2024-07-04", "category": "fuel", "amountKopecks": 1000, "tankStatus": "half"},
	}
	var preview store.MCPImportStatus
	importCall(t, session, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": rows,
	}, &preview, false)
	if preview.Ready != 2 || preview.Duplicates != 1 || preview.Invalid != 1 {
		t.Fatalf("details preview counts=%+v", preview)
	}
	first := preview.Rows[0]
	if first.Status != "ready" || first.Date != "2024-07-01" || first.DatePrecision != domain.DateMonth ||
		first.TankStatus != "unknown" || first.Source != domain.Sber || first.ExternalTransactionID != "bank-op-1" ||
		first.LitersML == nil || *first.LitersML != 30000 {
		t.Fatalf("details preview first=%+v", first)
	}
	if preview.Rows[1].Status != "duplicate" || preview.Rows[1].MatchRow != 1 || preview.Rows[1].MatchReason != "externalTransactionId" {
		t.Fatalf("details duplicate=%+v", preview.Rows[1])
	}
	if preview.Rows[2].Status != "ready" || len(preview.Rows[2].LineItems) != 2 {
		t.Fatalf("details lineItems=%+v", preview.Rows[2])
	}
	if preview.Rows[3].Status != "invalid" || preview.Rows[3].Error == nil || preview.Rows[3].Error.Field != "tankStatus" {
		t.Fatalf("details invalid=%+v", preview.Rows[3])
	}
	var committed importActionResult
	importCall(t, session, "commit_import_expenses", map[string]any{
		"carId": owner.CarID, "importId": preview.ImportID, "idempotencyKey": "details",
	}, &committed, false)
	if committed.Created != 2 || committed.Error != 1 || committed.Duplicate != 1 {
		t.Fatalf("details commit=%+v", committed)
	}
	expenses, err := car.Expenses(ctx, "2024-07")
	if err != nil || len(expenses) != 2 {
		t.Fatalf("details expenses=%d err=%v", len(expenses), err)
	}
	var fuel *domain.Expense
	for i := range expenses {
		if expenses[i].Category == domain.Fuel {
			fuel = &expenses[i]
		}
	}
	if fuel == nil || fuel.TankStatus != domain.TankUnknown || fuel.IsFullTank ||
		fuel.ExternalTransactionID == nil || *fuel.ExternalTransactionID != "bank-op-1" ||
		fuel.DatePrecision != domain.DateMonth || fuel.Source != domain.Sber {
		t.Fatalf("stored fuel=%+v", fuel)
	}
	late := []map[string]any{{
		"date": "2024-08-01", "category": "wash", "amountKopecks": 500,
		"source": "sber", "externalTransactionId": "bank-op-1",
	}}
	var second store.MCPImportStatus
	importCall(t, session, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": late,
	}, &second, false)
	if second.Duplicates != 1 || second.Rows[0].MatchReason != "externalTransactionId" || second.Rows[0].MatchExpenseID == 0 {
		t.Fatalf("details late duplicate=%+v", second)
	}
}

func TestMCPImportExpensesFamilyIsolationAndConflicts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:edits")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	ownerSession := newScopedTestSession(t, db, owner.UserID, store.MCPImportExpenses)
	editorSession := newScopedTestSession(t, db, other.UserID, store.MCPImportExpenses)
	writer := newScopedTestSession(t, db, owner.UserID, store.MCPWrite)
	expenseCall(t, writer, "add_expense", map[string]any{
		"carId": owner.CarID, "date": "2024-05-01", "category": "service",
		"amountKopecks": 5000, "comment": "owner existing", "idempotencyKey": "seed-existing",
	}, false)

	ownerRows := []map[string]any{
		{"date": "2024-05-01", "category": "service", "amountKopecks": 5000, "comment": "owner existing"},
		{"date": "2024-05-01", "category": "service", "amountKopecks": 5000, "comment": "owner possible"},
		{"date": "2024-05-02", "category": "wash", "amountKopecks": 700, "comment": "owner fresh"},
		{"date": "2024-05-02", "category": "wash", "amountKopecks": 700, "comment": "owner fresh"},
		{"date": "not-a-date", "category": "wash", "amountKopecks": 100},
	}
	var ownerPreview store.MCPImportStatus
	importCall(t, ownerSession, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": ownerRows,
	}, &ownerPreview, false)
	if ownerPreview.Ready != 1 || ownerPreview.Possible != 1 || ownerPreview.Duplicates != 2 || ownerPreview.Invalid != 1 {
		t.Fatalf("owner preview=%+v", ownerPreview)
	}
	if ownerPreview.Rows[0].Status != "duplicate" || ownerPreview.Rows[0].MatchReason != "sameFields" ||
		ownerPreview.Rows[1].Status != "possible" || ownerPreview.Rows[2].Status != "ready" ||
		ownerPreview.Rows[3].Status != "duplicate" || ownerPreview.Rows[4].Status != "invalid" || ownerPreview.Rows[4].Error == nil {
		t.Fatalf("owner preview rows=%+v", ownerPreview.Rows)
	}

	for _, call := range []struct {
		name string
		args map[string]any
	}{
		{"get_import_status", map[string]any{"carId": owner.CarID, "importId": ownerPreview.ImportID}},
		{"commit_import_expenses", map[string]any{"carId": owner.CarID, "importId": ownerPreview.ImportID, "idempotencyKey": "steal"}},
		{"rollback_import", map[string]any{"carId": owner.CarID, "importId": ownerPreview.ImportID, "idempotencyKey": "steal"}},
	} {
		importCall(t, editorSession, call.name, call.args, nil, true)
	}
	var editorPreview store.MCPImportStatus
	importCall(t, editorSession, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": []map[string]any{
			{"date": "2024-05-03", "category": "wash", "amountKopecks": 300, "comment": "editor row"},
		},
	}, &editorPreview, false)
	importCall(t, ownerSession, "get_import_status", map[string]any{
		"carId": owner.CarID, "importId": editorPreview.ImportID,
	}, nil, true)
	importCall(t, editorSession, "get_import_status", map[string]any{
		"carId": owner.CarID, "importId": editorPreview.ImportID,
	}, &editorPreview, false)
	var editorCommit importActionResult
	importCall(t, editorSession, "commit_import_expenses", map[string]any{
		"carId": owner.CarID, "importId": editorPreview.ImportID, "idempotencyKey": "editor-one",
	}, &editorCommit, false)
	if editorCommit.Created != 1 || editorCommit.Rows[0].ExpenseID == nil {
		t.Fatalf("editor commit=%+v", editorCommit)
	}
	importCall(t, ownerSession, "rollback_import", map[string]any{
		"carId": owner.CarID, "importId": editorPreview.ImportID, "idempotencyKey": "owner-rollback-editor",
	}, nil, true)
	importCall(t, ownerSession, "preview_import_expenses", map[string]any{
		"carId": other.CarID, "rows": ownerRows[:1],
	}, nil, true)

	var ownerCommit importActionResult
	importCall(t, ownerSession, "commit_import_expenses", map[string]any{
		"carId": owner.CarID, "importId": ownerPreview.ImportID, "skipRows": []int{2, 5}, "idempotencyKey": "owner-one",
	}, &ownerCommit, false)
	if ownerCommit.Created != 1 || ownerCommit.Skipped != 2 || ownerCommit.Duplicate != 2 || ownerCommit.Error != 0 {
		t.Fatalf("owner commit=%+v", ownerCommit)
	}
	byRow := map[int]store.MCPImportRow{}
	for _, row := range ownerCommit.Rows {
		byRow[row.Row] = row
	}
	if byRow[1].Status != "duplicate" || byRow[2].Status != "skipped" || byRow[3].Status != "created" ||
		byRow[4].Status != "duplicate" || byRow[5].Status != "skipped" {
		t.Fatalf("owner commit rows=%+v", ownerCommit.Rows)
	}
	var otherPreview store.MCPImportStatus
	importCall(t, ownerSession, "preview_import_expenses", map[string]any{
		"carId": owner.CarID, "rows": ownerRows[:1],
	}, &otherPreview, false)
	importCall(t, ownerSession, "commit_import_expenses", map[string]any{
		"carId": owner.CarID, "importId": otherPreview.ImportID, "skipRows": []int{0}, "idempotencyKey": "bad-skip",
	}, nil, true)
	car := db.ForCar(owner)
	expenses, err := car.Expenses(ctx, "2024-05")
	if err != nil || len(expenses) != 3 {
		t.Fatalf("family expenses=%d err=%v", len(expenses), err)
	}
}
