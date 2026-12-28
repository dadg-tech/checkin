package store

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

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

func TestTireMileageAndTreadMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 131)
	if _, err := provider.DownTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 99001)
	migrationExec(t, db, "UPDATE tire_sets SET tracked_km = 1200, last_odometer_km = 22100, last_rotation_km = 20000, last_rotation_tracked_km = 1200 WHERE car_id = ? AND season = 'summer'", car.scope.CarID)
	migrationExec(t, db, "INSERT INTO tire_tread_logs (car_id, tire_set_id, measured_on, fl_mm_tenths, fr_mm_tenths, rl_mm_tenths, rr_mm_tenths, odometer_km, note, created_at) VALUES (?, 'summer', '2026-05-01', 45, 44, 46, 43, 22100, 'check', '2026-05-01')", car.scope.CarID)
	assertMigrationForeignKeys(t, db)
	if got := migrationValue[int64](t, db, "SELECT rotation_interval_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); got != 10000 {
		t.Fatalf("default rotation interval = %d", got)
	}
	if _, err := provider.DownTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM tire_tread_logs LIMIT 1"); err == nil {
		t.Fatal("tire_tread_logs survived down migration")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT tracked_km FROM tire_sets LIMIT 1"); err == nil {
		t.Fatal("tracked_km column survived down migration")
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT last_rotation_tracked_km FROM tire_sets LIMIT 1"); err == nil {
		t.Fatal("last_rotation_tracked_km column survived down migration")
	}
	if _, err := provider.UpTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestTireMileageTreadRotationAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99002)
	other := migrationCar(t, db, 99003)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 10000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 10000}); err != nil {
		t.Fatal(err)
	}
	tires, err := car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	summer := tireSetForTest(t, tires, domain.SummerTires)
	if summer.AccruedKm != 0 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 10000 {
		t.Fatalf("initial set = %+v", summer)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 13500 WHERE id = ?", car.scope.CarID)
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer = tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 3500 || *summer.LastOdometerKm != 13500 {
		t.Fatalf("accrued set = %+v", summer)
	}
	if tracked := migrationValue[int64](t, db, "SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); tracked != 0 {
		t.Fatalf("read-only GET persisted tracked_km = %d", tracked)
	}
	if last := migrationValue[int64](t, db, "SELECT last_odometer_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); last != 10000 {
		t.Fatalf("read-only GET persisted last_odometer_km = %d", last)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 12000 WHERE id = ?", car.scope.CarID)
	if tires, err = car.Tires(ctx); err != nil {
		t.Fatal(err)
	}
	if summer = tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 2000 || *summer.LastOdometerKm != 12000 {
		t.Fatalf("rollback effective accrued = %+v", summer)
	}
	// Switching seasons accrues the outgoing set up to the changeover reading.
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.WinterTires, Date: "2026-10-01", OdometerKm: 14000}); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer = tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 4000 {
		t.Fatalf("switch accrued = %+v", summer)
	}
	winter := tireSetForTest(t, tires, domain.WinterTires)
	if winter.LastOdometerKm == nil || *winter.LastOdometerKm != 14000 {
		t.Fatalf("winter baseline = %+v", winter)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 15500 WHERE id = ?", car.scope.CarID)
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if winter = tireSetForTest(t, tires, domain.WinterTires); winter.AccruedKm != 1500 {
		t.Fatalf("winter accrued = %+v", winter)
	}

	// Rotating the parked summer set must not accrue the car's odometer delta to it.
	if err := car.RotateTires(ctx, domain.SummerTires); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer = tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 4000 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 14000 {
		t.Fatalf("parked rotation changed summer = %+v", summer)
	}
	if summer.LastRotationKm == nil || *summer.LastRotationKm != 15500 || summer.LastRotationTrackedKm == nil || *summer.LastRotationTrackedKm != 4000 {
		t.Fatalf("parked rotation markers = %+v", summer)
	}

	// Tread logs and thresholds.
	log, err := car.CreateTreadLog(ctx, domain.TireTreadLogInput{
		Season: domain.WinterTires, MeasuredOn: "2026-10-15", FLMmTenths: tireTreadPtr(45), FRMmTenths: tireTreadPtr(50), RLMmTenths: tireTreadPtr(48), RRMmTenths: tireTreadPtr(47),
		OdometerKm: 15500, Note: " measured ",
	})
	if err != nil || log.ID == 0 || log.Note != "measured" {
		t.Fatalf("create tread log = %+v, %v", log, err)
	}
	if _, err := car.CreateTreadLog(ctx, domain.TireTreadLogInput{
		Season: domain.SummerTires, MeasuredOn: "2026-10-16", FLMmTenths: tireTreadPtr(29), FRMmTenths: tireTreadPtr(50), RLMmTenths: tireTreadPtr(50), RRMmTenths: tireTreadPtr(50),
		OdometerKm: 15600,
	}); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if winter = tireSetForTest(t, tires, domain.WinterTires); winter.MinTreadTenths == nil || *winter.MinTreadTenths != 45 || winter.TreadWarning {
		t.Fatalf("winter tread = %+v", winter)
	}
	if summer = tireSetForTest(t, tires, domain.SummerTires); summer.MinTreadTenths == nil || *summer.MinTreadTenths != 29 || !summer.TreadWarning {
		t.Fatalf("summer tread = %+v", summer)
	}

	// Rotation is recorded at the current odometer and resets the countdown.
	if err := car.RotateTires(ctx, ""); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if winter = tireSetForTest(t, tires, domain.WinterTires); winter.RotationDue || winter.LastRotationKm == nil || *winter.LastRotationKm != 15500 {
		t.Fatalf("rotated winter = %+v", winter)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 25600 WHERE id = ?", car.scope.CarID)
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if winter = tireSetForTest(t, tires, domain.WinterTires); !winter.RotationDue || winter.RotationKmRemaining != 0 || winter.AccruedKm != 11600 {
		t.Fatalf("due winter = %+v", winter)
	}

	// Cross-car isolation.
	if err := other.DeleteTreadLog(ctx, log.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car delete = %v", err)
	}
	otherTires, err := other.Tires(ctx)
	if err != nil || len(otherTires.TreadLogs) != 0 || len(otherTires.Changeovers) != 0 {
		t.Fatalf("other car tires = %+v, %v", otherTires, err)
	}
	if err := car.DeleteTreadLog(ctx, log.ID); err != nil {
		t.Fatal(err)
	}
	if err := car.DeleteTreadLog(ctx, log.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("repeat delete = %v", err)
	}
}

func tireSetForTest(t *testing.T, tires domain.Tires, season domain.TireSeason) domain.TireSet {
	t.Helper()
	for _, set := range tires.Sets {
		if set.Season == season {
			return set
		}
	}
	t.Fatalf("missing %s set in %+v", season, tires.Sets)
	return domain.TireSet{}
}

func tireTreadPtr(value int) *int { return &value }

func TestTireSameSeasonChangeoverPreservesMileage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99004)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 10000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 10000}); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 15000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-05-01", OdometerKm: 15000}); err != nil {
		t.Fatal(err)
	}
	tires, err := car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	summer := tireSetForTest(t, tires, domain.SummerTires)
	if summer.AccruedKm != 5000 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 15000 {
		t.Fatalf("same-season changeover reset mileage = %+v", summer)
	}
	if tracked := migrationValue[int64](t, db, "SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); tracked != 5000 {
		t.Fatalf("persisted same-season tracked_km = %d", tracked)
	}
}

func TestTireGetIsReadOnly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99005)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 10000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 10000}); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, "UPDATE cars SET odometer_km = 13500 WHERE id = ?", car.scope.CarID)
	db.DB.SetMaxOpenConns(1)
	t.Cleanup(func() { db.DB.SetMaxOpenConns(0) })
	if db.IsPostgres() {
		if _, err := db.DB.ExecContext(ctx, "SET default_transaction_read_only = on"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = db.DB.ExecContext(context.Background(), "SET default_transaction_read_only = off") })
	} else {
		if _, err := db.DB.ExecContext(ctx, "PRAGMA query_only=ON"); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _, _ = db.DB.ExecContext(context.Background(), "PRAGMA query_only=OFF") })
	}
	tires, err := car.Tires(ctx)
	if err != nil {
		t.Fatalf("GET-like Tires failed in read-only mode: %v", err)
	}
	summer := tireSetForTest(t, tires, domain.SummerTires)
	if summer.AccruedKm != 3500 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 13500 {
		t.Fatalf("in-memory accrual = %+v", summer)
	}
	if db.IsPostgres() {
		if _, err := db.DB.ExecContext(ctx, "SET default_transaction_read_only = off"); err != nil {
			t.Fatal(err)
		}
	} else if _, err := db.DB.ExecContext(ctx, "PRAGMA query_only=OFF"); err != nil {
		t.Fatal(err)
	}
	if tracked := migrationValue[int64](t, db, "SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); tracked != 0 {
		t.Fatalf("GET persisted tracked_km = %d", tracked)
	}
}

func TestTireResavingChangeoverDoesNotRewindMileage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 99006)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 10000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 10000}); err != nil {
		t.Fatal(err)
	}
	tires, err := car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	changeID := tires.Changeovers[0].ID
	migrationExec(t, db, "UPDATE cars SET odometer_km = 15000 WHERE id = ?", car.scope.CarID)
	if err := car.RotateTires(ctx, ""); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer := tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 5000 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 15000 {
		t.Fatalf("post-rotation set = %+v", summer)
	}
	// Re-saving the unchanged original changeover must not rewind the baseline.
	if err := car.SaveTireChangeover(ctx, changeID, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 10000}); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer := tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 5000 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 15000 {
		t.Fatalf("resaved changeover rewound mileage = %+v", summer)
	}
	if tracked := migrationValue[int64](t, db, "SELECT tracked_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); tracked != 5000 {
		t.Fatalf("persisted tracked_km after resave = %d", tracked)
	}
	// Moving the changeover forward accrues only the newly driven delta.
	migrationExec(t, db, "UPDATE cars SET odometer_km = 16000 WHERE id = ?", car.scope.CarID)
	if err := car.SaveTireChangeover(ctx, changeID, domain.TireChangeoverInput{Season: domain.SummerTires, Date: "2026-04-01", OdometerKm: 16000}); err != nil {
		t.Fatal(err)
	}
	tires, err = car.Tires(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if summer := tireSetForTest(t, tires, domain.SummerTires); summer.AccruedKm != 6000 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 16000 {
		t.Fatalf("moved changeover set = %+v", summer)
	}
}

func TestTireMileageMigrationBackfillsActiveSet(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 131)
	if _, err := provider.DownTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 99007)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 25000 WHERE id = ?", car.scope.CarID)
	migrationExec(t, db, "INSERT INTO tire_changeovers (car_id, season, date, odometer_km) VALUES (?, 'winter', '2025-11-01', 18000), (?, 'summer', '2026-04-01', 21000)", car.scope.CarID, car.scope.CarID)
	noChanges := migrationCar(t, db, 99008)
	migrationExec(t, db, "UPDATE cars SET odometer_km = 33000 WHERE id = ?", noChanges.scope.CarID)
	if _, err := provider.UpTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int64](t, db, "SELECT last_odometer_km FROM tire_sets WHERE car_id = ? AND season = 'summer'", car.scope.CarID); got != 21000 {
		t.Fatalf("active summer baseline = %d, want 21000", got)
	}
	if got := migrationValue[int](t, db, "SELECT COUNT(*) FROM tire_sets WHERE car_id = ? AND season = 'winter' AND last_odometer_km IS NOT NULL", car.scope.CarID); got != 0 {
		t.Fatalf("inactive winter baseline was backfilled: count = %d", got)
	}
	for _, season := range []string{"summer", "winter"} {
		if got := migrationValue[int64](t, db, "SELECT last_odometer_km FROM tire_sets WHERE car_id = ? AND season = ?", noChanges.scope.CarID, season); got != 33000 {
			t.Fatalf("no-changeover %s baseline = %d, want 33000", season, got)
		}
	}
	assertMigrationForeignKeys(t, db)
}
