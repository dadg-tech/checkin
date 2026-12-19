package garagemcp

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func managementCall(t *testing.T, client *mcp.ClientSession, name string, args map[string]any, wantError bool) (string, bool, string) {
	t.Helper()
	result, err := client.CallTool(t.Context(), &mcp.CallToolParams{Name: name, Arguments: args})
	if err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	text := ""
	if len(result.Content) > 0 {
		if content, ok := result.Content[0].(*mcp.TextContent); ok {
			text = content.Text
		}
	}
	if result.IsError != wantError {
		t.Fatalf("%s(%v): isError=%v response=%s", name, args, result.IsError, text)
	}
	if wantError {
		return "", false, text
	}
	body, err := json.Marshal(result.StructuredContent)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(body, &fields); err != nil {
		t.Fatalf("%s: invalid structured result %s: %v", name, body, err)
	}
	var created bool
	if err := json.Unmarshal(fields["created"], &created); err != nil {
		t.Fatalf("%s: missing created in %s", name, body)
	}
	id := strings.Trim(string(fields["id"]), `"`)
	if id == "" {
		t.Fatalf("%s: missing id in %s", name, body)
	}
	return id, created, string(body)
}

func mustNumericID(t *testing.T, id string) int64 {
	t.Helper()
	value, err := strconv.ParseInt(id, 10, 64)
	if err != nil || value <= 0 {
		t.Fatalf("expected a positive numeric id, got %q", id)
	}
	return value
}

func TestMCPManagementRecordsLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	owned := store.WithActor(ctx, owner.UserID)
	car := db.ForCar(owner)
	client := newScopedTestSession(t, db, owner.UserID, store.MCPManageRecords|store.MCPRead)
	today := domain.Today()

	tireArgs := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "tires", "season": "summer",
		"model": " Pilot ", "size": "205/55 R16", "storageLocation": "Гараж",
	}
	id, created, body := managementCall(t, client, "update_tire_set", tireArgs, false)
	if !created || id != strconv.FormatInt(int64(owner.CarID), 10) {
		t.Fatalf("update_tire_set = %s, %s, %v", id, body, created)
	}
	if id, created, _ = managementCall(t, client, "update_tire_set", tireArgs, false); created || id != strconv.FormatInt(int64(owner.CarID), 10) {
		t.Fatalf("tire replay id=%s created=%v", id, created)
	}
	changed := map[string]any{"carId": owner.CarID, "idempotencyKey": "tires", "season": "summer", "model": "Other"}
	managementCall(t, client, "update_tire_set", changed, true)
	managementCall(t, client, "update_tire_set", map[string]any{"carId": owner.CarID, "idempotencyKey": "bad-season", "season": "spring"}, true)
	tires, err := car.Tires(ctx)
	if err != nil || len(tires.Sets) != 2 || tires.Sets[0].Model != "Pilot" {
		t.Fatalf("tires = %+v, err=%v", tires, err)
	}

	reminderDate := domain.AddCalendarDays(today, 5)
	addReminder := map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder", "title": " Продлить полис ", "date": reminderDate}
	reminderID, created, _ := managementCall(t, client, "add_reminder", addReminder, false)
	reminderIDNum := mustNumericID(t, reminderID)
	if !created {
		t.Fatal("add_reminder did not create")
	}
	if again, created, _ := managementCall(t, client, "add_reminder", addReminder, false); created || again != reminderID {
		t.Fatalf("reminder replay id=%s created=%v", again, created)
	}
	managementCall(t, client, "add_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder", "title": "Другое", "date": reminderDate}, true)
	managementCall(t, client, "add_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-past", "title": "Прошлое", "date": "2000-01-01"}, true)
	managementCall(t, client, "add_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-blank", "title": " ", "date": reminderDate}, true)

	updateReminder := map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-edit", "reminderId": reminderIDNum, "title": "Проверить", "date": domain.AddCalendarDays(today, 6)}
	if id, created, _ = managementCall(t, client, "update_reminder", updateReminder, false); id != reminderID || !created {
		t.Fatalf("update_reminder id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_reminder", updateReminder, false); id != reminderID || created {
		t.Fatalf("update_reminder replay id=%s created=%v", id, created)
	}
	updateReminder["title"] = "Другое"
	managementCall(t, client, "update_reminder", updateReminder, true)
	managementCall(t, client, "update_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-edit-bad", "reminderId": reminderIDNum, "date": "2000-01-01"}, true)
	managementCall(t, client, "update_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-edit-empty", "reminderId": reminderIDNum}, true)
	removeReminder := map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-delete", "reminderId": reminderIDNum}
	if id, created, _ = managementCall(t, client, "delete_reminder", removeReminder, false); id != reminderID || !created {
		t.Fatalf("delete_reminder id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "delete_reminder", removeReminder, false); id != reminderID || created {
		t.Fatalf("delete_reminder replay id=%s created=%v", id, created)
	}
	managementCall(t, client, "delete_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "reminder-delete-again", "reminderId": reminderIDNum}, true)
	if reminders, err := car.PendingReminders(ctx, 10); err != nil || len(reminders) != 0 {
		t.Fatalf("pending reminders = %+v, err=%v", reminders, err)
	}

	due := domain.AddCalendarDays(today, 30)
	addTask := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "task", "kind": "service", "title": "Масло",
		"intervalMonths": 12, "dueDate": due, "notes": "Фильтр", "zones": []string{"engine"},
	}
	taskID, created, _ := managementCall(t, client, "add_maintenance", addTask, false)
	taskIDNum := mustNumericID(t, taskID)
	if !created {
		t.Fatal("add_maintenance did not create")
	}
	if again, created, _ := managementCall(t, client, "add_maintenance", addTask, false); created || again != taskID {
		t.Fatalf("maintenance replay id=%s created=%v", again, created)
	}
	managementCall(t, client, "add_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task", "kind": "service", "title": "Другое", "dueDate": due}, true)
	managementCall(t, client, "add_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task-invalid", "kind": "service", "title": ""}, true)
	managementCall(t, client, "add_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task-invalid-kind", "kind": "wash", "title": "Масло", "dueDate": due}, true)
	managementCall(t, client, "add_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task-invalid-interval", "kind": "service", "title": "Масло", "intervalMonths": 0}, true)
	updateTask := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "task-edit", "maintenanceItemId": taskIDNum,
		"title": "Масло и фильтр", "dueDate": domain.AddCalendarDays(today, 45), "expectedAmountKopecks": 120000,
	}
	if id, created, _ = managementCall(t, client, "update_maintenance", updateTask, false); id != taskID || !created {
		t.Fatalf("update_maintenance id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_maintenance", updateTask, false); id != taskID || created {
		t.Fatalf("update_maintenance replay id=%s created=%v", id, created)
	}
	updateTask["title"] = "Другое"
	managementCall(t, client, "update_maintenance", updateTask, true)
	managementCall(t, client, "update_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task-edit-bad", "maintenanceItemId": taskIDNum, "dueDate": "not-a-date"}, true)
	managementCall(t, client, "update_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "task-edit-empty", "maintenanceItemId": taskIDNum}, true)
	_, items, err := car.Maintenance(ctx, today)
	if err != nil || len(items) != 1 || items[0].Title != "Масло и фильтр" || items[0].DueDate == nil || *items[0].DueDate != domain.AddCalendarDays(today, 45) {
		t.Fatalf("maintenance = %+v, err=%v", items, err)
	}

	issue, err := car.CreateIssue(owned, domain.CarIssue{Title: "Стук", ReportedDate: today, Severity: domain.SeverityMedium})
	if err != nil {
		t.Fatal(err)
	}
	updateIssue := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "issue-edit", "issueId": issue.ID,
		"title": "Скрип", "description": "Спереди", "severity": "high",
	}
	if id, created, _ = managementCall(t, client, "update_issue", updateIssue, false); id != strconv.FormatInt(issue.ID, 10) || !created {
		t.Fatalf("update_issue id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_issue", updateIssue, false); id != strconv.FormatInt(issue.ID, 10) || created {
		t.Fatalf("update_issue replay id=%s created=%v", id, created)
	}
	updateIssue["severity"] = "low"
	managementCall(t, client, "update_issue", updateIssue, true)
	managementCall(t, client, "update_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "issue-bad", "issueId": issue.ID, "severity": "urgent"}, true)
	managementCall(t, client, "update_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "issue-future", "issueId": issue.ID, "reportedDate": domain.AddCalendarDays(today, 2)}, true)
	managementCall(t, client, "update_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "issue-empty", "issueId": issue.ID}, true)

	issue2, err := car.CreateIssue(owned, domain.CarIssue{Title: "Течь", ReportedDate: today, Severity: domain.SeverityLow})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.ResolveIssue(owned, issue2.ID, domain.ResolveIssueInput{WorkInput: domain.WorkInput{DoneDate: today}}, "resolve-issue", today); err != nil {
		t.Fatal(err)
	}
	reopen := map[string]any{"carId": owner.CarID, "idempotencyKey": "reopen", "issueId": issue2.ID}
	if id, created, _ = managementCall(t, client, "reopen_issue", reopen, false); id != strconv.FormatInt(issue2.ID, 10) || !created {
		t.Fatalf("reopen_issue id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "reopen_issue", reopen, false); id != strconv.FormatInt(issue2.ID, 10) || created {
		t.Fatalf("reopen_issue replay id=%s created=%v", id, created)
	}
	managementCall(t, client, "reopen_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "reopen-again", "issueId": issue2.ID}, true)
	managementCall(t, client, "reopen_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "reopen-missing", "issueId": 999999}, true)

	addPlan := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "part-plan", "zone": "brakes", "name": " Колодки ",
		"sku": " ATE-1 ", "manufacturer": "ATE", "purchaseUrl": "https://shop.example/1",
	}
	planID, created, _ := managementCall(t, client, "add_part", addPlan, false)
	if !created || len(planID) != 36 {
		t.Fatalf("add_part planning id=%q created=%v", planID, created)
	}
	if again, created, _ := managementCall(t, client, "add_part", addPlan, false); created || again != planID {
		t.Fatalf("part plan replay id=%s created=%v", again, created)
	}
	addPlan["sku"] = "ATE-2"
	managementCall(t, client, "add_part", addPlan, true)
	managementCall(t, client, "add_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-bad-zone", "zone": "other", "name": "X", "sku": "1"}, true)
	managementCall(t, client, "add_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-bad-url", "zone": "brakes", "name": "X", "sku": "1", "purchaseUrl": "http://shop.example/1"}, true)
	updatePlan := map[string]any{"carId": owner.CarID, "idempotencyKey": "part-edit", "partId": planID, "name": "Колодки передние", "side": "left"}
	if id, created, _ = managementCall(t, client, "update_part", updatePlan, false); id != planID || !created {
		t.Fatalf("update_part plan id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_part", updatePlan, false); id != planID || created {
		t.Fatalf("update_part plan replay id=%s created=%v", id, created)
	}
	updatePlan["name"] = "Другие"
	managementCall(t, client, "update_part", updatePlan, true)
	managementCall(t, client, "update_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-edit-bad", "partId": planID, "side": "middle"}, true)
	managementCall(t, client, "update_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-edit-empty", "partId": planID}, true)

	log, _, err := car.CreateServiceLog(owned, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Тормоза",
		WorkInput: domain.WorkInput{DoneDate: today, OdometerKm: new(int64(50000))},
	}, "brake-work")
	if err != nil {
		t.Fatal(err)
	}
	purchased := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "part-buy", "partId": planID,
		"serviceLogId": log.Log.ID, "amountKopecks": 12345,
	}
	if id, created, _ = managementCall(t, client, "mark_part_purchased", purchased, false); id != planID || !created {
		t.Fatalf("mark_part_purchased id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "mark_part_purchased", purchased, false); id != planID || created {
		t.Fatalf("mark_part_purchased replay id=%s created=%v", id, created)
	}
	managementCall(t, client, "mark_part_purchased", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-buy-again", "partId": planID, "serviceLogId": log.Log.ID}, true)
	managementCall(t, client, "mark_part_purchased", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-buy-bad", "partId": "not-a-uuid"}, true)
	if plan, err := car.PartsPlan(ctx); err != nil || len(plan) != 0 {
		t.Fatalf("parts plan after purchase = %+v, err=%v", plan, err)
	}
	parts, err := car.Parts(ctx)
	if err != nil || len(parts) != 1 || parts[0].ID != planID || parts[0].ServiceLogID != log.Log.ID || parts[0].Amount == nil || *parts[0].Amount != 12345 {
		t.Fatalf("installed parts = %+v, err=%v", parts, err)
	}
	addInstalled := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "part-installed", "zone": "front", "name": "Рычаг",
		"sku": "LEVER-1", "serviceLogId": log.Log.ID, "amountKopecks": 50000,
	}
	installedID, created, _ := managementCall(t, client, "add_part", addInstalled, false)
	if !created || installedID == planID {
		t.Fatalf("installed add part id=%s created=%v", installedID, created)
	}
	if again, created, _ := managementCall(t, client, "add_part", addInstalled, false); created || again != installedID {
		t.Fatalf("installed add replay id=%s created=%v", again, created)
	}
	managementCall(t, client, "update_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "part-installed-edit", "partId": installedID, "amountKopecks": 55000}, false)
	installed, err := car.Parts(ctx)
	if err != nil || len(installed) != 2 {
		t.Fatalf("installed parts after update = %+v, err=%v", installed, err)
	}

	addWarranty := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "warranty", "serviceLogId": log.Log.ID,
		"title": "Колодки", "startDate": today, "months": 12, "startKm": 50000, "distanceKm": 30000,
	}
	warrantyID, created, _ := managementCall(t, client, "add_warranty", addWarranty, false)
	if !created || len(warrantyID) != 36 {
		t.Fatalf("add_warranty id=%q created=%v", warrantyID, created)
	}
	if again, created, _ := managementCall(t, client, "add_warranty", addWarranty, false); created || again != warrantyID {
		t.Fatalf("warranty replay id=%s created=%v", again, created)
	}
	addWarranty["title"] = "Другое"
	managementCall(t, client, "add_warranty", addWarranty, true)
	managementCall(t, client, "add_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "warranty-bad", "serviceLogId": log.Log.ID, "title": "X", "startDate": today, "months": 0}, true)
	managementCall(t, client, "add_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "warranty-bad-target", "title": "X", "startDate": today, "months": 12}, true)
	updateWarranty := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "warranty-edit", "warrantyId": warrantyID,
		"serviceLogId": log.Log.ID, "title": "Новые колодки", "months": 24,
	}
	if id, created, _ = managementCall(t, client, "update_warranty", updateWarranty, false); id != warrantyID || !created {
		t.Fatalf("update_warranty id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_warranty", updateWarranty, false); id != warrantyID || created {
		t.Fatalf("update_warranty replay id=%s created=%v", id, created)
	}
	updateWarranty["title"] = "Другое"
	managementCall(t, client, "update_warranty", updateWarranty, true)
	managementCall(t, client, "update_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "warranty-edit-bad", "warrantyId": warrantyID, "months": 0}, true)
	managementCall(t, client, "update_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "warranty-edit-future", "warrantyId": warrantyID, "startDate": domain.AddCalendarDays(today, 2)}, true)
	managementCall(t, client, "update_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "warranty-edit-target", "warrantyId": warrantyID, "expenseId": 123}, true)
	warranties, err := car.Warranties(ctx, today)
	if err != nil || len(warranties) != 1 || warranties[0].Title != "Новые колодки" || warranties[0].Months != 24 {
		t.Fatalf("warranties = %+v, err=%v", warranties, err)
	}

	createInspection := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "inspection-template",
		"name": " Осмотр ", "items": []string{"Свет", "Тормоза"},
	}
	templateID, created, _ := managementCall(t, client, "create_inspection", createInspection, false)
	templateIDNum := mustNumericID(t, templateID)
	if !created {
		t.Fatal("create_inspection did not create")
	}
	if again, created, _ := managementCall(t, client, "create_inspection", createInspection, false); created || again != templateID {
		t.Fatalf("create_inspection replay id=%s created=%v", again, created)
	}
	managementCall(t, client, "create_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "inspection-bad", "name": "Осмотр", "items": []string{}}, true)
	managementCall(t, client, "create_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "inspection-dup", "name": "Осмотр", "items": []string{"Свет", "свет"}}, true)
	complete := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "inspection", "templateId": templateIDNum,
		"failedIndexes": []int{1},
	}
	inspectionID, created, _ := managementCall(t, client, "complete_inspection", complete, false)
	if !created {
		t.Fatal("complete_inspection did not create")
	}
	if again, created, _ := managementCall(t, client, "complete_inspection", complete, false); created || again != inspectionID {
		t.Fatalf("complete_inspection replay id=%s created=%v", again, created)
	}
	complete["failedIndexes"] = []int{0}
	managementCall(t, client, "complete_inspection", complete, true)
	managementCall(t, client, "complete_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "inspection-bad-index", "templateId": templateIDNum, "failedIndexes": []int{5}}, true)
	managementCall(t, client, "complete_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "inspection-missing", "templateId": 999999, "failedIndexes": []int{}}, true)
	inspections, err := car.Inspections(ctx)
	if err != nil || len(inspections) != 1 || inspections[0].Name != "Осмотр" || len(inspections[0].CreatedIssueIDs) != 1 {
		t.Fatalf("inspections = %+v, err=%v", inspections, err)
	}

	addSymptom := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "symptom", "note": " Стук на кочках ",
		"date": today, "zones": []string{"front"},
	}
	symptomID, created, _ := managementCall(t, client, "add_symptom", addSymptom, false)
	symptomIDNum := mustNumericID(t, symptomID)
	if !created {
		t.Fatal("add_symptom did not create")
	}
	if again, created, _ := managementCall(t, client, "add_symptom", addSymptom, false); created || again != symptomID {
		t.Fatalf("add_symptom replay id=%s created=%v", again, created)
	}
	managementCall(t, client, "add_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "symptom-blank", "note": " "}, true)
	managementCall(t, client, "add_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "symptom-future", "note": "Стук", "date": domain.AddCalendarDays(today, 2)}, true)
	updateSymptom := map[string]any{
		"carId": owner.CarID, "idempotencyKey": "symptom-edit", "symptomId": symptomIDNum,
		"note": "Тише", "odometerKm": 90000, "zones": []string{},
	}
	if id, created, _ = managementCall(t, client, "update_symptom", updateSymptom, false); id != symptomID || !created {
		t.Fatalf("update_symptom id=%s created=%v", id, created)
	}
	if id, created, _ = managementCall(t, client, "update_symptom", updateSymptom, false); id != symptomID || created {
		t.Fatalf("update_symptom replay id=%s created=%v", id, created)
	}
	updateSymptom["note"] = "Громче"
	managementCall(t, client, "update_symptom", updateSymptom, true)
	managementCall(t, client, "update_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "symptom-bad", "symptomId": symptomIDNum, "odometerKm": 0}, true)
	managementCall(t, client, "update_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "symptom-empty", "symptomId": symptomIDNum}, true)
	symptoms, err := car.Symptoms(ctx)
	if err != nil || len(symptoms) != 1 || symptoms[0].Note != "Тише" || symptoms[0].OdometerKm == nil || *symptoms[0].OdometerKm != 90000 {
		t.Fatalf("symptoms = %+v, err=%v", symptoms, err)
	}

	if _, _, err := car.CreateReadingWithKey(owned, 49000, "2026-01-02", "mcp-history-1"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReadingWithKey(owned, 50000, today, "mcp-history-2"); err != nil {
		t.Fatal(err)
	}
	history, err := client.CallTool(ctx, &mcp.CallToolParams{Name: "get_odometer_history", Arguments: map[string]any{"carId": owner.CarID, "from": "2026-01-01", "limit": 1}})
	if err != nil || history.IsError {
		t.Fatalf("get_odometer_history = %+v, err=%v", history, err)
	}
	historyBody, _ := json.Marshal(history.StructuredContent)
	var page struct {
		Items   []domain.Reading `json:"items"`
		HasMore bool             `json:"hasMore"`
	}
	if err := json.Unmarshal(historyBody, &page); err != nil || len(page.Items) != 1 || !page.HasMore || page.Items[0].OdometerKm != 50000 {
		t.Fatalf("odometer history = %s, err=%v", historyBody, err)
	}
	managementCall(t, client, "get_odometer_history", map[string]any{"carId": owner.CarID, "from": "2026-02-01", "to": "2026-01-01"}, true)
	managementCall(t, client, "get_odometer_history", map[string]any{"carId": owner.CarID, "limit": 0}, true)
}

func TestMCPManagementFamilyDenialAndScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, other := newTestGarage(t)
	car := db.ForCar(owner)
	invite, _, err := db.CreateFamilyInvite(ctx, owner.UserID, owner.CarID, "family:management")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(invite.WithLinks("checkin_bot").URL, "?start=fam_")
	if _, err := db.AdmitGarageMember(ctx, 102, "Editor", code); err != nil {
		t.Fatal(err)
	}
	editor := newScopedTestSession(t, db, other.UserID, store.MCPManageRecords|store.MCPRead)

	today := domain.Today()
	issue, err := car.CreateIssue(store.WithActor(ctx, owner.UserID), domain.CarIssue{Title: "Стук", ReportedDate: today, Severity: domain.SeverityMedium})
	if err != nil {
		t.Fatal(err)
	}
	calls := []struct {
		name string
		args map[string]any
	}{
		{"update_tire_set", map[string]any{"carId": owner.CarID, "idempotencyKey": "e1", "season": "summer"}},
		{"add_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "e2", "title": "X", "date": today}},
		{"update_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "e3", "reminderId": 1, "title": "X"}},
		{"delete_reminder", map[string]any{"carId": owner.CarID, "idempotencyKey": "e4", "reminderId": 1}},
		{"add_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "e5", "kind": "service", "title": "X", "dueDate": today}},
		{"update_maintenance", map[string]any{"carId": owner.CarID, "idempotencyKey": "e6", "maintenanceItemId": 1, "title": "X"}},
		{"update_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "e7", "issueId": issue.ID, "title": "X"}},
		{"reopen_issue", map[string]any{"carId": owner.CarID, "idempotencyKey": "e8", "issueId": issue.ID}},
		{"add_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "e9", "zone": "brakes", "name": "X", "sku": "1"}},
		{"update_part", map[string]any{"carId": owner.CarID, "idempotencyKey": "e10", "partId": "00000000-0000-4000-8000-000000000000", "name": "X"}},
		{"mark_part_purchased", map[string]any{"carId": owner.CarID, "idempotencyKey": "e11", "partId": "00000000-0000-4000-8000-000000000000"}},
		{"add_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "e12", "title": "X", "startDate": today, "months": 12}},
		{"update_warranty", map[string]any{"carId": owner.CarID, "idempotencyKey": "e13", "warrantyId": "00000000-0000-4000-8000-000000000000", "title": "X"}},
		{"create_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "e14", "name": "Осмотр", "items": []string{"Свет"}}},
		{"complete_inspection", map[string]any{"carId": owner.CarID, "idempotencyKey": "e15", "templateId": 1, "failedIndexes": []int{}}},
		{"add_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "e16", "note": "Стук"}},
		{"update_symptom", map[string]any{"carId": owner.CarID, "idempotencyKey": "e17", "symptomId": 1, "note": "Тише"}},
	}
	for _, call := range calls {
		_, _, text := managementCall(t, editor, call.name, call.args, true)
		if !strings.Contains(text, "owner") && !strings.Contains(text, "forbidden") && !strings.Contains(text, "владел") {
			t.Fatalf("%s denial message = %q", call.name, text)
		}
	}

	history, err := editor.CallTool(ctx, &mcp.CallToolParams{Name: "get_odometer_history", Arguments: map[string]any{"carId": owner.CarID}})
	if err != nil || history.IsError {
		t.Fatalf("family odometer history = %+v, err=%v", history, err)
	}

	manage := newScopedTestSession(t, db, owner.UserID, store.MCPManageRecords)
	tools, err := manage.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"update_tire_set", "add_reminder", "update_reminder", "delete_reminder",
		"add_maintenance", "update_maintenance", "update_issue", "reopen_issue",
		"add_part", "update_part", "mark_part_purchased", "add_warranty", "update_warranty",
		"create_inspection", "complete_inspection", "add_symptom", "update_symptom",
	}
	got := make(map[string]*mcp.Tool)
	for _, tool := range tools.Tools {
		got[tool.Name] = tool
	}
	if len(got) != len(want) {
		t.Fatalf("manage_records tools = %v, want %v", got, want)
	}
	for _, name := range want {
		tool := got[name]
		if tool == nil {
			t.Fatalf("missing tool %s", name)
		}
		if tool.Meta["securitySchemes"] == nil || tool.Annotations == nil || tool.Annotations.ReadOnlyHint || tool.Annotations.DestructiveHint == nil || !tool.Annotations.IdempotentHint {
			t.Fatalf("unexpected metadata for %s: %+v %+v", name, tool.Meta, tool.Annotations)
		}
		destructive := !strings.HasPrefix(name, "add_") && !strings.HasPrefix(name, "create_")
		if *tool.Annotations.DestructiveHint != destructive {
			t.Fatalf("%s destructive=%v, want %v", name, *tool.Annotations.DestructiveHint, destructive)
		}
	}

	read := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	readTools, err := read.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, tool := range readTools.Tools {
		if tool.Name == "get_odometer_history" {
			found = true
			if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
				t.Fatalf("odometer history annotations = %+v", tool.Annotations)
			}
		}
	}
	if !found {
		t.Fatal("get_odometer_history missing from read scope")
	}

	if _, _, err := car.MCPAddPartCandidate(store.WithActor(ctx, other.UserID), store.PartCandidateInput{
		Zone: "brakes", Name: "X", SKU: "1",
	}, "direct-part"); err == nil {
		t.Fatal("family editor wrote parts as owner")
	}
	editorScope, err := db.AuthorizeCar(ctx, other.UserID, owner.CarID, store.PermRecord)
	if err != nil {
		t.Fatal(err)
	}
	editorCar := db.ForCar(editorScope)
	ownIssue, err := editorCar.CreateIssue(store.WithActor(ctx, other.UserID), domain.CarIssue{Title: "Своя", ReportedDate: today, Severity: domain.SeverityLow})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := editorCar.MCPUpdateIssue(store.WithActor(ctx, other.UserID), ownIssue.ID, store.MCPIssuePatch{Title: new("Своя правка")}, "own-issue"); err != nil {
		t.Fatalf("editor could not edit own issue: %v", err)
	}
	ownerIssue, err := car.CreateIssue(store.WithActor(ctx, owner.UserID), domain.CarIssue{Title: "Владельца", ReportedDate: today, Severity: domain.SeverityLow})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := editorCar.MCPUpdateIssue(store.WithActor(ctx, other.UserID), ownerIssue.ID, store.MCPIssuePatch{Title: new("Чужая")}, "owner-issue"); err == nil {
		t.Fatal("family editor edited the owner's issue")
	}
}
