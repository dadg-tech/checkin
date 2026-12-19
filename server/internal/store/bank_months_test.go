package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestBankMonthChangesAffectOnlyItsCarAndDates(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	review := func(car *CarStore, item domain.BankItem) domain.BankResult {
		t.Helper()
		month := item.Date[:7]
		history, err := car.BankHistory(ctx, item.Date, item.Date)
		if err != nil {
			t.Fatal(err)
		}
		r := domain.BankReconciliation{Month: month, Revision: new(history.MonthRevisions[month])}
		result, err := car.ImportBankStatement(ctx, item.Fingerprint, []domain.BankItem{item}, &r)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	check := func(car *CarStore, month string, marked bool) {
		t.Helper()
		summary, err := car.SummaryForPeriod(ctx, month, domain.SummaryMonth)
		if err != nil || (summary.ReconciledAt != "") != marked {
			t.Fatalf("month %s, wanted mark=%v, got %q, %v", month, marked, summary.ReconciledAt, err)
		}
		year, err := car.SummaryForPeriod(ctx, month, domain.SummaryYear)
		if err != nil || year.ReconciledAt != "" {
			t.Fatalf("annual summary has a mark: %+v, %v", year, err)
		}
	}

	first, second := bankPurchase("a"), bankPurchase("b")
	first.Date, second.Date = "2025-01-02", "2025-02-02"
	review(car, first)
	review(car, second)
	review(other, second)
	check(car, "2025-01", true)
	check(car, "2025-02", true)
	rows, err := car.Expenses(ctx, "2025-01")
	if err != nil || len(rows) != 1 {
		t.Fatalf("January: %+v, %v", rows, err)
	}
	if _, err := car.UpdateExpense(ctx, rows[0].ID, func(e *domain.Expense) error {
		e.Date = "2025-02-01"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	check(car, "2025-01", false)
	check(car, "2025-02", false)
	check(other, "2025-02", true)

	entry := domain.Expense{Date: "2025-02-10", Amount: 40000, Category: domain.Parking, Source: domain.Manual}
	saved, _, err := other.CreateExpenseWithTemplate(ctx, entry, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	check(other, "2025-02", false)
	link := bankPurchase("c")
	link.Date, link.AmountKopecks, link.LinkExpenseID = entry.Date, entry.Amount, saved.ID
	batch := review(other, link)
	check(other, "2025-02", true)
	if batch.Batch.Linked != 1 || batch.Batch.Imported != 0 {
		t.Fatal("expected link only")
	}
	if err := other.UndoBank(ctx, batch.Batch.ID); err != nil {
		t.Fatal(err)
	}
	check(other, "2025-02", false)
	link.Fingerprint = bankPurchase("d").Fingerprint
	review(other, link)
	if _, err := other.DeleteExpenseWithAttachments(ctx, saved.ID); err != nil {
		t.Fatal(err)
	}
	check(other, "2025-02", false)
}
