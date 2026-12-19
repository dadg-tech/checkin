package store

import (
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func importExpense(date, category string, amount domain.Kopecks, comment string) domain.Expense {
	return domain.Expense{Date: date, Category: domain.Category(category), Amount: amount, IsFullTank: true, Comment: comment, Source: domain.Manual}
}

func importRowsExpenses(expenses ...domain.Expense) []MCPImportInputRow {
	rows := make([]MCPImportInputRow, len(expenses))
	for i, e := range expenses {
		rows[i] = MCPImportInputRow{Expense: e}
	}
	return rows
}

func TestMCPImportFortyRowsCommitAndReplay(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	ctx := WithActor(t.Context(), car.scope.UserID)
	var rows []MCPImportInputRow
	for i := range 40 {
		e := importExpense("2024-01-15", "wash", domain.Kopecks(1000+i), fmt.Sprintf("row %d", i+1))
		rows = append(rows, MCPImportInputRow{Expense: e})
	}
	preview, err := car.MCPPreviewImport(ctx, rows)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Total != 40 || preview.Ready != 40 || preview.TotalKopecks != 40*1000+39*40/2 || len(preview.Rows) != 40 || preview.Status != "preview" {
		t.Fatalf("unexpected preview: %+v", preview)
	}
	if preview.Rows[0].Row != 1 || preview.Rows[39].Row != 40 || preview.Rows[0].Status != "ready" {
		t.Fatalf("unexpected preview rows: %+v / %+v", preview.Rows[0], preview.Rows[39])
	}

	status, created, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "commit-40")
	if err != nil || !created {
		t.Fatalf("commit created=%v err=%v", created, err)
	}
	if status.Status != "committed" || status.Created != 40 || status.Skipped != 0 || status.Duplicate != 0 || status.Error != 0 || status.CreatedKopecks != preview.TotalKopecks {
		t.Fatalf("unexpected commit status: %+v", status)
	}
	for _, row := range status.Rows {
		if row.Status != "created" || row.ExpenseID == nil || *row.ExpenseID <= 0 {
			t.Fatalf("row report: %+v", row)
		}
	}
	expenses, err := car.Expenses(ctx, "2024-01")
	if err != nil || len(expenses) != 40 {
		t.Fatalf("expenses=%d err=%v", len(expenses), err)
	}
	replay, replayedCreated, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "commit-40")
	if err != nil || replayedCreated || replay.Created != 40 || replay.ImportID != preview.ImportID {
		t.Fatalf("replay created=%v status=%+v err=%v", replayedCreated, replay, err)
	}
	expenses, err = car.Expenses(ctx, "2024-01")
	if err != nil || len(expenses) != 40 {
		t.Fatalf("replay duplicated expenses=%d err=%v", len(expenses), err)
	}
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{1}, "different-key"); err == nil {
		t.Fatal("different idempotency key committed an existing import")
	}
}

func TestMCPImportPreviewDedupAndRecheck(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 102)
	ctx := WithActor(t.Context(), car.scope.UserID)
	existing, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-02-01", "service", 5000, "existing"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	rows := []MCPImportInputRow{
		{Expense: importExpense("2024-02-01", "service", 5000, "existing")},
		{Expense: importExpense("2024-02-01", "service", 5000, "maybe")},
		{Expense: importExpense("2024-02-02", "wash", 700, "fresh")},
		{Expense: importExpense("2024-02-02", "wash", 700, "fresh")},
		{Error: &MCPImportRowError{Field: "date", Message: "invalid date"}},
	}
	preview, err := car.MCPPreviewImport(ctx, rows)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 1 || preview.Possible != 1 || preview.Duplicates != 2 || preview.Invalid != 1 {
		t.Fatalf("preview counts: %+v", preview)
	}
	if preview.Rows[0].Status != "duplicate" || preview.Rows[0].MatchExpenseID != existing.ID || preview.Rows[0].MatchReason != "sameFields" {
		t.Fatalf("existing duplicate row: %+v", preview.Rows[0])
	}
	if preview.Rows[1].Status != "possible" || preview.Rows[1].MatchExpenseID != existing.ID {
		t.Fatalf("possible row: %+v", preview.Rows[1])
	}
	if preview.Rows[3].Status != "duplicate" || preview.Rows[3].MatchRow != 3 {
		t.Fatalf("row duplicate: %+v", preview.Rows[3])
	}
	if preview.Rows[4].Status != "invalid" || preview.Rows[4].Error == nil || preview.Rows[4].Error.Field != "date" {
		t.Fatalf("invalid row: %+v", preview.Rows[4])
	}

	competing, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-02-02", "wash", 700, "fresh"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	status, created, err := car.MCPCommitImport(ctx, preview.ImportID, []int{5}, "commit-dedup")
	if err != nil || !created {
		t.Fatalf("commit created=%v err=%v", created, err)
	}
	if status.Created != 1 || status.Duplicate != 3 || status.Skipped != 1 || status.Error != 0 {
		t.Fatalf("commit counts: %+v", status)
	}
	byRow := map[int]MCPImportRow{}
	for _, row := range status.Rows {
		byRow[row.Row] = row
	}
	if byRow[1].Status != "duplicate" || byRow[2].Status != "created" || byRow[3].Status != "duplicate" || byRow[4].Status != "duplicate" || byRow[5].Status != "skipped" {
		t.Fatalf("commit rows: %+v", status.Rows)
	}
	if byRow[2].ExpenseID == nil || *byRow[2].ExpenseID == competing.ID {
		t.Fatalf("possible row was not created separately: %+v", byRow[2])
	}
	expenses, err := car.Expenses(ctx, "2024-02")
	if err != nil || len(expenses) != 3 {
		t.Fatalf("expenses=%d err=%v", len(expenses), err)
	}
}

func TestMCPImportExternalIdAndSourceDedup(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 105)
	ctx := WithActor(t.Context(), car.scope.UserID)
	sberID := "tx-2024-0001"
	tbankID := "tx-2024-0001"
	ml := int64(30000)
	first := importExpense("2024-06-01", "fuel", 4500, "АЗС")
	first.Source, first.ExternalTransactionID, first.LitersML = domain.Sber, &sberID, &ml
	first.TankStatus, first.IsFullTank = domain.TankUnknown, false
	duplicate := importExpense("2024-06-02", "wash", 999, "other row with same bank id")
	duplicate.Source, duplicate.ExternalTransactionID = domain.Sber, &sberID
	otherBank := importExpense("2024-06-03", "wash", 700, "other bank")
	otherBank.Source, otherBank.ExternalTransactionID = domain.Tbank, &tbankID
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(first, duplicate, otherBank))
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 2 || preview.Duplicates != 1 || preview.Rows[0].TankStatus != "unknown" || preview.Rows[0].LitersML == nil || *preview.Rows[0].LitersML != 30000 {
		t.Fatalf("external preview=%+v", preview)
	}
	if preview.Rows[1].Status != "duplicate" || preview.Rows[1].MatchRow != 1 || preview.Rows[1].MatchReason != "externalTransactionId" {
		t.Fatalf("external duplicate row=%+v", preview.Rows[1])
	}
	status, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "external-commit")
	if err != nil {
		t.Fatal(err)
	}
	if status.Created != 2 || status.Duplicate != 1 || status.Rows[0].TankStatus != "unknown" {
		t.Fatalf("external commit=%+v", status)
	}
	late := importExpense("2024-09-15", "service", 12000, "delayed duplicate")
	late.Source, late.ExternalTransactionID = domain.Sber, &sberID
	secondPreview, err := car.MCPPreviewImport(ctx, importRowsExpenses(late))
	if err != nil {
		t.Fatal(err)
	}
	if secondPreview.Duplicates != 1 || secondPreview.Rows[0].MatchReason != "externalTransactionId" || secondPreview.Rows[0].MatchExpenseID == 0 {
		t.Fatalf("late external preview=%+v", secondPreview)
	}
}

func TestMCPImportExpiryActorAndSkipConflict(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 103)
	ctx := WithActor(t.Context(), car.scope.UserID)
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		importExpense("2024-03-01", "wash", 100, "a"),
		importExpense("2024-03-02", "wash", 200, "b"),
	))
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{3}, "bad-skip"); err == nil {
		t.Fatal("accepted out-of-range skipRows")
	}
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{1, 1}, "dup-skip"); err == nil {
		t.Fatal("accepted duplicate skipRows")
	}
	otherScope := car.scope
	otherScope.ActorID = provisionTestCar(t, db, 203).scope.UserID
	otherCar := db.ForCar(otherScope)
	if _, err := otherCar.MCPImportStatus(ctx, preview.ImportID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign actor status err=%v", err)
	}
	if _, _, err := otherCar.MCPCommitImport(ctx, preview.ImportID, nil, "other"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign actor commit err=%v", err)
	}
	status, created, err := car.MCPCommitImport(ctx, preview.ImportID, []int{2}, "skip-second")
	if err != nil || !created || status.Created != 1 || status.Skipped != 1 {
		t.Fatalf("skip commit created=%v status=%+v err=%v", created, status, err)
	}
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{1}, "skip-second"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed payload replay err=%v", err)
	}

	expired, err := car.MCPPreviewImport(ctx, importRowsExpenses(importExpense("2024-03-03", "wash", 300, "c")))
	if err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, "UPDATE mcp_imports SET expires_at = '2000-01-01T00:00:00Z' WHERE id = ?", expired.ImportID)
	if status, err := car.MCPImportStatus(ctx, expired.ImportID); err != nil || status.Status != "expired" {
		t.Fatalf("expired status=%+v err=%v", status, err)
	}
	if _, _, err := car.MCPCommitImport(ctx, expired.ImportID, nil, "expired-commit"); err == nil || !strings.Contains(err.Error(), "expired") {
		t.Fatalf("expired commit err=%v", err)
	}
}

func TestMCPImportRollbackProtection(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 104)
	ctx := WithActor(t.Context(), car.scope.UserID)
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		importExpense("2024-04-01", "wash", 100, "first"),
		importExpense("2024-04-02", "wash", 200, "second"),
	))
	if err != nil {
		t.Fatal(err)
	}
	commit, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "rollback-commit")
	if err != nil {
		t.Fatal(err)
	}
	firstID, secondID := *commit.Rows[0].ExpenseID, *commit.Rows[1].ExpenseID

	if _, err := car.UpdateExpense(ctx, secondID, func(e *domain.Expense) error {
		e.Comment = "changed"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-blocked"); err == nil || !strings.Contains(err.Error(), "2 (changed)") {
		t.Fatalf("changed rollback err=%v", err)
	}
	if expenses, err := car.Expenses(ctx, "2024-04"); err != nil || len(expenses) != 2 {
		t.Fatalf("blocked rollback removed rows: %d %v", len(expenses), err)
	}
	if _, err := car.UpdateExpense(ctx, secondID, func(e *domain.Expense) error {
		e.Comment = "second"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateAttachment(ctx, domain.Attachment{ExpenseID: &firstID, FilePath: "receipt.jpg", OriginalName: "receipt.jpg", ContentType: "image/jpeg", SizeBytes: 10}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-attachment"); err == nil || !strings.Contains(err.Error(), "1 (has attachments)") {
		t.Fatalf("attachment rollback err=%v", err)
	}
	migrationExec(t, db, "DELETE FROM attachments WHERE car_id = ? AND expense_id = ?", car.scope.CarID, firstID)
	migrationExec(t, db, `INSERT INTO service_logs(car_id, kind, title, done_date, expense_id, amount_kopecks, created_at, updated_at)
		VALUES (?, 'service', 'linked', '2024-04-01', ?, 100, '', '')`, car.scope.CarID, firstID)
	if _, _, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-linked"); err == nil || !strings.Contains(err.Error(), "1 (linked)") {
		t.Fatalf("linked rollback err=%v", err)
	}
	migrationExec(t, db, "DELETE FROM service_logs WHERE car_id = ? AND expense_id = ?", car.scope.CarID, firstID)
	migrationExec(t, db, `INSERT INTO expense_links(car_id, expense_id, link_type, target_type, target_id, created_at)
		VALUES (?, ?, 'receipt', 'external', 7, '')`, car.scope.CarID, firstID)
	if _, _, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-expense-link"); err == nil || !strings.Contains(err.Error(), "1 (linked)") {
		t.Fatalf("expense link rollback err=%v", err)
	}
	migrationExec(t, db, "DELETE FROM expense_links WHERE car_id = ? AND expense_id = ?", car.scope.CarID, firstID)

	status, created, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-ok")
	if err != nil || !created || status.Status != "rolled_back" || status.RolledBack != 2 {
		t.Fatalf("rollback created=%v status=%+v err=%v", created, status, err)
	}
	if expenses, err := car.Expenses(ctx, "2024-04"); err != nil || len(expenses) != 0 {
		t.Fatalf("after rollback expenses=%d err=%v", len(expenses), err)
	}
	replay, replayCreated, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-ok")
	if err != nil || replayCreated || replay.Status != "rolled_back" {
		t.Fatalf("rollback replay created=%v status=%+v err=%v", replayCreated, replay, err)
	}
	if _, _, err := car.MCPRollbackImport(ctx, preview.ImportID, "rollback-other"); err == nil {
		t.Fatal("second rollback key accepted")
	}
	if status, created, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "rollback-commit"); err != nil || created || status.Status != "rolled_back" {
		t.Fatalf("commit replay after rollback created=%v status=%+v err=%v", created, status, err)
	}
	if expenses, err := car.Expenses(ctx, "2024-04"); err != nil || len(expenses) != 0 {
		t.Fatalf("commit replay recreated rows=%d err=%v", len(expenses), err)
	}
}

func importRefundExpense(date string, amount domain.Kopecks, comment string, target int64, reason string) domain.Expense {
	e := importExpense(date, "wash", amount, comment)
	e.RefundOfExpenseID = &target
	e.RefundReason = reason
	return e
}

func TestMCPImportTotalsDeductRefundsAndCheckOverflow(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 106)
	ctx := WithActor(t.Context(), car.scope.UserID)
	original, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-07-01", "wash", 5000, "original"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-07-12", "wash", 300, "possible existing"), "", nil); err != nil {
		t.Fatal(err)
	}
	rows := importRowsExpenses(
		importExpense("2024-07-10", "wash", 2000, "normal"),
		importRefundExpense("2024-07-11", 500, "refund one", original.ID, "partial refund"),
		importRefundExpense("2024-07-12", 300, "refund two", original.ID, "second refund"),
	)
	preview, err := car.MCPPreviewImport(ctx, rows)
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 2 || preview.Possible != 1 || preview.ReadyKopecks != 1500 ||
		preview.PossibleKopecks != -300 || preview.TotalKopecks != 1200 {
		t.Fatalf("refund preview totals: %+v", preview)
	}
	status, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "refund-totals")
	if err != nil {
		t.Fatal(err)
	}
	if status.Created != 3 || status.CreatedKopecks != 1200 || status.Error != 0 {
		t.Fatalf("refund commit totals: %+v", status)
	}

	overflow, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		importExpense("2024-08-01", "wash", domain.Kopecks(math.MaxInt64), "max one"),
		importExpense("2024-08-02", "wash", domain.Kopecks(math.MaxInt64), "max two"),
	))
	if err == nil {
		t.Fatalf("preview accepted overflowing totals: %+v", overflow)
	}
}

func TestMCPImportCommitTotalsOverflowRollsBack(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 107)
	ctx := WithActor(t.Context(), car.scope.UserID)
	const big = domain.Kopecks(4_000_000_000_000_000_000)
	first, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-01-05", "wash", big, "original one"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	second, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-01-06", "wash", big, "original two"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		importExpense("2024-02-01", "wash", 6_000_000_000_000_000_000, "big a"),
		importRefundExpense("2024-02-02", big, "refund a", first.ID, "refund a"),
		importExpense("2024-02-03", "wash", 6_000_000_000_000_000_000, "big c"),
		importRefundExpense("2024-02-04", big, "refund b", second.ID, "refund b"),
	))
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 4 || preview.TotalKopecks != 4_000_000_000_000_000_000 {
		t.Fatalf("overflow preview: %+v", preview)
	}
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{2, 4}, "overflow-commit"); err == nil {
		t.Fatal("commit accepted overflowing created total")
	}
	status, err := car.MCPImportStatus(ctx, preview.ImportID)
	if err != nil || status.Status != "preview" {
		t.Fatalf("import after overflow commit: %+v err=%v", status, err)
	}
	expenses, err := car.Expenses(ctx, "2024-02")
	if err != nil || len(expenses) != 0 {
		t.Fatalf("overflow commit left expenses=%d err=%v", len(expenses), err)
	}
}

func TestMCPImportPreviewValidatesRefsAndRefundCap(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 108)
	ctx := WithActor(t.Context(), car.scope.UserID)
	original, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-03-01", "wash", 1000, "original"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	linkTarget, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-03-10", "wash", 100, "link target"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	bankID := "ext-existing"
	bank := importExpense("2024-03-20", "wash", 700, "bank")
	bank.Source, bank.ExternalTransactionID = domain.Sber, &bankID
	if _, _, err := car.CreateExpenseWithTemplate(ctx, bank, "", nil); err != nil {
		t.Fatal(err)
	}
	badLink := importExpense("2024-04-01", "wash", 100, "bad link")
	badLink.Links = []domain.ExpenseLink{{Type: "receipt", TargetType: "expense", TargetID: 999999}}
	badRefund := importRefundExpense("2024-04-02", 100, "bad refund", 999999, "missing")
	duplicateExternal := importExpense("2024-04-03", "wash", 999, "duplicate external")
	duplicateExternal.Source, duplicateExternal.ExternalTransactionID = domain.Sber, &bankID
	duplicateExternal.Links = []domain.ExpenseLink{{Type: "receipt", TargetType: "expense", TargetID: 999999}}
	validLink := importExpense("2024-04-04", "wash", 200, "valid link")
	validLink.Links = []domain.ExpenseLink{{Type: "receipt", TargetType: "expense", TargetID: linkTarget.ID}}
	refundOne := importRefundExpense("2024-04-05", 600, "refund one", original.ID, "first")
	refundTwo := importRefundExpense("2024-04-06", 500, "refund two", original.ID, "second")
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		badLink, badRefund, duplicateExternal, validLink, refundOne, refundTwo,
	))
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 2 || preview.Duplicates != 1 || preview.Invalid != 3 ||
		preview.ReadyKopecks != -400 || preview.TotalKopecks != -400 {
		t.Fatalf("refs preview counts: %+v", preview)
	}
	if preview.Rows[0].Status != "invalid" || preview.Rows[0].Error == nil || preview.Rows[0].Error.Field != "links" {
		t.Fatalf("bad link row: %+v", preview.Rows[0])
	}
	if preview.Rows[1].Status != "invalid" || preview.Rows[1].Error == nil || preview.Rows[1].Error.Field != "refundOfExpenseId" {
		t.Fatalf("bad refund row: %+v", preview.Rows[1])
	}
	if preview.Rows[2].Status != "duplicate" || preview.Rows[2].MatchReason != "externalTransactionId" {
		t.Fatalf("external duplicate row: %+v", preview.Rows[2])
	}
	if preview.Rows[3].Status != "ready" || preview.Rows[4].Status != "ready" {
		t.Fatalf("valid rows: %+v %+v", preview.Rows[3], preview.Rows[4])
	}
	if preview.Rows[5].Status != "invalid" || preview.Rows[5].Error == nil || preview.Rows[5].Error.Field != "amountKopecks" {
		t.Fatalf("combined refund cap row: %+v", preview.Rows[5])
	}
	status, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "refs-commit")
	if err != nil {
		t.Fatal(err)
	}
	if status.Created != 2 || status.Error != 3 || status.Duplicate != 1 || status.CreatedKopecks != -400 {
		t.Fatalf("refs commit: %+v", status)
	}
	created, err := car.Expenses(ctx, "2024-04")
	if err != nil || len(created) != 2 {
		t.Fatalf("refs created=%d err=%v", len(created), err)
	}
	for _, e := range created {
		if e.Comment == "valid link" && len(e.Links) != 1 {
			t.Fatalf("valid link was not stored: %+v", e)
		}
	}

	repeat, err := car.MCPPreviewImport(ctx, importRowsExpenses(refundOne))
	if err != nil {
		t.Fatal(err)
	}
	if repeat.Duplicates != 1 || repeat.Invalid != 0 || repeat.Rows[0].Status != "duplicate" || repeat.Rows[0].MatchReason != "sameFields" {
		t.Fatalf("existing refund duplicate: %+v", repeat)
	}

	secondOriginal, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-05-01", "wash", 1000, "original two"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	live, err := car.MCPPreviewImport(ctx, importRowsExpenses(
		importRefundExpense("2024-05-05", 400, "r1", secondOriginal.ID, "r1"),
		importRefundExpense("2024-05-06", 400, "r2", secondOriginal.ID, "r2"),
	))
	if err != nil || live.Ready != 2 {
		t.Fatalf("live preview=%+v err=%v", live, err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, importRefundExpense("2024-05-07", 300, "external", secondOriginal.ID, "pre"), "", nil); err != nil {
		t.Fatal(err)
	}
	liveStatus, _, err := car.MCPCommitImport(ctx, live.ImportID, nil, "live-refund-cap")
	if err != nil {
		t.Fatal(err)
	}
	if liveStatus.Created != 1 || liveStatus.Error != 1 {
		t.Fatalf("live refund cap commit: %+v", liveStatus)
	}
	byRow := map[int]MCPImportRow{}
	for _, row := range liveStatus.Rows {
		byRow[row.Row] = row
	}
	if byRow[2].Status != "error" || byRow[2].Error == nil || byRow[2].Error.Field != "amountKopecks" {
		t.Fatalf("live refund cap row: %+v", byRow[2])
	}
}

func TestMCPImportWithinBatchDuplicateWhenFirstSkipped(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 109)
	ctx := WithActor(t.Context(), car.scope.UserID)
	row := func(date, comment string, amount domain.Kopecks) MCPImportInputRow {
		return MCPImportInputRow{Expense: importExpense(date, "wash", amount, comment)}
	}
	preview, err := car.MCPPreviewImport(ctx, []MCPImportInputRow{
		row("2024-06-01", "dup", 700), row("2024-06-01", "dup", 700),
	})
	if err != nil {
		t.Fatal(err)
	}
	if preview.Ready != 1 || preview.Duplicates != 1 || preview.Rows[1].MatchRow != 1 {
		t.Fatalf("same duplicate preview: %+v", preview)
	}
	status, _, err := car.MCPCommitImport(ctx, preview.ImportID, []int{1}, "skip-first")
	if err != nil {
		t.Fatal(err)
	}
	if status.Created != 1 || status.Skipped != 1 || status.Duplicate != 0 || status.CreatedKopecks != 700 {
		t.Fatalf("skip-first commit: %+v", status)
	}
	if status.Rows[0].Status != "skipped" || status.Rows[1].Status != "created" || status.Rows[1].ExpenseID == nil {
		t.Fatalf("skip-first rows: %+v", status.Rows)
	}

	triple, err := car.MCPPreviewImport(ctx, []MCPImportInputRow{
		row("2024-06-02", "triple", 800),
		row("2024-06-02", "triple", 800),
		row("2024-06-02", "triple", 800),
	})
	if err != nil {
		t.Fatal(err)
	}
	tripleStatus, _, err := car.MCPCommitImport(ctx, triple.ImportID, []int{1}, "skip-triple-first")
	if err != nil {
		t.Fatal(err)
	}
	if tripleStatus.Created != 1 || tripleStatus.Duplicate != 1 || tripleStatus.Skipped != 1 {
		t.Fatalf("triple skip-first commit: %+v", tripleStatus)
	}

	live, err := car.MCPPreviewImport(ctx, []MCPImportInputRow{
		row("2024-06-03", "live", 900), row("2024-06-03", "live", 900),
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-06-03", "wash", 900, "live"), "", nil); err != nil {
		t.Fatal(err)
	}
	liveStatus, _, err := car.MCPCommitImport(ctx, live.ImportID, []int{1}, "skip-first-live")
	if err != nil {
		t.Fatal(err)
	}
	if liveStatus.Created != 0 || liveStatus.Duplicate != 1 || liveStatus.Skipped != 1 {
		t.Fatalf("live duplicate skip-first commit: %+v", liveStatus)
	}

	target, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-06-04", "wash", 50, "link target"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	linked := row("2024-06-05", "linked dup", 600)
	linked.Expense.Links = []domain.ExpenseLink{{Type: "receipt", TargetType: "expense", TargetID: target.ID}}
	linkedTwo := row("2024-06-05", "linked dup", 600)
	linkedTwo.Expense.Links = []domain.ExpenseLink{{Type: "receipt", TargetType: "expense", TargetID: target.ID}}
	deps, err := car.MCPPreviewImport(ctx, []MCPImportInputRow{linked, linkedTwo})
	if err != nil {
		t.Fatal(err)
	}
	if deps.Ready != 1 || deps.Duplicates != 1 || deps.Rows[1].MatchReason != "sameFields" || deps.Rows[1].MatchRow != 1 {
		t.Fatalf("dependency skip-first preview: %+v", deps)
	}
	migrationExec(t, db, "DELETE FROM expenses WHERE car_id = ? AND id = ?", car.scope.CarID, target.ID)
	depsStatus, _, err := car.MCPCommitImport(ctx, deps.ImportID, []int{1}, "skip-first-deps")
	if err != nil {
		t.Fatal(err)
	}
	if depsStatus.Created != 0 || depsStatus.Error != 1 || depsStatus.Skipped != 1 {
		t.Fatalf("dependency skip-first commit: %+v", depsStatus)
	}
	if depsStatus.Rows[1].Status != "error" || depsStatus.Rows[1].Error == nil || depsStatus.Rows[1].Error.Field != "links" {
		t.Fatalf("dependency skip-first row: %+v", depsStatus.Rows[1])
	}
	if expenses, err := car.Expenses(ctx, "2024-06"); err != nil || len(expenses) != 3 {
		t.Fatalf("skip-first expenses=%d err=%v", len(expenses), err)
	}
}

func TestMCPImportExistingDuplicateDisappearsRequiresFreshPreview(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 110)
	ctx := WithActor(t.Context(), car.scope.UserID)
	existing, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-07-01", "wash", 5000, "existing"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	preview, err := car.MCPPreviewImport(ctx, importRowsExpenses(importExpense("2024-07-01", "wash", 5000, "existing")))
	if err != nil || preview.Rows[0].Status != "duplicate" || preview.Rows[0].MatchExpenseID != existing.ID {
		t.Fatalf("existing duplicate preview=%+v err=%v", preview, err)
	}
	migrationExec(t, db, "DELETE FROM expenses WHERE car_id = ? AND id = ?", car.scope.CarID, existing.ID)
	if _, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "stale-existing"); err == nil || !strings.Contains(err.Error(), "preview_import_expenses again") {
		t.Fatalf("stale existing duplicate commit err=%v", err)
	}
	if expenses, err := car.Expenses(ctx, "2024-07"); err != nil || len(expenses) != 0 {
		t.Fatalf("stale existing duplicate created rows=%d err=%v", len(expenses), err)
	}

	bankID := "ext-stale"
	bank := importExpense("2024-07-02", "wash", 1000, "bank")
	bank.Source, bank.ExternalTransactionID = domain.Sber, &bankID
	bankExisting, _, err := car.CreateExpenseWithTemplate(ctx, bank, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	externalDuplicate := importExpense("2024-07-03", "wash", 500, "other content")
	externalDuplicate.Source, externalDuplicate.ExternalTransactionID = domain.Sber, &bankID
	externalPreview, err := car.MCPPreviewImport(ctx, importRowsExpenses(externalDuplicate))
	if err != nil || externalPreview.Rows[0].Status != "duplicate" || externalPreview.Rows[0].MatchReason != "externalTransactionId" {
		t.Fatalf("external stale preview=%+v err=%v", externalPreview, err)
	}
	migrationExec(t, db, "DELETE FROM expenses WHERE car_id = ? AND id = ?", car.scope.CarID, bankExisting.ID)
	if _, _, err := car.MCPCommitImport(ctx, externalPreview.ImportID, nil, "stale-external"); err == nil || !strings.Contains(err.Error(), "preview_import_expenses again") {
		t.Fatalf("stale external duplicate commit err=%v", err)
	}
	if expenses, err := car.Expenses(ctx, "2024-07"); err != nil || len(expenses) != 0 {
		t.Fatalf("stale external duplicate created rows=%d err=%v", len(expenses), err)
	}

	editable, _, err := car.CreateExpenseWithTemplate(ctx, importExpense("2024-07-04", "wash", 700, "editable"), "", nil)
	if err != nil {
		t.Fatal(err)
	}
	editPreview, err := car.MCPPreviewImport(ctx, importRowsExpenses(importExpense("2024-07-04", "wash", 700, "editable")))
	if err != nil || editPreview.Rows[0].Status != "duplicate" || editPreview.Rows[0].MatchExpenseID != editable.ID {
		t.Fatalf("edited match preview=%+v err=%v", editPreview, err)
	}
	if _, err := car.UpdateExpense(ctx, editable.ID, func(e *domain.Expense) error {
		e.Comment = "changed"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPCommitImport(ctx, editPreview.ImportID, nil, "stale-edited"); err == nil || !strings.Contains(err.Error(), "preview_import_expenses again") {
		t.Fatalf("changed match commit err=%v", err)
	}
}

func TestMCPImportBatchedMatchOrderAndLegacyExternalID(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 231)
	ctx := WithActor(t.Context(), car.scope.UserID)
	insert := func(date, comment, external string) int64 {
		t.Helper()
		return migrationValue[int64](t, db, `
			INSERT INTO expenses(car_id, entry_date, amount_kopecks, category, source, comment, external_transaction_id, created_at, updated_at)
			VALUES (?, ?, 5000, 'wash', 'manual', ?, NULLIF(?, ''), 'test', 'test') RETURNING id`, car.scope.CarID, date, comment, external)
	}
	insert("2024-03-01", "same", "")
	exact := insert("2024-03-01", "same", "")
	possible := insert("2024-03-01", "different", "")
	insert("2024-02-01", "canonical", "legacy")
	legacy := insert("2024-01-01", "old", "\t\u00a0legacy\u2003\n")
	input := make([]MCPImportInputRow, 0, MaxMCPImportRows)
	for i := range MaxMCPImportRows - 3 {
		exp := importExpense("2024-04-01", "wash", domain.Kopecks(10000+i), "")
		exp.ExternalTransactionID = new(fmt.Sprintf("input-%d", i))
		input = append(input, MCPImportInputRow{Expense: exp})
	}
	external := importExpense("2024-05-01", "wash", 8000, "")
	external.ExternalTransactionID = new("legacy")
	input = append(input, importRowsExpenses(
		importExpense("2024-03-01", "wash", 5000, "same"),
		importExpense("2024-03-01", "wash", 5000, "maybe"),
		external,
	)...)
	preview, err := car.MCPPreviewImport(ctx, input)
	if err != nil {
		t.Fatal(err)
	}
	rows := preview.Rows[len(input)-3:]
	for i, match := range []struct {
		id     int64
		reason string
	}{{exact, "sameFields"}, {possible, "sameDateAndAmount"}, {legacy, "externalTransactionId"}} {
		if rows[i].MatchExpenseID != match.id || rows[i].MatchReason != match.reason {
			t.Errorf("row %d matched %+v, want %d via %s", i, rows[i], match.id, match.reason)
		}
	}
	status, _, err := car.MCPCommitImport(ctx, preview.ImportID, nil, "batched-match-order")
	if err != nil {
		t.Fatal(err)
	}
	if status.Rows[len(input)-1].Status != "duplicate" {
		t.Fatalf("legacy duplicate changed after commit: %+v", status.Rows[len(input)-1])
	}
}
