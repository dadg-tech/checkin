package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestMCPRecordServiceLogLifecycleAndAudit(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	actor := owner.scope
	ctx := WithActor(t.Context(), actor.UserID)
	today := "2026-12-15"
	odo := int64(80000)
	created, ok, err := owner.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Масло",
		WorkInput: domain.WorkInput{DoneDate: "2026-01-10", OdometerKm: &odo, Comment: "старый"},
	}, "service-create")
	if err != nil || !ok {
		t.Fatalf("create service log: %+v %v %v", created, ok, err)
	}
	log := created.Log
	originalCreatedAt, originalUpdatedAt := log.CreatedAt, log.UpdatedAt
	if log.CreatedBy == nil || log.CreatedBy.ID != actor.UserID {
		t.Fatalf("author = %+v", log.CreatedBy)
	}
	readings, err := owner.Readings(ctx)
	if err != nil || len(readings) != 1 || readings[0].ServiceLogID == nil || *readings[0].ServiceLogID != log.ID {
		t.Fatalf("service reading = %+v err=%v", readings, err)
	}
	readingID := readings[0].ID
	readingCreatedAt := readings[0].CreatedAt

	newTitle, newDate, newComment, newOdo := "Замена масла", "2026-01-11", "новый", int64(80500)
	id, createdFlag, err := owner.MCPUpdateServiceLog(ctx, log.ID, ServiceLogChanges{
		Title: &newTitle, DoneDate: &newDate, OdometerKm: &newOdo, Comment: &newComment,
	}, "service-update", today)
	if err != nil || !createdFlag || id != log.ID {
		t.Fatalf("update service log: %d %v %v", id, createdFlag, err)
	}
	if _, replay, err := owner.MCPUpdateServiceLog(ctx, log.ID, ServiceLogChanges{
		Title: &newTitle, DoneDate: &newDate, OdometerKm: &newOdo, Comment: &newComment,
	}, "service-update", today); err != nil || replay {
		t.Fatalf("update replay: replay=%v err=%v", replay, err)
	}
	logs, err := owner.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 || logs[0].Title != newTitle || logs[0].DoneDate != newDate ||
		logs[0].Comment != newComment || logs[0].OdometerKm == nil || *logs[0].OdometerKm != newOdo {
		t.Fatalf("updated log = %+v err=%v", logs, err)
	}
	updatedLog := logs[0]
	readings, err = owner.Readings(ctx)
	if err != nil || len(readings) != 1 || readings[0].ID != readingID || readings[0].OdometerKm != newOdo ||
		readings[0].RecordedDate != newDate || readings[0].CreatedAt != readingCreatedAt {
		t.Fatalf("updated reading = %+v err=%v", readings, err)
	}
	if car, err := owner.Car(ctx); err != nil || car.OdometerKm != newOdo {
		t.Fatalf("car odometer = %d err=%v", car.OdometerKm, err)
	}
	history, err := owner.MCPRecordHistory(ctx, RecordTypeServiceLog, log.ID)
	if err != nil || history.Deleted || len(history.Items) != 1 {
		t.Fatalf("history after update = %+v err=%v", history, err)
	}
	change := history.Items[0]
	if change.Action != "update" || change.Actor == nil || change.Actor.ID != actor.UserID || len(change.Changes) != 4 {
		t.Fatalf("update audit = %+v", change)
	}

	if _, ok, err := owner.MCPDeleteServiceLog(ctx, log.ID, "service-delete"); err != nil || !ok {
		t.Fatalf("delete service log: ok=%v err=%v", ok, err)
	}
	if logs, err := owner.ServiceLogs(ctx); err != nil || len(logs) != 0 {
		t.Fatalf("logs after delete = %+v err=%v", logs, err)
	}
	if readings, err := owner.Readings(ctx); err != nil || len(readings) != 0 {
		t.Fatalf("readings after delete = %+v err=%v", readings, err)
	}
	if car, err := owner.Car(ctx); err != nil || car.OdometerKm != 0 {
		t.Fatalf("car after delete = %+v err=%v", car, err)
	}
	history, err = owner.MCPRecordHistory(ctx, RecordTypeServiceLog, log.ID)
	if err != nil || !history.Deleted || history.DeletedAt == nil || len(history.Items) != 2 || history.Items[1].Action != "delete" {
		t.Fatalf("history after delete = %+v err=%v", history, err)
	}

	restoredID, createdFlag, err := owner.MCPRestoreRecord(ctx, RecordTypeServiceLog, log.ID, "service-restore")
	if err != nil || !createdFlag || restoredID != log.ID {
		t.Fatalf("restore service log: %d %v %v", restoredID, createdFlag, err)
	}
	if _, replay, err := owner.MCPRestoreRecord(ctx, RecordTypeServiceLog, log.ID, "service-restore"); err != nil || replay {
		t.Fatalf("restore replay: replay=%v err=%v", replay, err)
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, RecordTypeServiceLog, log.ID, "service-restore-again"); err == nil {
		t.Fatal("restored an active record")
	}
	logs, err = owner.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 {
		t.Fatalf("restored logs = %+v err=%v", logs, err)
	}
	restored := logs[0]
	if restored.ID != log.ID || restored.Title != newTitle || restored.DoneDate != newDate ||
		restored.Comment != newComment || restored.OdometerKm == nil || *restored.OdometerKm != newOdo ||
		restored.CreatedAt != originalCreatedAt || restored.UpdatedAt != updatedLog.UpdatedAt ||
		restored.CreatedBy == nil || restored.CreatedBy.ID != actor.UserID {
		t.Fatalf("restored log = %+v original created=%s updated=%s", restored, originalCreatedAt, originalUpdatedAt)
	}
	readings, err = owner.Readings(ctx)
	if err != nil || len(readings) != 1 || readings[0].ID != readingID || readings[0].OdometerKm != newOdo ||
		readings[0].ServiceLogID == nil || *readings[0].ServiceLogID != log.ID ||
		readings[0].CreatedAt != readingCreatedAt || readings[0].CreatedBy == nil || readings[0].CreatedBy.ID != actor.UserID {
		t.Fatalf("restored reading = %+v err=%v", readings, err)
	}
	if car, err := owner.Car(ctx); err != nil || car.OdometerKm != newOdo {
		t.Fatalf("car after restore = %+v err=%v", car, err)
	}
	history, err = owner.MCPRecordHistory(ctx, RecordTypeServiceLog, log.ID)
	if err != nil || history.Deleted || len(history.Items) != 3 || history.Items[2].Action != "restore" {
		t.Fatalf("history after restore = %+v err=%v", history, err)
	}
}

func TestMCPRecordServiceLogStandaloneAndFamily(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 102)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	ownerCtx := WithActor(t.Context(), owner.scope.UserID)
	editorCtx := WithActor(t.Context(), scope.ActorID)
	today := "2026-12-15"

	ownerLog, _, err := owner.CreateServiceLog(ownerCtx, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Ремонт", WorkInput: domain.WorkInput{DoneDate: "2026-01-10"},
	}, "owner-log")
	if err != nil {
		t.Fatal(err)
	}
	title := "Чужой"
	if _, _, err := editor.MCPUpdateServiceLog(editorCtx, ownerLog.Log.ID, ServiceLogChanges{Title: &title}, "edit-foreign", today); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor edit owner log: %v", err)
	}
	if _, _, err := editor.MCPDeleteServiceLog(editorCtx, ownerLog.Log.ID, "delete-foreign"); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor delete owner log: %v", err)
	}
	if _, err := editor.MCPRecordHistory(editorCtx, RecordTypeServiceLog, ownerLog.Log.ID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor history owner log: %v", err)
	}

	editorLog, _, err := editor.CreateServiceLog(editorCtx, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Моя работа", WorkInput: domain.WorkInput{DoneDate: "2026-01-12"},
	}, "editor-log")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := editor.MCPRecordHistory(editorCtx, RecordTypeServiceLog, editorLog.Log.ID); err != nil {
		t.Fatalf("editor history own log: %v", err)
	}
	if _, _, err := owner.MCPUpdateServiceLog(ownerCtx, editorLog.Log.ID, ServiceLogChanges{OdometerKm: new(int64(21000))}, "owner-mileage", today); err != nil {
		t.Fatal(err)
	}
	readings, err := owner.Readings(ownerCtx)
	if err != nil || len(readings) != 1 || readings[0].CreatedBy == nil || readings[0].CreatedBy.ID != scope.ActorID {
		t.Fatalf("derived reading did not inherit service author: %+v, %v", readings, err)
	}
	if _, _, err := editor.MCPUpdateServiceLog(editorCtx, editorLog.Log.ID, ServiceLogChanges{OdometerKm: new(int64(22000))}, "editor-mileage", today); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ownerCtx, "UPDATE odometer_readings SET created_by_user_id = ? WHERE car_id = ? AND id = ?", owner.scope.UserID, scope.CarID, readings[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := editor.MCPUpdateServiceLog(editorCtx, editorLog.Log.ID, ServiceLogChanges{OdometerKm: new(int64(23000))}, "foreign-mileage", today); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor changed a foreign reading: %v", err)
	}
	if _, err := db.DB.ExecContext(ownerCtx, "UPDATE odometer_readings SET created_by_user_id = ? WHERE car_id = ? AND id = ?", scope.ActorID, scope.CarID, readings[0].ID); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := editor.MCPDeleteServiceLog(editorCtx, editorLog.Log.ID, "editor-delete"); err != nil || !ok {
		t.Fatalf("editor delete own log: ok=%v err=%v", ok, err)
	}
	if _, _, err := editor.MCPRestoreRecord(editorCtx, RecordTypeServiceLog, editorLog.Log.ID, "editor-owner-id"); err != nil {
		t.Fatalf("editor restore own log: %v", err)
	}
	if _, ok, err := owner.MCPDeleteServiceLog(ownerCtx, ownerLog.Log.ID, "owner-delete"); err != nil || !ok {
		t.Fatalf("owner delete own log: ok=%v err=%v", ok, err)
	}
	if _, _, err := editor.MCPRestoreRecord(editorCtx, RecordTypeServiceLog, ownerLog.Log.ID, "restore-foreign"); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor restore owner log: %v", err)
	}
	if _, _, err := owner.MCPRestoreRecord(ownerCtx, RecordTypeServiceLog, ownerLog.Log.ID, "restore-owner"); err != nil {
		t.Fatalf("owner restore owner log: %v", err)
	}

	paid, _, err := owner.CreateServiceLog(ownerCtx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Платное ТО",
		WorkInput: domain.WorkInput{DoneDate: "2026-01-13", Amount: new(domain.Kopecks(50000))},
	}, "paid-log")
	if err != nil || paid.Log.ExpenseID == nil {
		t.Fatalf("paid log = %+v err=%v", paid, err)
	}
	day := "2026-01-14"
	item, err := owner.CreateMaintenance(ownerCtx, domain.MaintenanceItem{Kind: domain.MaintenanceService, Title: "Фильтр", DueDate: &day, IntervalMonths: new(int64(12))}, "2026-01-14")
	if err != nil {
		t.Fatal(err)
	}
	linked, _, err := owner.CreateServiceLog(ownerCtx, domain.CreateServiceLogInput{
		Kind: domain.LogService, Title: "Фильтр", MaintenanceItemID: &item.ID,
		WorkInput: domain.WorkInput{DoneDate: "2026-01-14"},
	}, "linked-log")
	if err != nil {
		t.Fatal(err)
	}
	for _, id := range []int64{paid.Log.ID, linked.Log.ID} {
		if _, _, err := owner.MCPUpdateServiceLog(ownerCtx, id, ServiceLogChanges{Title: &title}, "linked-update", today); err == nil {
			t.Fatalf("updated linked service log %d", id)
		}
		if _, _, err := owner.MCPDeleteServiceLog(ownerCtx, id, "linked-delete"); err == nil {
			t.Fatalf("deleted linked service log %d", id)
		}
	}
}

func TestMCPOdometerReadingCorrections(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 102)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	ownerCtx := WithActor(t.Context(), owner.scope.UserID)
	editorCtx := WithActor(t.Context(), scope.ActorID)
	today := "2026-12-15"

	reading, _, err := owner.CreateReading(ownerCtx, 50000, "2026-01-01")
	if err != nil {
		t.Fatal(err)
	}
	km, date := int64(50100), "2026-01-02"
	if _, _, err := editor.MCPUpdateOdometerReading(editorCtx, reading.ID, ReadingChanges{OdometerKm: &km}, "foreign-reading", today); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor edit owner reading: %v", err)
	}
	if _, err := editor.MCPRecordHistory(editorCtx, RecordTypeOdometerReading, reading.ID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor history owner reading: %v", err)
	}
	if _, ok, err := owner.MCPUpdateOdometerReading(ownerCtx, reading.ID, ReadingChanges{OdometerKm: &km, RecordedDate: &date}, "fix-reading", today); err != nil || !ok {
		t.Fatalf("update reading: ok=%v err=%v", ok, err)
	}
	if _, replay, err := owner.MCPUpdateOdometerReading(ownerCtx, reading.ID, ReadingChanges{OdometerKm: &km, RecordedDate: &date}, "fix-reading", today); err != nil || replay {
		t.Fatalf("update replay: replay=%v err=%v", replay, err)
	}
	rows, err := owner.Readings(ownerCtx)
	if err != nil || len(rows) != 1 || rows[0].OdometerKm != 50100 || rows[0].RecordedDate != date ||
		rows[0].CreatedBy == nil || rows[0].CreatedBy.ID != owner.scope.UserID {
		t.Fatalf("corrected reading = %+v err=%v", rows, err)
	}
	if car, err := owner.Car(ownerCtx); err != nil || car.OdometerKm != 50100 || car.OdometerUpdatedAt == nil || *car.OdometerUpdatedAt != date {
		t.Fatalf("car odometer = %+v err=%v", car, err)
	}
	history, err := owner.MCPRecordHistory(ownerCtx, RecordTypeOdometerReading, reading.ID)
	if err != nil || len(history.Items) != 1 || history.Items[0].Action != "update" || len(history.Items[0].Changes) != 2 ||
		history.Items[0].Actor == nil || history.Items[0].Actor.ID != owner.scope.UserID {
		t.Fatalf("reading history = %+v err=%v", history, err)
	}
	future, zero := "2999-01-01", int64(0)
	if _, _, err := owner.MCPUpdateOdometerReading(ownerCtx, reading.ID, ReadingChanges{RecordedDate: &future}, "bad-date", today); err == nil {
		t.Fatal("accepted future date")
	}
	if _, _, err := owner.MCPUpdateOdometerReading(ownerCtx, reading.ID, ReadingChanges{OdometerKm: &zero}, "bad-km", today); err == nil {
		t.Fatal("accepted zero odometer")
	}
	if _, _, err := owner.MCPUpdateOdometerReading(ownerCtx, reading.ID, ReadingChanges{}, "empty", today); err == nil {
		t.Fatal("accepted empty patch")
	}

	own, _, err := editor.CreateReading(editorCtx, 60000, "2026-01-03")
	if err != nil {
		t.Fatal(err)
	}
	ownKm := int64(60010)
	if _, ok, err := editor.MCPUpdateOdometerReading(editorCtx, own.ID, ReadingChanges{OdometerKm: &ownKm}, "editor-fix", today); err != nil || !ok {
		t.Fatalf("editor update own reading: ok=%v err=%v", ok, err)
	}
	if _, err := editor.MCPRecordHistory(editorCtx, RecordTypeOdometerReading, own.ID); err != nil {
		t.Fatalf("editor history own reading: %v", err)
	}

	expenseKm := int64(70000)
	created, _, err := owner.CreateExpenseWithTemplate(ownerCtx, domain.Expense{
		Date: "2026-01-04", Category: domain.Other, Amount: 10000, OdometerKm: &expenseKm, Source: domain.Manual,
	}, "expense-with-km", nil)
	if err != nil {
		t.Fatal(err)
	}
	readingID := migrationValue[int64](t, db,
		"SELECT id FROM odometer_readings WHERE car_id = ? AND expense_id = ?", owner.scope.CarID, created.ID)
	if _, _, err := owner.MCPUpdateOdometerReading(ownerCtx, readingID, ReadingChanges{OdometerKm: &km}, "expense-reading", today); err == nil {
		t.Fatal("edited expense-derived reading")
	}
	if _, _, err := owner.MCPDeleteServiceLog(ownerCtx, 99999, "missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing service log: %v", err)
	}
}

func TestMCPExpenseArchiveRestoreAndUpdateAudit(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	actor := owner.scope
	ctx := WithActor(t.Context(), actor.UserID)
	date, category := "2026-02-01", domain.Fuel
	amount, liters, km := domain.Kopecks(500000), int64(30000), int64(50000)
	full, comment := true, "старый"
	createdID, created, err := owner.MCPAddExpense(ctx, ExpenseChanges{
		Date: &date, Category: &category, Amount: &amount, LitersML: &liters,
		OdometerKm: &km, IsFullTank: &full, Comment: &comment,
	}, "add-key")
	if err != nil || !created {
		t.Fatalf("add expense: id=%d created=%v err=%v", createdID, created, err)
	}
	expense, err := owner.ExpenseByKey(ctx, "add-key")
	if err != nil || expense.ID != createdID || expense.CreatedBy == nil || expense.CreatedBy.ID != actor.UserID {
		t.Fatalf("added expense = %+v err=%v", expense, err)
	}
	originalCreatedAt := expense.CreatedAt
	rows, err := owner.Readings(ctx)
	if err != nil || len(rows) != 1 || rows[0].ExpenseID == nil || *rows[0].ExpenseID != expense.ID ||
		rows[0].CreatedBy == nil || rows[0].CreatedBy.ID != actor.UserID {
		t.Fatalf("expense reading = %+v err=%v", rows, err)
	}
	readingID, readingCreatedAt := rows[0].ID, rows[0].CreatedAt

	newAmount, newComment, notFull := domain.Kopecks(600000), "исправлено", false
	if _, ok, err := owner.MCPUpdateExpense(ctx, expense.ID, ExpenseChanges{
		Amount: &newAmount, Comment: &newComment, IsFullTank: &notFull,
	}, "update-expense"); err != nil || !ok {
		t.Fatalf("update expense: ok=%v err=%v", ok, err)
	}
	history, err := owner.MCPRecordHistory(ctx, RecordTypeExpense, expense.ID)
	if err != nil || len(history.Items) != 1 {
		t.Fatalf("expense history after update = %+v err=%v", history, err)
	}
	update := history.Items[0]
	if update.Action != "update" || update.Actor == nil || update.Actor.ID != actor.UserID {
		t.Fatalf("expense update audit = %+v", update)
	}
	foundAmount, foundFull, foundTank := false, false, false
	for _, change := range update.Changes {
		if change.Field == "amountKopecks" && change.Old == float64(500000) && change.New == float64(600000) {
			foundAmount = true
		}
		if change.Field == "isFullTank" {
			if change.Old != true || change.New != false {
				t.Fatalf("bool audit = %+v", change)
			}
			foundFull = true
		}
		if change.Field == "tankStatus" && change.Old == "full" && change.New == "partial" {
			foundTank = true
		}
	}
	if !foundAmount || !foundFull || !foundTank {
		t.Fatalf("expense update changes = %+v", update.Changes)
	}
	updated, err := owner.ExpenseByKey(ctx, "add-key")
	if err != nil || updated.Amount != newAmount || updated.IsFullTank {
		t.Fatalf("updated expense = %+v err=%v", updated, err)
	}
	updatedAt := updated.UpdatedAt

	if _, ok, err := owner.MCPDeleteExpense(ctx, expense.ID, "delete-expense"); err != nil || !ok {
		t.Fatalf("delete expense: ok=%v err=%v", ok, err)
	}
	if items, err := owner.Expenses(ctx, "2026-02"); err != nil || len(items) != 0 {
		t.Fatalf("expenses after delete = %+v err=%v", items, err)
	}
	if rows, err := owner.Readings(ctx); err != nil || len(rows) != 0 {
		t.Fatalf("readings after delete = %+v err=%v", rows, err)
	}
	if car, err := owner.Car(ctx); err != nil || car.OdometerKm != 0 {
		t.Fatalf("car after delete = %+v err=%v", car, err)
	}
	history, err = owner.MCPRecordHistory(ctx, RecordTypeExpense, expense.ID)
	if err != nil || !history.Deleted || len(history.Items) != 2 || history.Items[1].Action != "delete" {
		t.Fatalf("history after delete = %+v err=%v", history, err)
	}

	restoredID, created, err := owner.MCPRestoreRecord(ctx, RecordTypeExpense, expense.ID, "restore-expense")
	if err != nil || !created || restoredID != expense.ID {
		t.Fatalf("restore expense: id=%d created=%v err=%v", restoredID, created, err)
	}
	restored, err := owner.ExpenseByKey(ctx, "add-key")
	if err != nil || restored.ID != expense.ID || restored.Amount != newAmount || restored.Comment != newComment ||
		restored.Category != domain.Fuel || restored.Date != date || restored.LitersML == nil || *restored.LitersML != liters ||
		restored.OdometerKm == nil || *restored.OdometerKm != km || restored.IsFullTank ||
		restored.CreatedAt != originalCreatedAt || restored.UpdatedAt != updatedAt ||
		restored.CreatedBy == nil || restored.CreatedBy.ID != actor.UserID {
		t.Fatalf("restored expense = %+v created=%s updated=%s", restored, originalCreatedAt, updatedAt)
	}
	rows, err = owner.Readings(ctx)
	if err != nil || len(rows) != 1 || rows[0].ID != readingID || rows[0].OdometerKm != km ||
		rows[0].ExpenseID == nil || *rows[0].ExpenseID != expense.ID || rows[0].CreatedAt != readingCreatedAt ||
		rows[0].CreatedBy == nil || rows[0].CreatedBy.ID != actor.UserID {
		t.Fatalf("restored reading = %+v err=%v", rows, err)
	}
	if car, err := owner.Car(ctx); err != nil || car.OdometerKm != km {
		t.Fatalf("car after restore = %+v err=%v", car, err)
	}
	history, err = owner.MCPRecordHistory(ctx, RecordTypeExpense, expense.ID)
	if err != nil || history.Deleted || len(history.Items) != 3 || history.Items[2].Action != "restore" {
		t.Fatalf("history after restore = %+v err=%v", history, err)
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, RecordTypeExpense, expense.ID, "restore-again"); err == nil {
		t.Fatal("restored active expense twice")
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, RecordTypeExpense, 99999, "restore-missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing restore: %v", err)
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, "unknown", 1, "restore-bad"); err == nil {
		t.Fatal("accepted invalid record type")
	}
}

func TestMCPRecordHistoryExpenseFamilyVisibility(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 102)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), other.scope.UserID
	editor := grantTestEditor(t, db, scope)
	ownerCtx := WithActor(t.Context(), owner.scope.UserID)
	editorCtx := WithActor(t.Context(), scope.ActorID)
	amount := domain.Kopecks(1000)
	id, _, err := owner.MCPAddExpense(ownerCtx, ExpenseChanges{
		Date: new("2026-03-01"), Category: new(domain.Wash), Amount: &amount,
	}, "owner-expense")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := editor.MCPRecordHistory(editorCtx, RecordTypeExpense, id); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("editor read owner history: %v", err)
	}
	if _, err := owner.MCPRecordHistory(ownerCtx, RecordTypeExpense, id); err != nil {
		t.Fatalf("owner read own history: %v", err)
	}
	editorAmount := domain.Kopecks(2000)
	editorID, _, err := editor.MCPAddExpense(editorCtx, ExpenseChanges{
		Date: new("2026-03-02"), Category: new(domain.Wash), Amount: &editorAmount,
	}, "editor-expense")
	if err != nil {
		t.Fatal(err)
	}
	comment := "правка владельца"
	if _, ok, err := owner.MCPUpdateExpense(ownerCtx, editorID, ExpenseChanges{Comment: &comment}, "owner-edit-editor"); err != nil || !ok {
		t.Fatalf("owner edit editor expense: ok=%v err=%v", ok, err)
	}
	history, err := editor.MCPRecordHistory(editorCtx, RecordTypeExpense, editorID)
	if err != nil || len(history.Items) != 1 || history.Items[0].Actor == nil || history.Items[0].Actor.ID != owner.scope.UserID {
		t.Fatalf("owner edit of editor expense: %+v, %v", history, err)
	}
}

func TestMCPRecordArchiveConflictAndReplay(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 101)
	ctx := WithActor(t.Context(), owner.scope.UserID)
	today := "2026-12-15"
	created, _, err := owner.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "Документ", WorkInput: domain.WorkInput{DoneDate: "2026-01-01"},
	}, "doc-log")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := owner.MCPDeleteServiceLog(ctx, created.Log.ID, "doc-delete"); err != nil || !ok {
		t.Fatalf("delete doc: ok=%v err=%v", ok, err)
	}
	title := "Документ 2"
	if _, _, err := owner.MCPUpdateServiceLog(ctx, created.Log.ID, ServiceLogChanges{Title: &title}, "update-deleted", today); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update deleted log: %v", err)
	}
	if _, createdFlag, err := owner.MCPDeleteServiceLog(ctx, created.Log.ID, "doc-delete"); err != nil || createdFlag {
		t.Fatalf("delete replay: created=%v err=%v", createdFlag, err)
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, RecordTypeServiceLog, created.Log.ID, "doc-restore"); err != nil {
		t.Fatal(err)
	}
	if _, createdFlag, err := owner.MCPDeleteServiceLog(ctx, created.Log.ID, "doc-delete"); err != nil || createdFlag {
		t.Fatalf("delete replay after restore: created=%v err=%v", createdFlag, err)
	}
	logs, err := owner.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 || logs[0].ID != created.Log.ID {
		t.Fatalf("replayed delete changed logs = %+v err=%v", logs, err)
	}

	if _, ok, err := owner.MCPDeleteServiceLog(ctx, created.Log.ID, "doc-delete-2"); err != nil || !ok {
		t.Fatalf("second delete doc: ok=%v err=%v", ok, err)
	}
	replacement, _, err := owner.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "Новый документ", WorkInput: domain.WorkInput{DoneDate: "2026-01-02"},
	}, "doc-log")
	if err != nil || replacement.Log.ID == created.Log.ID {
		t.Fatalf("replacement log = %+v err=%v", replacement, err)
	}
	if _, _, err := owner.MCPRestoreRecord(ctx, RecordTypeServiceLog, created.Log.ID, "doc-restore-conflict"); err == nil {
		t.Fatal("restored conflicting idempotency key")
	}
	logs, err = owner.ServiceLogs(ctx)
	if err != nil || len(logs) != 1 || logs[0].ID != replacement.Log.ID {
		t.Fatalf("failed restore changed logs = %+v err=%v", logs, err)
	}
}

func TestRecordArchiveMigrationRoundTrip(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 81)
	car := migrationCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	migrationExec(t, db, `INSERT INTO expenses(id, car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (1, ?, '2026-01-01', 'wash', 1000, 'old', '2026-01-01', '2026-01-01')`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 82); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	// Run contemporary ledger queries against the historical schema under test.
	if _, err := provider.ApplyVersion(ctx, 110, true); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UpdateExpense(ctx, 1, func(e *domain.Expense) error {
		e.Comment = "edited"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM record_audit WHERE car_id = ? AND record_type = 'expense' AND record_id = 1 AND action = 'update'`, car.scope.CarID); count != 1 {
		t.Fatalf("audit rows = %d", count)
	}
	if _, err := provider.ApplyVersion(ctx, 110, false); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 81); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM sqlite_master WHERE name IN ('record_archives', 'record_audit')`); count != 0 {
		t.Fatalf("archive objects survived downgrade: %d", count)
	}
	if _, err := provider.UpTo(ctx, 82); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if comment := migrationValue[string](t, db, "SELECT comment FROM expenses WHERE car_id = ? AND id = 1", car.scope.CarID); comment != "edited" {
		t.Fatalf("expense after round trip = %q", comment)
	}
}
