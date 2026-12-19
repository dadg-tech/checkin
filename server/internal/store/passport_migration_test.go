package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func TestPassportDetailsMigrationPreservesLegacyData(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 78)
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `UPDATE cars SET vin = '1HGCM82650A000000', plate = 'А 418 МР 777' WHERE id = ?`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO car_passport_items(car_id, position, key, value)
		VALUES (?, 0, 'Масло', '5W-30')`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 79); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	legacy, err := db.ForCar(car.scope).CarPassport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if legacy.VIN != "1HGCM82650A000000" || legacy.Plate != "А 418 МР 777" || legacy.Engine != "" ||
		legacy.Ownership.PurchasePriceKopecks != nil || legacy.Ownership.InitialOdometerKm != nil ||
		legacy.InsurancePolicies == nil || len(legacy.InsurancePolicies) != 0 ||
		legacy.Items == nil || len(legacy.Items) != 1 || legacy.Items[0].Value != "5W-30" {
		t.Fatalf("legacy passport after upgrade = %+v, err = %v", legacy, err)
	}
	price := domain.Kopecks(250000000)
	initial := int64(12345)
	if err := db.ForCar(car.scope).SaveCarPassportDocument(ctx, domain.CarPassport{
		VIN: legacy.VIN, Items: legacy.Items,
	}, domain.CarPassportDetailsChanges{Engine: new("B48"), Color: new("Синий"), Plate: new("В001ВВ77")},
		&domain.CarOwnership{PurchaseDate: "2024-03-01", PurchasePriceKopecks: &price, InitialOdometerKm: &initial, ReceivedDate: "2024-03-02"}, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ForCar(car.scope).CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Страховая", PolicyNumber: "001", Kind: domain.InsuranceOSAGO, StartDate: "2025-01-01", EndDate: "2026-01-01",
	}); err != nil {
		t.Fatal(err)
	}
	checkNew := func() {
		t.Helper()
		got, err := db.ForCar(car.scope).CarPassport(ctx)
		if err != nil || got.Engine != "B48" || got.Color != "Синий" || got.Plate != "В001ВВ77" ||
			got.Ownership.PurchasePriceKopecks == nil || *got.Ownership.PurchasePriceKopecks != price ||
			len(got.InsurancePolicies) != 1 || got.InsurancePolicies[0].PolicyNumber != "001" || len(got.Items) != 1 {
			t.Fatalf("structured passport after migration = %+v, err = %v", got, err)
		}
	}
	checkNew()
	if _, err := provider.DownTo(ctx, 78); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	var vin, plate string
	if err := db.DB.QueryRowContext(ctx, `SELECT vin, plate FROM cars WHERE id = ?`, car.scope.CarID).Scan(&vin, &plate); err != nil {
		t.Fatal(err)
	}
	if vin != "1HGCM82650A000000" || plate != "В001ВВ77" {
		t.Fatalf("legacy car fields after rollback = %q, %q", vin, plate)
	}
	if count := migrationValue[int](t, db, `SELECT count(*) FROM car_passport_items WHERE car_id = ?`, car.scope.CarID); count != 1 {
		t.Fatalf("passport rows after rollback = %d", count)
	}
	if _, err := provider.UpTo(ctx, 79); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	restored, err := db.ForCar(car.scope).CarPassport(ctx)
	if err != nil || restored.VIN != "1HGCM82650A000000" || restored.Engine != "" ||
		len(restored.InsurancePolicies) != 0 || len(restored.Items) != 1 {
		t.Fatalf("re-upgraded passport = %+v, err = %v", restored, err)
	}
}
