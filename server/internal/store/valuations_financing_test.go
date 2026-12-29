package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestValuationsAndFinancingMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 128)
	if _, err := provider.DownTo(ctx, 128); err != nil {
		t.Fatalf("down to 128: %v", err)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM car_valuations`).Scan(&count); err == nil {
		t.Fatal("car_valuations exists before migration 130")
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM car_financing`).Scan(&count); err == nil {
		t.Fatal("car_financing exists before migration 130")
	}
	car := migrationCar(t, db, 101)
	if _, err := provider.UpTo(ctx, 130); err != nil {
		t.Fatalf("up to 130: %v", err)
	}
	assertMigrationForeignKeys(t, db)
	valuation, err := car.SaveValuation(ctx, domain.ValuationInput{
		ValuedOn: "2026-01-15", AmountKopecks: 2_500_000, Source: domain.ValuationMarket, Note: "рынок",
	})
	if err != nil || valuation.ID == 0 {
		t.Fatalf("save valuation after up: %+v, %v", valuation, err)
	}
	financing, err := car.SaveFinancing(ctx, domain.FinancingInput{
		Kind: domain.FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: domain.ScheduleAnnuity,
		ExtraPayments: []domain.FinancingExtraPayment{{Month: 2, AmountKopecks: 50_000}},
	})
	if err != nil || financing.ExtraPayments == nil || len(financing.ExtraPayments) != 1 {
		t.Fatalf("save financing after up: %+v, %v", financing, err)
	}
	if _, err := provider.DownTo(ctx, 128); err != nil {
		t.Fatalf("down after use: %v", err)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM car_valuations`).Scan(&count); err == nil {
		t.Fatal("car_valuations survived down migration")
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM car_financing`).Scan(&count); err == nil {
		t.Fatal("car_financing survived down migration")
	}
	if _, err := provider.UpTo(ctx, 130); err != nil {
		t.Fatalf("re-up to 130: %v", err)
	}
	assertMigrationForeignKeys(t, db)
	restored, err := car.CarValuations(ctx)
	if err != nil || restored.Items == nil || len(restored.Items) != 0 {
		t.Fatalf("valuations after re-up = %+v, %v", restored, err)
	}
	if fin, err := car.Financing(ctx); err != nil || fin != nil {
		t.Fatalf("financing after re-up = %+v, %v", fin, err)
	}
	// Cascade cleanup under the new foreign keys.
	migrationExec(t, db, `INSERT INTO car_valuations (car_id, valued_on, amount_kopecks, source, note, created_at)
		VALUES (?, '2026-01-16', 1000, 'manual', '', '')`, car.scope.CarID)
	migrationExec(t, db, `DELETE FROM cars WHERE id = ?`, car.scope.CarID)
	if left := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_valuations`); left != 0 {
		t.Fatalf("valuations left after car delete = %d", left)
	}
}

func TestValuationsStoreCrudSummaryAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 101)
	second := provisionTestCar(t, db, 202)

	price := domain.Kopecks(300_000_000)
	initial := int64(50_000)
	if err := first.SaveOwnershipDetails(ctx, domain.CarOwnership{
		PurchaseDate: "2024-01-01", PurchasePriceKopecks: &price, InitialOdometerKm: &initial,
	}); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `UPDATE cars SET odometer_km = 90000 WHERE id = ?`, first.scope.CarID)
	migrationExec(t, db, `INSERT INTO expenses (id, car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (501, ?1, '2025-06-01', 'service', 150000, '', '') `, first.scope.CarID)
	migrationExec(t, db, `INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, refund_of_expense_id, created_at, updated_at)
		VALUES (?, '2025-06-02', 'service', 50000, 501, '', '')`, first.scope.CarID)

	initialState, err := first.CarValuations(ctx)
	if err != nil || initialState.Items == nil || len(initialState.Items) != 0 ||
		initialState.Summary.OperatingCostsKopecks != 100_000 ||
		initialState.Summary.TcoWithoutDepreciationKopecks != 100_000 ||
		initialState.Summary.DepreciationKopecks != nil {
		t.Fatalf("initial valuations = %+v, %v", initialState, err)
	}

	older, err := first.SaveValuation(ctx, domain.ValuationInput{
		ValuedOn: "2025-01-01", AmountKopecks: 260_000_000, Source: domain.ValuationMarket,
	})
	if err != nil || older.ID == 0 || older.CreatedAt == "" || older.Source != domain.ValuationMarket {
		t.Fatalf("older valuation = %+v, %v", older, err)
	}
	newer, err := first.SaveValuation(ctx, domain.ValuationInput{
		ValuedOn: "2026-01-01", AmountKopecks: 240_000_000, Source: domain.ValuationManual, Note: "  оценка  ",
	})
	if err != nil || newer.Source != domain.ValuationManual || newer.Note != "оценка" {
		t.Fatalf("newer valuation = %+v, %v", newer, err)
	}
	other, err := second.SaveValuation(ctx, domain.ValuationInput{
		ValuedOn: "2026-02-01", AmountKopecks: 999_000, Source: domain.ValuationManual,
	})
	if err != nil {
		t.Fatal(err)
	}

	if err := first.DeleteValuation(ctx, other.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete foreign valuation = %v", err)
	}
	if err := second.DeleteValuation(ctx, newer.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete cross-car valuation = %v", err)
	}
	secondState, err := second.CarValuations(ctx)
	if err != nil || len(secondState.Items) != 1 || secondState.Items[0].ID != other.ID {
		t.Fatalf("second car valuations = %+v, %v", secondState, err)
	}

	state, err := first.CarValuations(ctx)
	if err != nil || len(state.Items) != 2 || state.Items[0].ID != newer.ID || state.Items[1].ID != older.ID {
		t.Fatalf("first car valuations = %+v, %v", state, err)
	}
	summary := state.Summary
	if summary.PurchasePriceKopecks == nil || *summary.PurchasePriceKopecks != 300_000_000 ||
		summary.LatestValuedOn == nil || *summary.LatestValuedOn != "2026-01-01" ||
		summary.DepreciationKopecks == nil || *summary.DepreciationKopecks != 60_000_000 ||
		summary.OwnershipDays != 731 || summary.OwnedDistanceKm != 40_000 ||
		summary.AnnualizedDepreciationKopecks == nil || *summary.AnnualizedDepreciationKopecks != 29_958_960 ||
		summary.DepreciationPerKmKopecks == nil || *summary.DepreciationPerKmKopecks != 1500 ||
		summary.TcoWithDepreciationKopecks == nil || *summary.TcoWithDepreciationKopecks != 60_100_000 {
		t.Fatalf("depreciation summary = %+v", summary)
	}

	if err := first.DeleteValuation(ctx, newer.ID); err != nil {
		t.Fatal(err)
	}
	if err := first.DeleteValuation(ctx, newer.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("repeat delete = %v", err)
	}
	afterDelete, err := first.CarValuations(ctx)
	if err != nil || len(afterDelete.Items) != 1 || afterDelete.Items[0].ID != older.ID ||
		afterDelete.Summary.LatestValuedOn == nil || *afterDelete.Summary.LatestValuedOn != "2025-01-01" {
		t.Fatalf("valuations after delete = %+v, %v", afterDelete, err)
	}

	if _, err := first.SaveValuation(ctx, domain.ValuationInput{ValuedOn: "2026-01-01", AmountKopecks: 0}); err == nil {
		t.Fatal("saved zero valuation")
	}
	if err := db.ArchiveCar(ctx, first.scope.UserID, first.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := first.SaveValuation(ctx, domain.ValuationInput{ValuedOn: "2026-01-02", AmountKopecks: 1000}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("save on archived car = %v", err)
	}
	if err := first.DeleteValuation(ctx, older.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete on archived car = %v", err)
	}
}

func TestFinancingStoreRoundTripUpsertAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 101)
	second := provisionTestCar(t, db, 202)

	if fin, err := first.Financing(ctx); err != nil || fin != nil {
		t.Fatalf("initial financing = %+v, %v", fin, err)
	}
	input := domain.FinancingInput{
		Kind: domain.FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: domain.ScheduleAnnuity,
		ExtraPayments: []domain.FinancingExtraPayment{{Month: 3, AmountKopecks: 50_000, Recurring: true}},
	}
	saved, err := first.SaveFinancing(ctx, input)
	if err != nil || saved.UpdatedAt == "" || len(saved.ExtraPayments) != 1 || !saved.ExtraPayments[0].Recurring {
		t.Fatalf("save financing = %+v, %v", saved, err)
	}
	got, err := first.Financing(ctx)
	if err != nil || got == nil || got.PrincipalKopecks != input.PrincipalKopecks ||
		got.AnnualRateBps != input.AnnualRateBps || got.TermMonths != input.TermMonths ||
		got.StartDate != input.StartDate || got.ScheduleType != input.ScheduleType ||
		len(got.ExtraPayments) != 1 || got.ExtraPayments[0].Month != 3 ||
		got.ExtraPayments[0].AmountKopecks != 50_000 || !got.ExtraPayments[0].Recurring {
		t.Fatalf("read financing = %+v, %v", got, err)
	}
	if otherFin, err := second.Financing(ctx); err != nil || otherFin != nil {
		t.Fatalf("second car financing = %+v, %v", otherFin, err)
	}

	updated := input
	updated.Kind = domain.FinancingLease
	updated.ScheduleType = domain.ScheduleDifferentiated
	updated.ExtraPayments = nil
	updatedSaved, err := first.SaveFinancing(ctx, updated)
	if err != nil || len(updatedSaved.ExtraPayments) != 0 {
		t.Fatalf("update financing = %+v, %v", updatedSaved, err)
	}
	got, err = first.Financing(ctx)
	if err != nil || got == nil || got.Kind != domain.FinancingLease ||
		got.ScheduleType != domain.ScheduleDifferentiated || got.ExtraPayments == nil || len(got.ExtraPayments) != 0 {
		t.Fatalf("updated financing = %+v, %v", got, err)
	}

	if _, err := second.SaveFinancing(ctx, input); err != nil {
		t.Fatal(err)
	}
	if err := first.DeleteFinancing(ctx); err != nil {
		t.Fatal(err)
	}
	if got, err := first.Financing(ctx); err != nil || got != nil {
		t.Fatalf("financing after delete = %+v, %v", got, err)
	}
	if got, err := second.Financing(ctx); err != nil || got == nil || got.PrincipalKopecks != input.PrincipalKopecks {
		t.Fatalf("second financing after first delete = %+v, %v", got, err)
	}
	if err := first.DeleteFinancing(ctx); err != nil {
		t.Fatalf("idempotent delete = %v", err)
	}
	if _, err := first.SaveFinancing(ctx, domain.FinancingInput{}); err == nil {
		t.Fatal("saved invalid financing")
	}
	if err := db.ArchiveCar(ctx, first.scope.UserID, first.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := first.SaveFinancing(ctx, input); !errors.Is(err, ErrNotFound) {
		t.Fatalf("save on archived car = %v", err)
	}
	if err := first.DeleteFinancing(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("delete on archived car = %v", err)
	}
}
