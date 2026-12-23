package store

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func bankPurchase(mark string) domain.BankItem {
	return domain.BankItem{
		Fingerprint: strings.Repeat(mark, 64), Bank: "sber", Date: "2026-12-11", Time: "12:05",
		AmountKopecks: 125050, Merchant: "Мойка", Category: domain.Wash,
	}
}

func checkBankError(t *testing.T, err error, field string) {
	t.Helper()
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Field != field {
		t.Fatalf("want validation error for %s, got %v", field, err)
	}
}

func TestBankOverlapRulesAndUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	first, second, third := bankPurchase("a"), bankPurchase("b"), bankPurchase("c")
	first.Remember = true
	second.Time, second.Merchant = "16:36:40", "Мойка самообслуживания"
	third.Time, third.Category, third.Remember = "18:00", domain.Service, true
	save := func(key string, items ...domain.BankItem) domain.BankResult {
		t.Helper()
		result, err := car.ImportBank(ctx, key, items)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	assertHistory := func(n int, last domain.BankBatch, rule domain.Category) {
		t.Helper()
		h, err := car.BankHistory(ctx, first.Date, first.Date)
		if err != nil || len(h.Entries) != n || h.Last == nil || *h.Last != last || len(h.Rules) != 1 || h.Rules[first.Merchant] != rule {
			t.Fatalf("history %+v, %v", h, err)
		}
	}
	a := save("a", first, first, second)
	if a.Batch.Imported != 2 || a.Skipped != 1 {
		t.Fatalf("distinct purchases on the same day: %+v", a)
	}
	b := save("b", second, third)
	if b.Batch.Imported != 1 || b.Skipped != 1 || save("b", second, third) != b {
		t.Fatalf("overlapping batch: %+v", b)
	}
	checkBankError(t, car.UndoBank(ctx, a.Batch.ID), "batchId")
	assertHistory(3, b.Batch, domain.Service)
	for range 2 {
		if err := car.UndoBank(ctx, b.Batch.ID); err != nil {
			t.Fatal(err)
		}
	}
	assertHistory(2, a.Batch, domain.Wash)
	if _, err := car.ImportBank(ctx, "b", []domain.BankItem{second, third}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("retry resurrected undone batch: %v", err)
	}
	c := save("c", second, third)
	assertHistory(3, c.Batch, domain.Service)
}

func TestBankLinkEvidenceWithoutChangingReceipt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	row, notice := bankPurchase("a"), bankPurchase("b")
	receipt := domain.Expense{Date: row.Date, Amount: row.AmountKopecks, Category: domain.Service, Comment: "Чек", Source: domain.Photo}
	existing, _, err := car.CreateExpenseWithTemplate(ctx, receipt, "receipt", nil)
	if err != nil {
		t.Fatal(err)
	}
	row.LinkExpenseID, notice.LinkExpenseID, notice.Bank = existing.ID, existing.ID, "notice"
	// A link may only refer to an expense that existed before this request.
	future := notice
	future.LinkExpenseID++
	_, err = car.ImportBank(ctx, "statement", []domain.BankItem{bankPurchase("c"), future})
	checkBankError(t, err, "linkExpenseId")
	mismatch := row
	mismatch.AmountKopecks++
	wrongDay := row
	wrongDay.Date = "2026-12-12"
	for _, invalid := range []domain.BankItem{mismatch, wrongDay} {
		_, err := car.ImportBank(ctx, "statement", []domain.BankItem{bankPurchase("c"), invalid})
		checkBankError(t, err, "linkExpenseId")
	}
	batch, err := car.ImportBank(ctx, "statement", []domain.BankItem{notice, row})
	if err != nil || batch.Batch.Linked != 2 || batch.Batch.Imported != 0 {
		t.Fatalf("link purchase: %+v, %v", batch, err)
	}
	extra := row
	extra.Fingerprint, extra.Bank = strings.Repeat("f", 64), "alfa"
	_, err = car.ImportBank(ctx, "another-statement", []domain.BankItem{extra})
	checkBankError(t, err, "linkExpenseId")
	h, err := car.BankHistory(ctx, row.Date, row.Date)
	if err != nil || len(h.Entries) != 2 || h.Entries[0].Bank == h.Entries[1].Bank {
		t.Fatalf("linked history: %+v, %v", h, err)
	}
	for _, e := range h.Entries {
		if e.ExpenseID != existing.ID || e.Category != existing.Category || e.Comment != existing.Comment || e.Fingerprint == "" {
			t.Fatalf("changed linked expense: %+v", e)
		}
	}
	if err := car.UndoBank(ctx, batch.Batch.ID); err != nil {
		t.Fatal(err)
	}
	h, err = car.BankHistory(ctx, row.Date, row.Date)
	if err != nil || len(h.Entries) != 1 || h.Entries[0].Fingerprint != "" || h.Entries[0].ExpenseID != existing.ID {
		t.Fatalf("undo must preserve the original receipt: %+v, %v", h, err)
	}
}

func TestBankUndoProtectsChangesAtomically(t *testing.T) {
	t.Parallel()
	for _, change := range []string{"edit", "attachment", "warranty", "project", "delete"} {
		t.Run(change, func(t *testing.T) {
			ctx := t.Context()
			car := openMigratedStore(t)
			item := bankPurchase("a")
			items := []domain.BankItem{item, bankPurchase("b")}
			imported, err := car.ImportBank(ctx, "statement", items)
			if err != nil {
				t.Fatal(err)
			}
			h, err := car.BankHistory(ctx, item.Date, item.Date)
			if err != nil || len(h.Entries) != 2 {
				t.Fatalf("history: %+v, %v", h, err)
			}
			id := h.Entries[1].ExpenseID
			want := 2
			switch change {
			case "edit":
				_, err = car.UpdateExpense(ctx, id, func(e *domain.Expense) error {
					e.Date, e.Amount = "2027-01-01", 100
					return nil
				})
			case "attachment":
				_, err = car.CreateAttachment(ctx, domain.Attachment{
					ExpenseID: &id, FilePath: "receipt.jpg", ContentType: "image/jpeg", SizeBytes: 10,
				})
			case "warranty":
				err = car.SaveWarranty(ctx, "12345678-1234-1234-1234-123456789abc", domain.WarrantyInput{
					ExpenseID: &id, Title: "Деталь", StartDate: item.Date, Months: 12,
				}, item.Date)
			case "project":
				_, _, err = car.CreateRetrofitProject(WithActor(ctx, car.scope.UserID), RetrofitProjectInput{
					Title: "Камера", Status: "planned", Items: []RetrofitItem{}, ExpenseIDs: []int64{id},
				}, "camera")
			case "delete":
				_, err = car.DeleteExpenseWithAttachments(ctx, id)
				want--
			}
			if err != nil {
				t.Fatal(err)
			}
			checkBankError(t, car.UndoBank(ctx, imported.Batch.ID), "batchId")
			h, err = car.BankHistory(ctx, item.Date, item.Date)
			if err != nil || len(h.Entries) != want || h.Last == nil || *h.Last != imported.Batch {
				t.Fatalf("unsafe undo partially changed the import: %+v, %v", h, err)
			}
			if change == "delete" {
				if _, err := car.ImportBank(ctx, "statement", items); !errors.Is(err, ErrIdempotencyConflict) {
					t.Fatalf("replayed a deleted expense: %v", err)
				}
			} else if retry, err := car.ImportBank(ctx, "next-month", items); err != nil || retry.Skipped != 2 {
				t.Fatalf("did not recognize edited purchase: %+v, %v", retry, err)
			}
		})
	}
}

func TestBankScopeAndRequestKeys(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	one, two := provisionTestCar(t, db, 101), provisionTestCar(t, db, 202)
	items := []domain.BankItem{bankPurchase("a")}
	items[0].Remember = true
	saved, err := one.ImportBank(ctx, "bank", items)
	if err != nil {
		t.Fatal(err)
	}
	if h, err := two.BankHistory(ctx, items[0].Date, items[0].Date); err != nil || len(h.Entries)+len(h.Rules) != 0 || h.Last != nil {
		t.Fatalf("leaked other car history: %+v, %v", h, err)
	}
	if err := two.UndoBank(ctx, saved.Batch.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("other car undo: %v", err)
	}
	if result, err := two.ImportBank(ctx, "bank", items); err != nil || result.Batch.Imported != 1 {
		t.Fatalf("other car fingerprint or key collision: %+v, %v", result, err)
	}
	assertUnavailable := func(car *CarStore) {
		t.Helper()
		if _, err := car.BankHistory(ctx, "", ""); !errors.Is(err, ErrNotFound) {
			t.Fatalf("history: %v", err)
		}
		if _, err := car.ImportBank(ctx, "bank", items); !errors.Is(err, ErrNotFound) {
			t.Fatalf("replay: %v", err)
		}
		if err := car.UndoBank(ctx, saved.Batch.ID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("undo: %v", err)
		}
	}
	assertUnavailable(db.ForCar(domain.CarScope{CarID: one.scope.CarID, UserID: two.scope.UserID}))
	if err := db.ArchiveCar(ctx, one.scope.UserID, one.scope.CarID); err != nil {
		t.Fatal(err)
	}
	assertUnavailable(one)
	if _, err := db.DeleteCar(ctx, one.scope.UserID, one.scope.CarID); err != nil {
		t.Fatal(err)
	}
	assertUnavailable(one)
	if rules, err := two.BankRules(ctx); err != nil || rules["Мойка"] != domain.Wash {
		t.Fatalf("other car rule lost: %v, %v", rules, err)
	}

	e := domain.Expense{Date: items[0].Date, Amount: 200, Category: domain.Fuel, Source: domain.Manual}
	if _, _, err := two.CreateReceiptExpenses(ctx, "bank", [32]byte{}, []domain.Expense{e}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("receipt reused bank key: %v", err)
	}
	if _, _, err := two.CreateReceiptExpenses(ctx, "receipt", [32]byte{}, []domain.Expense{e}); err != nil {
		t.Fatal(err)
	}
	if _, _, err := two.CreateExpenseWithTemplate(ctx, e, "single", nil); err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"single", "receipt"} {
		if _, err := two.ImportBank(ctx, key, items); !errors.Is(err, ErrIdempotencyConflict) {
			t.Fatalf("bank reused %s key: %v", key, err)
		}
	}
}

func TestBankConcurrentImportsAndRuleSpelling(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	first := bankPurchase("a")
	first.Merchant, first.Remember = "Ёж-АВТО", true
	results := make(chan domain.BankResult, 2)
	for _, key := range []string{"one", "two"} {
		go func() {
			result, err := car.ImportBank(ctx, key, []domain.BankItem{first})
			if err != nil {
				t.Errorf("import: %v", err)
			}
			results <- result
		}()
	}
	a, b := <-results, <-results
	if a.Batch.Imported+b.Batch.Imported != 1 || a.Skipped+b.Skipped != 1 {
		t.Fatalf("concurrent imports: %+v, %+v", a, b)
	}
	next := bankPurchase("b")
	next.Merchant, next.Remember, next.Category = "еж авто", true, domain.Service
	earlierInBatch := bankPurchase("c")
	earlierInBatch.Merchant, earlierInBatch.Remember, earlierInBatch.Time = "ёж-авто", true, "18:00"
	if _, err := car.ImportBank(ctx, "three", []domain.BankItem{earlierInBatch, next}); err != nil {
		t.Fatal(err)
	}
	if rules, err := car.BankRules(ctx); err != nil || len(rules) != 1 || rules[next.Merchant] != next.Category {
		t.Fatalf("expected latest spelling and rule: %v, %v", rules, err)
	}
}

func TestBankExcludesSensitiveFields(t *testing.T) {
	t.Parallel()
	for _, merchant := range []string{
		"*1234", "МИР-1234", "4111 1111 1111 1111", "Баланс: 125 ₽", "Остаток 900 ₽", "АЗС\nКарта",
		"Карта №1234", "АЗС ××1234", "Оплата 999 RUB АЗС", "OTP: 1234", "АЗС\u200b123",
		"Код подтверждения: 4567", "НИКОМУ НЕ СООБЩАЙТЕ", strings.Repeat("я", 121),
	} {
		item := bankPurchase("a")
		item.Merchant = merchant
		checkBankError(t, domain.ValidateBankItem(item), "merchant")
	}
	for _, invalid := range []string{"8:05", "24:00", "12:63:07"} {
		item := bankPurchase("a")
		item.Time = invalid
		checkBankError(t, domain.ValidateBankItem(item), "time")
	}
}

func TestBankMigrationPreservesExpenses(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 29)
	car := migrationCar(t, db, 101)
	item := bankPurchase("a")
	item.LinkExpenseID = migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'Чек до обновления', 'qr', ?, ?) RETURNING id`,
		car.scope.CarID, item.Date, item.Category, item.AmountKopecks, item.Date, item.Date)
	if _, err := provider.UpTo(ctx, 30); err != nil {
		t.Fatal(err)
	}
	checkReceipt := func() {
		t.Helper()
		if count := migrationValue[int](t, db, `SELECT count(*) FROM expenses
			WHERE car_id = ? AND id = ? AND entry_date = ? AND category = ? AND amount_kopecks = ?
			AND comment = 'Чек до обновления' AND source = 'qr' AND created_at = ? AND updated_at = ?`,
			car.scope.CarID, item.LinkExpenseID, item.Date, item.Category, item.AmountKopecks, item.Date, item.Date); count != 1 {
			t.Fatal("migration changed the existing receipt")
		}
	}
	checkReceipt()
	purchase := bankPurchase("b")
	expenseID := migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
		car.scope.CarID, purchase.Date, purchase.Category, purchase.AmountKopecks, purchase.Date, purchase.Date)
	batchID := migrationValue[int64](t, db, `INSERT INTO bank_imports
		(car_id, request_key, request_digest, created_at) VALUES (?, 'statement', ?, ?) RETURNING id`,
		car.scope.CarID, []byte{1}, purchase.Date)
	migrationExec(t, db, `INSERT INTO bank_operations
		(car_id, batch_id, expense_id, fingerprint, bank, operation_date, operation_time, amount_kopecks, merchant, created_expense)
		VALUES (?, ?, ?, ?, 'sber', ?, '12:00', ?, 'Магазин', 1)`,
		car.scope.CarID, batchID, expenseID, purchase.Fingerprint, purchase.Date, purchase.AmountKopecks)
	if _, err := provider.DownTo(ctx, 29); err != nil {
		t.Fatal(err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses"); count != 2 {
		t.Fatalf("downgraded expense count = %d", count)
	}
	if _, err := provider.UpTo(ctx, 30); err != nil {
		t.Fatal(err)
	}
	checkReceipt()
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE id IN (?, ?)", item.LinkExpenseID, expenseID); count != 2 {
		t.Fatalf("re-upgraded expense count = %d", count)
	}
	assertMigrationForeignKeys(t, db)
}

func TestBankImportKeepsReceiptAndExposesPurchaseIdentity(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	item := bankPurchase("a")
	item.LinkExpenseID = migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, source, created_at, updated_at)
		VALUES (?, ?, ?, ?, 'Чек до обновления', 'qr', ?, ?) RETURNING id`,
		car.scope.CarID, item.Date, item.Category, item.AmountKopecks, item.Date, item.Date)
	rows, err := car.Expenses(ctx, "")
	if err != nil || len(rows) != 1 || rows[0].ID != item.LinkExpenseID || rows[0].Comment != "Чек до обновления" {
		t.Fatalf("upgraded expenses: %+v, %v", rows, err)
	}
	receipt := rows[0]
	if _, err := car.ImportBank(ctx, "statement", []domain.BankItem{item, bankPurchase("b")}); err != nil {
		t.Fatal(err)
	}
	rows, err = car.Expenses(ctx, "")
	if err != nil || len(rows) != 2 || rows[0].Source != domain.Sber || rows[0].ExternalTransactionID == nil || *rows[0].ExternalTransactionID != bankPurchase("b").Fingerprint {
		t.Fatalf("bank identity missing from expense: %+v, %v", rows, err)
	}
	preview, err := car.MCPPreviewImport(ctx, []MCPImportInputRow{{Expense: domain.Expense{
		Date: item.Date, Source: domain.Sber, ExternalTransactionID: rows[0].ExternalTransactionID, Amount: item.AmountKopecks, Category: item.Category,
	}}})
	if err != nil || preview.Duplicates != 1 || preview.Rows[0].MatchReason != "externalTransactionId" {
		t.Fatalf("MCP did not recognize bank purchase: %+v, %v", preview, err)
	}
	if got := rows[1]; !reflect.DeepEqual(got, receipt) {
		t.Fatalf("import damaged existing receipt: %+v", got)
	}
}

func TestBankStatementLinksReceiptAcrossMonthBoundary(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	item := bankPurchase("e")
	item.Date, item.Category, item.Merchant = "2025-12-02", domain.Fuel, "Татнефть"
	liters, odometer := int64(42500), int64(84200)
	receipt, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2025-11-30", Amount: item.AmountKopecks, Category: domain.Fuel, Comment: "АЗС Татнефть",
		Source: domain.QR, LitersML: &liters, OdometerKm: &odometer,
	}, "fuel-receipt", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateAttachment(ctx, domain.Attachment{
		ExpenseID: &receipt.ID, FilePath: "receipt.jpg", ContentType: "image/jpeg", SizeBytes: 10,
	}); err != nil {
		t.Fatal(err)
	}
	item.LinkExpenseID = receipt.ID
	for _, invalid := range []domain.BankItem{
		{Fingerprint: item.Fingerprint, Bank: item.Bank, Date: "2025-12-03", AmountKopecks: item.AmountKopecks, Category: item.Category, Merchant: item.Merchant, LinkExpenseID: receipt.ID},
		{Fingerprint: item.Fingerprint, Bank: item.Bank, Date: item.Date, AmountKopecks: item.AmountKopecks, Category: domain.Wash, Merchant: item.Merchant, LinkExpenseID: receipt.ID},
	} {
		_, err := car.ImportBank(ctx, "invalid", []domain.BankItem{invalid})
		checkBankError(t, err, "linkExpenseId")
	}
	batch, err := car.ImportBank(ctx, "statement", []domain.BankItem{item})
	if err != nil || batch.Batch.Linked != 1 || batch.Batch.Imported != 0 {
		t.Fatalf("link: %+v, %v", batch, err)
	}
	replay, err := car.ImportBank(ctx, "overlap", []domain.BankItem{item})
	if err != nil || replay.Skipped != 1 {
		t.Fatalf("fingerprint replay: %+v, %v", replay, err)
	}
	history, err := car.BankHistory(ctx, "2025-12-01", "2025-12-31")
	if err != nil || len(history.Entries) != 1 || !history.Entries[0].Receipt ||
		history.Entries[0].Date != receipt.Date || history.Entries[0].Fingerprint != item.Fingerprint {
		t.Fatalf("linked history: %+v, %v", history, err)
	}
	revision := history.MonthRevisions["2025-12"]
	if _, err := car.ImportBankStatement(ctx, "monthly", nil, &domain.BankReconciliation{
		Month: "2025-12", ExistingFingerprint: item.Fingerprint, Revision: &revision,
	}); err != nil {
		t.Fatal(err)
	}
	saved, err := car.Expenses(ctx, "2025-11")
	receipt.AttachmentCount = 1
	if err != nil || len(saved) != 1 || !reflect.DeepEqual(receipt, saved[0]) {
		t.Fatalf("original expense changed: %+v, %v", saved, err)
	}
	files, err := car.AttachmentsForExpense(ctx, receipt.ID)
	if err != nil || len(files) != 1 || files[0].FilePath != "receipt.jpg" {
		t.Fatalf("receipt attachment: %+v, %v", files, err)
	}
	if _, err := car.UpdateExpense(ctx, receipt.ID, func(e *domain.Expense) error {
		e.Amount++
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	after, err := car.BankHistory(ctx, "2025-12-01", "2025-12-31")
	if err != nil || after.MonthRevisions["2025-12"] <= revision || after.Last == nil || after.Last.ReconciledMonth != "" {
		t.Fatalf("editing the prior month's receipt must invalidate reconciliation: %+v, %v", after, err)
	}
}
