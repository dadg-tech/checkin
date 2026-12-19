package store

import "testing"

func TestTirePurchaseMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 42)
	car := migrationCar(t, db, 101)
	migrationExec(t, db, `UPDATE tire_sets SET model = 'Pilot', purchase_date = '2025-03-01' WHERE season = 'summer';
		INSERT INTO tire_changeovers (car_id, season, date, odometer_km) VALUES (?, 'summer', '2025-03-01', 21000)`,
		car.scope.CarID)
	if _, err := provider.UpTo(ctx, 43); err != nil {
		t.Fatal(err)
	}
	checkSet := func() {
		t.Helper()
		if set := migrationValue[string](t, db, `SELECT model || ':' || purchase_date FROM tire_sets
			WHERE car_id = ? AND season = 'summer' AND purchase_expense_id IS NULL AND lifespan_km IS NULL`,
			car.scope.CarID); set != "Pilot:2025-03-01" {
			t.Fatalf("unexpected tire set after migration: %q", set)
		}
	}
	checkSet()
	expenseID := migrationValue[int64](t, db, `INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2025-03-01', 'other', 2500000, '', '') RETURNING id`, car.scope.CarID)
	migrationExec(t, db, `UPDATE tire_sets SET purchase_expense_id = ?, lifespan_km = 40000
		WHERE car_id = ? AND season = 'summer'`, expenseID, car.scope.CarID)
	if _, err := provider.DownTo(ctx, 42); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if got := migrationValue[string](t, db, `SELECT model || ':' || odometer_km
		FROM tire_sets JOIN tire_changeovers USING (car_id, season)`); got != "Pilot:21000" {
		t.Fatalf("tire data after downgrade: %s", got)
	}
	if _, err := provider.UpTo(ctx, 43); err != nil {
		t.Fatal(err)
	}
	checkSet()
	if amount := migrationValue[int64](t, db, "SELECT amount_kopecks FROM expenses WHERE id = ?", expenseID); amount != 2500000 {
		t.Fatalf("re-upgraded purchase amount = %d", amount)
	}
	assertMigrationForeignKeys(t, db)
}
