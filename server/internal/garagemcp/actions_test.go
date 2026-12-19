package garagemcp

import (
	"encoding/json"
	"maps"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPManageMaintenanceAndIssues(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	session := newScopedTestSession(t, db, owner.UserID, store.MCPManage)
	today := domain.Today()
	due := domain.AddCalendarDays(today, 10)
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueDate, task.IntervalKm = "Масло", &due, new(int64(5000))
	task.DueOdometerKm = new(int64(10000))
	task, err := car.CreateMaintenance(ctx, task, today)
	if err != nil {
		t.Fatal(err)
	}
	issue, err := car.CreateIssue(ctx, domain.CarIssue{Title: "Замок", ReportedDate: today, Severity: domain.SeverityMedium})
	if err != nil {
		t.Fatal(err)
	}

	call := func(name string, args map[string]any, wantError bool) writeReceipt {
		t.Helper()
		out, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if out.IsError != wantError {
			t.Fatalf("%s(%v) isError=%v; response=%+v", name, args, out.IsError, out.Content)
		}
		if wantError {
			return writeReceipt{}
		}
		body, err := json.Marshal(out.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		var result writeReceipt
		var fields map[string]any
		if json.Unmarshal(body, &result) != nil || result.ID <= 0 || json.Unmarshal(body, &fields) != nil || len(fields) != 2 {
			t.Fatalf("expected only a receipt for %s, got %s", name, body)
		}
		return result
	}
	// The key is scoped by action and by car. Reusing it with different
	// parameters or against the wrong account must never make a new change.
	checkRetry := func(name string, args map[string]any, changedField string, changedValue any) int64 {
		t.Helper()
		args["carId"] = owner.CarID
		args["idempotencyKey"] = "single-retry"
		bad := maps.Clone(args)
		bad["carId"] = other.CarID
		call(name, bad, true)
		saved := call(name, args, false)
		replay := call(name, args, false)
		if !saved.Created || replay.Created || replay.ID != saved.ID {
			t.Fatalf("%s first=%+v replay=%+v", name, saved, replay)
		}
		bad = maps.Clone(args)
		bad[changedField] = changedValue
		call(name, bad, true)
		return saved.ID
	}
	postpone := map[string]any{"maintenanceItemId": task.ID, "postponeDays": 7, "postponeKm": 200}
	if id := checkRetry("postpone_maintenance", postpone, "postponeDays", 2); id != task.ID {
		t.Fatalf("rescheduled wrong item %d", id)
	}
	_, items, err := car.Maintenance(ctx, today)
	if err != nil || len(items) != 1 || *items[0].DueDate != domain.AddCalendarDays(due, 7) || *items[0].DueOdometerKm != 10200 {
		t.Fatalf("unexpected reschedule %+v, err=%v", items, err)
	}

	complete := map[string]any{"maintenanceItemId": task.ID, "doneDate": today, "odometerKm": 10222, "amountKopecks": 120001, "nextDueDate": due}
	serviceID := checkRetry("complete_maintenance", complete, "nextDueDate", today)
	repairID := checkRetry("resolve_issue", map[string]any{"issueId": issue.ID, "doneDate": today, "comment": "Починили", "amountKopecks": 220001}, "comment", "Другой ремонт")
	call("resolve_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "duplicate", "issueId": issue.ID, "doneDate": today}, true)
	// Replaying a postponement after completing the job must not move the next deadline.
	if got := call("postpone_maintenance", postpone, false); got.Created || got.ID != task.ID {
		t.Fatalf("unexpected retry after completion: %+v", got)
	}
	current, items, err := car.Maintenance(ctx, today)
	if err != nil || len(items) != 1 || *items[0].DueDate != due || *items[0].DueOdometerKm != 15222 || current.OdometerKm != 10222 {
		t.Fatalf("unexpected completed schedule %+v, car=%+v, err=%v", items, current, err)
	}
	issues, err := car.Issues(ctx, "resolved")
	if err != nil || len(issues) != 1 || issues[0].ResolvedLogID == nil || *issues[0].ResolvedLogID != repairID {
		t.Fatalf("resolved issues=%+v, err=%v", issues, err)
	}
	logs, err := car.ServiceLogs(ctx)
	if err != nil || len(logs) != 2 || logs[0].ID != repairID || logs[1].ID != serviceID {
		t.Fatalf("logs=%+v, err=%v", logs, err)
	}
	expenses, err := car.Expenses(ctx, today[:7])
	if err != nil || len(expenses) != 2 || expenses[0].Amount+expenses[1].Amount != 340002 {
		t.Fatalf("expenses=%+v, err=%v", expenses, err)
	}
	call("postpone_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "invalid", "maintenanceItemId": task.ID, "dueDate": due, "postponeDays": 1}, true)
	call("complete_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "invalid", "maintenanceItemId": task.ID, "doneDate": due}, true)
	call("complete_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "invalid", "maintenanceItemId": task.ID, "doneDate": today, "amountKopecks": 0}, true)
	if err := db.ArchiveCar(ctx, owner.UserID, owner.CarID); err != nil {
		t.Fatal(err)
	}
	postpone["carId"] = owner.CarID
	postpone["idempotencyKey"] = "archived"
	call("postpone_maintenance", postpone, true)
}
