package store

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"testing"

	"checkin/server/internal/domain"
)

func setupIntakeTest(t *testing.T) (*Store, *CarStore, context.Context) {
	t.Helper()
	db := openStoreForCarTest(t)
	return db, provisionTestCar(t, db, 777), t.Context()
}

func secondIntakeCar(t *testing.T, db *Store, first *CarStore) *CarStore {
	t.Helper()
	ctx := t.Context()
	if err := db.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	created, err := db.CreateCar(ctx, first.scope.UserID, "Вторая машина")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.CarScope(ctx, first.scope.UserID, created.ID)
	if err != nil {
		t.Fatal(err)
	}
	return db.ForCar(scope)
}

func TestTelegramIntakeCommitAndUndo(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	if _, _, err := car.CreateReading(ctx, 90000, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	months, intervalKm := int64(12), int64(10000)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе",
		IntervalMonths: &months, IntervalKm: &intervalKm,
		RemindDaysBefore: 14, RemindKmBefore: 1000,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	km, workAmount := int64(91200), domain.Kopecks(300000)
	telegramCtx := WithAnalyticsSource(WithActor(ctx, car.scope.UserID), "telegram")
	committed, err := car.SaveTelegramIntake(telegramCtx, 777, 51, domain.IntakeData{
		Source: domain.Voice, Date: "2026-12-11", Category: domain.Service,
		Amount: 850000, OdometerKm: &km,
		Works: []domain.IntakeWorkItem{{Title: "Замена моторного масла", Amount: &workAmount}},
		Parts: []domain.IntakePartItem{{Name: "Масляный фильтр"}},
	}, &domain.Attachment{
		FilePath: "attachments/intake.jpg", OriginalName: "order.jpg", ContentType: "image/jpeg", SizeBytes: 123,
	})
	if err != nil {
		t.Fatal(err)
	}
	if committed.BatchID == 0 || committed.Expense == nil || committed.Expense.AttachmentCount != 1 ||
		len(committed.ServiceLogs) != 1 || len(committed.UpdatedMaintenance) != 1 || committed.Car.OdometerKm != km {
		t.Fatalf("unexpected commit result: %+v", committed)
	}
	updated, err := car.maintenanceForTest(ctx, item.ID)
	if err != nil {
		t.Fatal(err)
	}
	if updated.LastDoneDate == nil || *updated.LastDoneDate != "2026-12-11" ||
		updated.LastDoneOdometerKm == nil || *updated.LastDoneOdometerKm != km ||
		updated.DueOdometerKm == nil || *updated.DueOdometerKm != 101200 {
		t.Fatalf("maintenance was not rescheduled: %+v", updated)
	}
	state, err := db.TelegramState(ctx, 777)
	if err != nil || state.LastIntakeBatchID == nil || *state.LastIntakeBatchID != committed.BatchID {
		t.Fatalf("chat state = %+v, err = %v", state, err)
	}
	if _, err := car.SaveTelegramIntake(telegramCtx, 777, 51, domain.IntakeData{Date: "2026-12-11", Amount: 100}, nil); !errors.Is(err, ErrTelegramMessageProcessed) {
		t.Fatalf("duplicate message error = %v", err)
	}
	logID := committed.ServiceLogs[0].ID
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM retention_events
		WHERE user_id = ? AND car_id = ? AND event = 'service_saved' AND surface = 'telegram' AND target = ?`,
		car.scope.UserID, car.scope.CarID, retentionRecordTarget(logID)).Scan(&count); err != nil || count != 1 {
		t.Fatalf("paid Telegram service retention count = %d, err = %v", count, err)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM product_analytics_events
		WHERE event_key = 'service:' || CAST(CAST(? AS BIGINT) AS TEXT) || ':' || CAST(CAST(? AS BIGINT) AS TEXT)`, car.scope.CarID, logID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("paid service added a legacy useful action: count = %d, err = %v", count, err)
	}

	if _, err := car.CreateAttachment(ctx, domain.Attachment{
		ServiceLogID: &committed.ServiceLogs[0].ID, FilePath: "attachments/work.pdf",
		OriginalName: "work.pdf", ContentType: "application/pdf", SizeBytes: 123,
	}); err != nil {
		t.Fatal(err)
	}
	undone, err := car.UndoTelegramIntake(ctx, 777, committed.BatchID)
	if err != nil {
		t.Fatal(err)
	}
	slices.Sort(undone.DeletedFiles)
	if !undone.ExpenseDeleted || undone.ServiceLogsDeleted != 1 || len(undone.RestoredMaintenance) != 1 ||
		!slices.Equal(undone.DeletedFiles, []string{"attachments/intake.jpg", "attachments/work.pdf"}) {
		t.Fatalf("unexpected undo result: %+v", undone)
	}
	expenses, _ := car.Expenses(ctx, "2026-12")
	logs, _ := car.ServiceLogs(ctx)
	if len(expenses) != 0 || len(logs) != 0 {
		t.Fatalf("records left after undo: expenses=%+v logs=%+v", expenses, logs)
	}
	restored, err := car.maintenanceForTest(ctx, item.ID)
	if err != nil || restored.LastDoneDate != nil || restored.LastDoneOdometerKm != nil ||
		restored.DueOdometerKm == nil || *restored.DueOdometerKm != 100000 {
		t.Fatalf("maintenance was not restored: %+v, err = %v", restored, err)
	}
	got, err := car.Car(ctx)
	if err != nil || got.OdometerKm != 90000 {
		t.Fatalf("odometer was not restored: %+v, err = %v", got, err)
	}
	cleared, err := db.TelegramState(ctx, 777)
	if err != nil || cleared.LastIntakeBatchID != nil || cleared.UserID != car.scope.UserID || cleared.ActiveCarID != car.scope.CarID {
		t.Fatalf("chat state after undo = %+v, err = %v", cleared, err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, committed.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second undo error = %v", err)
	}
}

func TestUndoOlderIntakeKeepsLaterMaintenance(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	if _, _, err := car.CreateReading(ctx, 89000, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	months, intervalKm := int64(12), int64(10000)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе",
		IntervalMonths: &months, IntervalKm: &intervalKm,
		RemindDaysBefore: 14, RemindKmBefore: 1000,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	firstKm, secondKm := int64(90000), int64(91200)
	first, err := car.SaveTelegramIntake(ctx, 777, 61, domain.IntakeData{
		Source: domain.Manual, Date: "2026-12-01", Category: domain.Service, Amount: 300000, OdometerKm: &firstKm,
		Works: []domain.IntakeWorkItem{{Title: "Замена масла в двигателе"}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = car.SaveTelegramIntake(ctx, 777, 62, domain.IntakeData{
		Source: domain.Manual, Date: "2026-12-11", Category: domain.Service, Amount: 320000, OdometerKm: &secondKm,
		Works: []domain.IntakeWorkItem{{Title: "Замена масла в двигателе"}},
	}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = car.UndoTelegramIntake(ctx, 777, first.BatchID); err != nil {
		t.Fatal(err)
	}
	updated, err := car.maintenanceForTest(ctx, item.ID)
	if err != nil || updated.LastDoneDate == nil || *updated.LastDoneDate != "2026-12-11" ||
		updated.LastDoneOdometerKm == nil || *updated.LastDoneOdometerKm != secondKm {
		t.Fatalf("later maintenance was overwritten: %+v, err = %v", updated, err)
	}
}

func TestTelegramIntakeFuelDoesNotCompleteMaintenance(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	km := int64(91200)
	liters := int64(45000)
	committed, err := car.SaveTelegramIntake(ctx, 777, 52, domain.IntakeData{
		Source: domain.Voice, Date: "2026-12-11", Category: domain.Fuel,
		Amount: 280000, LitersML: &liters, OdometerKm: &km,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if committed.Expense == nil || committed.Expense.Category != domain.Fuel || committed.Reading == nil ||
		len(committed.ServiceLogs) != 0 || len(committed.UpdatedMaintenance) != 0 {
		t.Fatalf("unexpected fuel intake: %+v", committed)
	}
}

func TestUndoIntakeStaysInsideTheCar(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	other := secondIntakeCar(t, db, car)
	km := int64(91200)
	committed, err := car.SaveTelegramIntake(ctx, 777, 71, domain.IntakeData{
		Source: domain.Manual, Date: "2026-12-11", Category: domain.Service, Amount: 150000, OdometerKm: &km,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := other.UndoTelegramIntake(ctx, 777, committed.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car undo error = %v", err)
	}
	expenses, err := car.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 {
		t.Fatalf("owner expenses after foreign undo = %+v, err = %v", expenses, err)
	}

	var foreignID int64
	now := domain.Timestamp()
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO service_logs (car_id, kind, title, done_date, comment, created_at, updated_at)
		VALUES (?, 'service', 'Чужая работа', '2026-12-11', '', ?, ?) RETURNING id`,
		other.scope.CarID, now, now).Scan(&foreignID); err != nil {
		t.Fatal(err)
	}
	raw, err := json.Marshal([]int64{foreignID})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		UPDATE telegram_intake_batches SET service_log_ids = ?
		WHERE car_id = ? AND id = ?`, raw, car.scope.CarID, committed.BatchID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UndoTelegramIntake(ctx, 777, committed.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("poisoned undo error = %v", err)
	}
	if left, err := car.Expenses(ctx, "2026-12"); err != nil || len(left) != 1 {
		t.Fatalf("poisoned undo changed owner expenses: %+v, err = %v", left, err)
	}
	var kept int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM service_logs WHERE car_id = ? AND id = ?", other.scope.CarID, foreignID).Scan(&kept); err != nil || kept != 1 {
		t.Fatalf("foreign service log count = %d, err = %v", kept, err)
	}
}

func TestIntakePointerSurvivesDraftAndClearsOnSwitch(t *testing.T) {
	t.Parallel()
	db, car, ctx := setupIntakeTest(t)
	other := secondIntakeCar(t, db, car)
	committed, err := car.SaveTelegramIntake(ctx, 777, 81, domain.IntakeData{
		Source: domain.Manual, Date: "2026-12-11", Category: domain.Wash, Amount: 90000,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	state, err := db.TelegramState(ctx, 777)
	if err != nil {
		t.Fatal(err)
	}
	state.Mode = domain.ChatModeClarifyExpense
	state.DraftJSON = `{"comment":"черновик"}`
	if err := car.SaveTelegramDraft(ctx, state, 0); err != nil {
		t.Fatal(err)
	}
	draft, err := db.TelegramState(ctx, 777)
	if err != nil || draft.Mode != domain.ChatModeClarifyExpense || draft.LastIntakeBatchID == nil ||
		*draft.LastIntakeBatchID != committed.BatchID {
		t.Fatalf("draft dropped the intake pointer: %+v, err = %v", draft, err)
	}
	idle := draft.WithoutDraft()
	if err := car.SaveTelegramDraft(ctx, idle, 0); err != nil {
		t.Fatal(err)
	}
	cancelled, err := db.TelegramState(ctx, 777)
	if err != nil || cancelled.Mode != domain.ChatModeIdle || cancelled.LastIntakeBatchID == nil ||
		*cancelled.LastIntakeBatchID != committed.BatchID {
		t.Fatalf("closing a draft dropped the intake pointer: %+v, err = %v", cancelled, err)
	}

	switched := cancelled.WithoutDraft()
	switched.ActiveCarID = other.scope.CarID
	switched.LastExpenseID = nil
	switched.LastAttachmentID = nil
	if err := db.SaveTelegramState(ctx, switched); err != nil {
		t.Fatal(err)
	}
	after, err := db.TelegramState(ctx, 777)
	if err != nil || after.ActiveCarID != other.scope.CarID || after.LastIntakeBatchID != nil {
		t.Fatalf("switch kept the previous car's intake pointer: %+v, err = %v", after, err)
	}
	if _, err := other.UndoTelegramIntake(ctx, 777, committed.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("undo after switch error = %v", err)
	}
	if left, err := car.Expenses(ctx, "2026-12"); err != nil || len(left) != 1 {
		t.Fatalf("switch undo changed the original car: %+v, err = %v", left, err)
	}
}

func (s *CarStore) maintenanceForTest(ctx context.Context, id int64) (domain.MaintenanceItem, error) {
	return maintenanceByID(ctx, s.DB, s.scope.CarID, id)
}

func TestFamilyIntakeUndoProtectsOwnerAttachments(t *testing.T) {
	t.Parallel()
	for _, target := range []string{"expense", "service_log"} {
		t.Run(target, func(t *testing.T) {
			t.Parallel()
			db, owner, ctx := setupIntakeTest(t)
			scope := owner.scope
			scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 778).scope.UserID
			editor := grantTestEditor(t, db, scope)
			own, actor := WithActor(ctx, scope.UserID), WithActor(ctx, scope.ActorID)
			data := domain.IntakeData{Source: domain.Manual, Date: "2026-12-11", Category: domain.Service, Amount: 150000, OdometerKm: new(int64(91200)),
				Works: []domain.IntakeWorkItem{{Title: "Замена масла"}}}
			saved, err := editor.SaveTelegramIntake(actor, 778, 71, data, nil)
			if err != nil {
				t.Fatal(err)
			}
			file := domain.Attachment{FilePath: "owner.jpg", ContentType: "image/jpeg", SizeBytes: 30}
			if target == "expense" {
				file.ExpenseID = &saved.Expense.ID
			} else {
				file.ServiceLogID = &saved.ServiceLogs[0].ID
			}
			a, err := owner.CreateAttachment(own, file)
			if err != nil {
				t.Fatal(err)
			}
			if _, err := editor.UndoTelegramIntake(actor, 778, saved.BatchID); !errors.Is(err, ErrRecordForbidden) {
				t.Fatalf("protected undo: %v", err)
			}
			if _, err := owner.Attachment(own, a.ID); err != nil {
				t.Fatal(err)
			}
			if _, err := owner.ExpenseByID(own, saved.Expense.ID); err != nil {
				t.Fatal(err)
			}
			if n := migrationValue[int](t, db, "SELECT count(*) FROM service_logs WHERE car_id=? AND id=?", scope.CarID, saved.ServiceLogs[0].ID); n != 1 {
				t.Fatal("lost service log")
			}
			if _, err := owner.DeleteAttachment(own, a.ID); err != nil {
				t.Fatal(err)
			}
			undone, err := editor.UndoTelegramIntake(actor, 778, saved.BatchID)
			if err != nil || !undone.ExpenseDeleted || undone.ServiceLogsDeleted != 1 {
				t.Fatalf("retry: %+v %v", undone, err)
			}
		})
	}
}

func TestFamilyIntakeUndoChecksSenderAndRemainingRows(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 778).scope.UserID
	editor := grantTestEditor(t, db, scope)
	actor := WithActor(ctx, scope.ActorID)
	data := domain.IntakeData{Source: domain.Manual, Date: "2026-12-11", Category: domain.Service, Amount: 150000,
		Works: []domain.IntakeWorkItem{{Title: "Замена масла"}}}
	saved, err := editor.SaveTelegramIntake(actor, 778, 71, data, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := owner.UndoTelegramIntake(WithActor(ctx, scope.UserID), 778, saved.BatchID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong sender: %v", err)
	}
	if _, err := editor.DeleteServiceLogWithAttachments(actor, saved.ServiceLogs[0].ID); err != nil {
		t.Fatal(err)
	}
	undone, err := editor.UndoTelegramIntake(actor, 778, saved.BatchID)
	if err != nil || !undone.ExpenseDeleted || undone.ServiceLogsDeleted != 0 {
		t.Fatalf("partial undo: %+v %v", undone, err)
	}
}

func TestFamilyIntakeUndoPreservesOwnerSnooze(t *testing.T) {
	t.Parallel()
	db, owner, ctx := setupIntakeTest(t)
	scope := owner.scope
	scope.Role, scope.ActorID = string(domain.RoleEditor), provisionTestCar(t, db, 778).scope.UserID
	editor := grantTestEditor(t, db, scope)
	own, actor := WithActor(ctx, scope.UserID), WithActor(ctx, scope.ActorID)
	const day = "2026-12-11"
	item, err := editor.CreateMaintenance(actor, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе", IntervalMonths: new(int64(12)),
	}, day)
	if err != nil {
		t.Fatal(err)
	}
	saved, err := editor.SaveTelegramIntake(actor, 778, 71, domain.IntakeData{
		Source: domain.Manual, Date: day, Category: domain.Service, Amount: 150000,
		Works: []domain.IntakeWorkItem{{Title: "Замена моторного масла"}},
	}, nil)
	if err != nil || len(saved.UpdatedMaintenance) != 1 {
		t.Fatalf("maintenance update: %+v %v", saved, err)
	}
	version := domain.MaintenanceVersion(saved.UpdatedMaintenance[0].Item)
	if err := owner.SnoozeReminder(own, item.ID, version, "2027-12-15"); err != nil {
		t.Fatal(err)
	}
	if _, err := editor.UndoTelegramIntake(actor, 778, saved.BatchID); !errors.Is(err, ErrRecordForbidden) {
		t.Fatalf("undo: %v", err)
	}
	current, err := owner.maintenanceForTest(own, item.ID)
	if err != nil || domain.MaintenanceVersion(current) != version {
		t.Fatalf("schedule changed: %+v %v", current, err)
	}
	if _, err := owner.ExpenseByID(own, saved.Expense.ID); err != nil {
		t.Fatal(err)
	}
}
