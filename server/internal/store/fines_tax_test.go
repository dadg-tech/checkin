package store

import (
	"database/sql"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestFinesAndTaxMigrationUpDown(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 128)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 128); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 81001)
	if _, err := provider.UpTo(ctx, 129); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO car_fines (car_id, kind, uin, amount_kopecks, discount_amount_kopecks, discount_until, issued_on, status, notes, created_at, updated_at)
		VALUES (?, 'fine', 'U-1', 500000, 250000, '2026-12-10', '2026-11-20', 'unpaid', '', '', '')`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO car_tax_profiles (car_id, region_code, horsepower, luxury_coeff, ownership_months, kbm_class, estimated_tax_kopecks, updated_at)
		VALUES (?, 'moscow', 184, 3, 0, -1, 0, '')`, car.scope.CarID)
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 128); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"car_fines", "car_tax_profiles"} {
		if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM "+table+" LIMIT 1"); err == nil {
			t.Fatalf("table %s survived down migration", table)
		}
	}
	if _, err := provider.UpTo(ctx, 129); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestFinesCRUDAndPayIdempotency(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 81002)
	other := migrationCar(t, db, 81003)
	const today = "2026-12-05"
	fine, err := car.CreateFine(ctx, domain.FineInput{
		Kind: domain.FineKindFine, UIN: "A-1", AmountKopecks: 500000,
		DiscountAmountKopecks: new(domain.Kopecks(250000)), DiscountUntil: new("2026-12-10"),
		IssuedOn: "2026-11-20", Notes: "camera",
	}, today)
	if err != nil {
		t.Fatal(err)
	}
	if fine.Status != domain.FineUnpaid || !fine.DiscountEligible || fine.DiscountDaysLeft == nil ||
		*fine.DiscountDaysLeft != 5 || fine.PayableKopecks != 250000 {
		t.Fatalf("created fine = %+v", fine)
	}
	notes := "updated"
	updated, err := car.UpdateFine(ctx, fine.ID, domain.FineChanges{Notes: &notes}, today)
	if err != nil || updated.Notes != "updated" || updated.AmountKopecks != 500000 || !updated.DiscountEligible {
		t.Fatalf("updated fine = %+v, %v", updated, err)
	}
	paid, expense, err := car.PayFine(ctx, fine.ID, today)
	if err != nil || expense == nil {
		t.Fatal(err)
	}
	if paid.Status != domain.FinePaid || paid.PaidExpenseID == nil || *paid.PaidExpenseID != expense.ID ||
		expense.Amount != 250000 || expense.Category != domain.Other || expense.Date != today ||
		expense.Comment != "Штраф № A-1 со скидкой" || paid.DiscountEligible {
		t.Fatalf("paid fine = %+v expense = %+v", paid, expense)
	}
	paidAgain, expenseAgain, err := car.PayFine(ctx, fine.ID, today)
	if err != nil || expenseAgain == nil || paidAgain.PaidExpenseID == nil || *paidAgain.PaidExpenseID != expense.ID ||
		expenseAgain.ID != expense.ID || expenseAgain.Amount != expense.Amount {
		t.Fatalf("idempotent pay = %+v %+v, %v", paidAgain, expenseAgain, err)
	}
	var expenseCount int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", car.scope.CarID).Scan(&expenseCount); err != nil || expenseCount != 1 {
		t.Fatalf("expense count = %d, %v", expenseCount, err)
	}
	if _, _, err := other.PayFine(ctx, fine.ID, today); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car pay error = %v", err)
	}
	migrationExec(t, db, "DELETE FROM expenses WHERE id = ?", expense.ID)
	paidDeleted, deletedExpense, err := car.PayFine(ctx, fine.ID, today)
	if err != nil || deletedExpense != nil || paidDeleted.Status != domain.FinePaid || paidDeleted.PaidExpenseID != nil {
		t.Fatalf("paid fine after deleted expense = %+v expense=%+v err=%v", paidDeleted, deletedExpense, err)
	}
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", car.scope.CarID).Scan(&expenseCount); err != nil || expenseCount != 0 {
		t.Fatalf("retry recreated deleted expense: count = %d, %v", expenseCount, err)
	}

	expired, err := car.CreateFine(ctx, domain.FineInput{
		Kind: domain.FineKindToll, UIN: "T-1", AmountKopecks: 70000,
		DiscountAmountKopecks: new(domain.Kopecks(35000)), DiscountUntil: new("2026-12-01"),
		IssuedOn: "2026-11-01",
	}, today)
	if err != nil || expired.DiscountEligible || expired.PayableKopecks != 70000 {
		t.Fatalf("expired fine = %+v, %v", expired, err)
	}
	_, tollExpense, err := car.PayFine(ctx, expired.ID, today)
	if err != nil || tollExpense == nil || tollExpense.Amount != 70000 {
		t.Fatalf("toll expense = %+v, %v", tollExpense, err)
	}
	dismissed, err := car.CreateFine(ctx, domain.FineInput{Kind: domain.FineKindFine, AmountKopecks: 1000, IssuedOn: "2026-12-01"}, today)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.UpdateFine(ctx, dismissed.ID, domain.FineChanges{Status: new(domain.FineDismissed)}, today); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.PayFine(ctx, dismissed.ID, today); err == nil {
		t.Fatal("dismissed fine should not be payable")
	}
	if err := other.DeleteFine(ctx, dismissed.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car delete error = %v", err)
	}
	if err := car.DeleteFine(ctx, dismissed.ID); err != nil {
		t.Fatal(err)
	}

	imported, err := car.ImportFines(ctx, []domain.FineInput{
		{Kind: domain.FineKindFine, UIN: "IMP-1", AmountKopecks: 1200, IssuedOn: "2026-12-01"},
	}, today)
	if err != nil || imported != 1 {
		t.Fatalf("imported = %d, %v", imported, err)
	}
	imported, err = car.ImportFines(ctx, []domain.FineInput{
		{Kind: domain.FineKindFine, UIN: "IMP-1", AmountKopecks: 1200, IssuedOn: "2026-12-01"},
	}, today)
	if err != nil || imported != 0 {
		t.Fatalf("duplicate import = %d, %v", imported, err)
	}
	fines, err := car.Fines(ctx, today)
	if err != nil || len(fines) != 3 {
		t.Fatalf("fines = %+v, %v", fines, err)
	}
}

func TestTaxProfileAndEstimatedObligations(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 81004)
	saved, err := car.SaveTaxProfile(ctx, domain.TaxProfileInput{
		RegionCode: "msk", Horsepower: 184, LuxuryCoeff: new(1.0), OwnershipMonths: new(12), KBMClass: new(13),
	})
	if err != nil {
		t.Fatal(err)
	}
	if saved.RegionCode != "moscow" || saved.RegionLabel != "Москва" || saved.EstimatedTaxKopecks != 920000 ||
		saved.MonthlyTaxKopecks != 76667 || saved.KBMMultiplier != 0.46 || saved.UpdatedAt == "" {
		t.Fatalf("saved profile = %+v", saved)
	}
	loaded, found, err := car.TaxProfile(ctx)
	if err != nil || !found || loaded.EstimatedTaxKopecks != saved.EstimatedTaxKopecks || loaded.RegionCode != "moscow" {
		t.Fatalf("loaded profile = %+v found=%v err=%v", loaded, found, err)
	}
	updated, err := car.SaveTaxProfile(ctx, domain.TaxProfileInput{
		RegionCode: "kazan", Horsepower: 249, LuxuryCoeff: new(3.0), OwnershipMonths: new(6), KBMClass: new(3),
	})
	if err != nil {
		t.Fatal(err)
	}
	if updated.RegionCode != "kazan" || updated.EstimatedTaxKopecks != 2801250 || updated.KBMMultiplier != 1.17 {
		t.Fatalf("updated profile = %+v", updated)
	}

	forecast, err := car.ForecastAt(ctx, "2027-11-15")
	if err != nil {
		t.Fatal(err)
	}
	if len(forecast.Entries) != 1 || forecast.Entries[0].Source != "estimated" ||
		forecast.Entries[0].Date != "2027-12-01" || forecast.TotalKopecks.String() != "2801250" {
		t.Fatalf("forecast = %+v", forecast)
	}
	tx, err := db.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	plan, err := queryMonthlyPlan(ctx, tx, car.scope.CarID, "2027-11-15")
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Items) != 1 || !plan.Items[0].Estimated || plan.KnownKopecks.String() != "2801250" {
		t.Fatalf("monthly plan = %+v", plan)
	}

	migrationExec(t, db, `INSERT INTO maintenance_items (car_id, kind, title, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'document', 'Транспортный налог', '2027-12-01', 14, 1000, '', '')`, car.scope.CarID)
	forecast, err = car.ForecastAt(ctx, "2027-11-15")
	if err != nil {
		t.Fatal(err)
	}
	for _, entry := range forecast.Entries {
		if entry.Source == "estimated" {
			t.Fatalf("manual tax schedule should suppress estimate: %+v", forecast.Entries)
		}
	}
	tx, err = db.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	plan, err = queryMonthlyPlan(ctx, tx, car.scope.CarID, "2027-11-15")
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Items) != 1 || !plan.Items[0].Estimated || plan.KnownKopecks.String() != "2801250" {
		t.Fatalf("monthly plan should keep estimate for omitted tax document: %+v", plan)
	}
}

func TestTaxEstimateSkipsNonRUBLedger(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 81006)
	migrationExec(t, db, "UPDATE cars SET currency = 'EUR' WHERE id = ?", car.scope.CarID)
	if _, err := car.SaveTaxProfile(ctx, domain.TaxProfileInput{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: new(1.0),
		OwnershipMonths: new(12), KBMClass: new(3),
	}); err != nil {
		t.Fatal(err)
	}
	forecast, err := car.ForecastAt(ctx, "2027-11-15")
	if err != nil {
		t.Fatal(err)
	}
	if len(forecast.Entries) != 0 || forecast.TotalKopecks.Sign() != 0 {
		t.Fatalf("EUR forecast got RUB tax estimate: %+v", forecast)
	}
	tx, err := db.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		t.Fatal(err)
	}
	plan, err := queryMonthlyPlan(ctx, tx, car.scope.CarID, "2027-11-15")
	tx.Rollback()
	if err != nil {
		t.Fatal(err)
	}
	if len(plan.Items) != 0 || plan.KnownKopecks.Sign() != 0 {
		t.Fatalf("EUR monthly plan got RUB tax estimate: %+v", plan)
	}
}

func TestQueryEstimatedObligationsNoProfile(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 81005)
	forecast, err := car.ForecastAt(ctx, "2027-11-15")
	if err != nil || len(forecast.Entries) != 0 {
		t.Fatalf("forecast without profile = %+v, %v", forecast, err)
	}
	if _, found, err := car.TaxProfile(ctx); err != nil || found {
		t.Fatalf("profile without data found=%v err=%v", found, err)
	}
}
