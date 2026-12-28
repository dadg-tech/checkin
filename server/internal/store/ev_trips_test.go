package store

import (
	"testing"

	"checkin/server/internal/domain"
)

func newPtr[T any](v T) *T { return &v }

func TestMigration133TripPurposeAndEVColumnsUpDown(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 133)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 132); err != nil {
		t.Fatalf("down to 132: %v", err)
	}
	for _, query := range []string{
		"SELECT purpose FROM trips LIMIT 1",
		"SELECT source FROM trips LIMIT 1",
		"SELECT powertrain FROM cars LIMIT 1",
		"SELECT battery_capacity_kwh FROM cars LIMIT 1",
		"SELECT energy_wh FROM expenses LIMIT 1",
		"SELECT charging_type FROM expenses LIMIT 1",
		"SELECT battery_soh_pct FROM expenses LIMIT 1",
	} {
		if _, err := db.DB.ExecContext(ctx, query); err == nil {
			t.Fatalf("column query unexpectedly succeeded before up: %s", query)
		}
	}
	car := migrationCar(t, db, 701)
	legacyTrip := migrationValue[int64](t, db, `INSERT INTO trips
		(car_id, name, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
		VALUES (?, 'Старая', '2026-01-01T10:00:00Z', 100, 0, ?, 'legacy')
		RETURNING id`, car.scope.CarID, car.scope.UserID)
	legacyExpense := migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2026-01-01', 'fuel', 4200, '', '') RETURNING id`, car.scope.CarID)
	if _, err := provider.UpTo(ctx, 133); err != nil {
		t.Fatalf("up to 133: %v", err)
	}
	if purpose := migrationValue[string](t, db, "SELECT purpose FROM trips WHERE id = ?", legacyTrip); purpose != "personal" {
		t.Fatalf("legacy trip purpose = %q", purpose)
	}
	if source := migrationValue[string](t, db, "SELECT source FROM trips WHERE id = ?", legacyTrip); source != "manual" {
		t.Fatalf("legacy trip source = %q", source)
	}
	if powertrain := migrationValue[string](t, db, "SELECT powertrain FROM cars WHERE id = ?", car.scope.CarID); powertrain != "ice" {
		t.Fatalf("legacy car powertrain = %q", powertrain)
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM cars WHERE id = ? AND battery_capacity_kwh IS NULL", car.scope.CarID); n != 1 {
		t.Fatal("legacy car battery capacity must stay null")
	}
	if n := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE id = ? AND energy_wh IS NULL AND charging_type IS NULL AND battery_soh_pct IS NULL", legacyExpense); n != 1 {
		t.Fatal("legacy expense EV fields must stay null")
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE trips SET purpose = 'commute' WHERE id = ?", legacyTrip); err == nil {
		t.Fatal("schema accepted invalid trip purpose")
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE expenses SET charging_type = 'solar' WHERE id = ?", legacyExpense); err == nil {
		t.Fatal("schema accepted invalid charging type")
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE expenses SET battery_soh_pct = 101 WHERE id = ?", legacyExpense); err == nil {
		t.Fatal("schema accepted out-of-range battery health")
	}
	if _, err := provider.DownTo(ctx, 132); err != nil {
		t.Fatalf("down after use: %v", err)
	}
	if amount := migrationValue[domain.Kopecks](t, db, "SELECT amount_kopecks FROM expenses WHERE id = ?", legacyExpense); amount != 4200 {
		t.Fatalf("expense amount after rollback = %d", amount)
	}
	assertMigrationForeignKeys(t, db)
}

func TestAutoTripLifecyclePurposeReportAndEVSummary(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	started, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000})
	if err != nil || !created || started.Purpose != domain.TripPurposePersonal || started.Source != domain.TripSourceAuto {
		t.Fatalf("auto start = %+v, created=%v, err=%v", started, created, err)
	}
	again, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1200})
	if err != nil || created || again.ID != started.ID || again.StartOdometerKm != 1000 {
		t.Fatalf("auto start retry = %+v, created=%v, err=%v", again, created, err)
	}
	charging := domain.Expense{
		Date: domain.Today(), Category: domain.Fuel, Amount: 25000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1000)), EnergyWh: newPtr(int64(10000)),
		ChargingType: newPtr(domain.ChargingHomeNight), BatterySoHPct: newPtr(88.0),
	}
	savedCharging, _, err := car.CreateExpenseWithTemplate(ctx, charging, "", nil)
	if err != nil || savedCharging.EnergyWh == nil || *savedCharging.EnergyWh != 10000 ||
		savedCharging.ChargingType == nil || *savedCharging.ChargingType != domain.ChargingHomeNight ||
		savedCharging.BatterySoHPct == nil || *savedCharging.BatterySoHPct != 88 {
		t.Fatalf("charging expense = %+v, %v", savedCharging, err)
	}
	if _, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: domain.Today(), Category: domain.Fuel, Amount: 30000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1050)), EnergyWh: newPtr(int64(5000)),
		ChargingType: newPtr(domain.ChargingDCFast),
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: domain.Today(), Category: domain.Fuel, Amount: 50000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1100)),
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	updated, err := car.UpdateTrip(ctx, started.ID, TripUpdateInput{Purpose: newPtr(domain.TripPurposeBusiness)})
	if err != nil || updated.Purpose != domain.TripPurposeBusiness {
		t.Fatalf("updated trip = %+v, %v", updated, err)
	}
	finished, err := car.AutoFinishTrip(ctx, 1100, nil)
	if err != nil || finished.EndOdometerKm == nil || *finished.EndOdometerKm != 1100 || finished.DistanceKm != 100 {
		t.Fatalf("auto finish = %+v, %v", finished, err)
	}
	closed, err := car.AutoFinishTrip(ctx, 1100, nil)
	if err != nil || closed.ID != finished.ID || closed.DistanceKm != 100 {
		t.Fatalf("auto finish retry = %+v, %v", closed, err)
	}
	report, err := car.TripReport(ctx, domain.TripPurposeBusiness, domain.Today(), domain.Today())
	if err != nil || report.TripCount != 1 || report.TotalKm != 100 || report.EnergyKwh != 15 ||
		report.FuelCostKopecks.Int64() != 50000 || report.EnergyCostKopecks.Int64() != 55000 ||
		report.TotalCostKopecks.Int64() != 105000 {
		t.Fatalf("business report = %+v, %v", report, err)
	}
	personal, err := car.TripReport(ctx, domain.TripPurposePersonal, domain.Today(), domain.Today())
	if err != nil || personal.TripCount != 0 || personal.TotalKm != 0 {
		t.Fatalf("personal report = %+v, %v", personal, err)
	}
	battery := 60.0
	if _, err = car.UpdateCarWithLights(ctx, nil, nil, func(c *domain.Car) error {
		c.Powertrain = domain.PowertrainEV
		c.BatteryCapacityKwh = &battery
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	summary, err := car.EVSummary(ctx, "", "")
	if err != nil || summary.Powertrain != domain.PowertrainEV || summary.BatteryCapacityKwh == nil ||
		*summary.BatteryCapacityKwh != 60 || summary.TotalEnergyWh != 15000 || summary.AverageKwhPer100Km == nil ||
		*summary.AverageKwhPer100Km != 15 || summary.LatestBatterySoHPct == nil || *summary.LatestBatterySoHPct != 88 ||
		summary.ElectricCostPerKmKopecks == nil || *summary.ElectricCostPerKmKopecks != 550 ||
		summary.FuelCostPerKmKopecks == nil || *summary.FuelCostPerKmKopecks != 500 {
		t.Fatalf("ev summary = %+v, %v", summary, err)
	}
	// Legacy update clears explicit EV values and keeps fields omitted for ICE.
	cleared, err := car.UpdateExpense(ctx, savedCharging.ID, func(e *domain.Expense) error {
		e.EnergyWh = nil
		e.ChargingType = nil
		e.BatterySoHPct = nil
		return nil
	})
	if err != nil || cleared.EnergyWh != nil || cleared.ChargingType != nil || cleared.BatterySoHPct != nil {
		t.Fatalf("cleared EV expense = %+v, %v", cleared, err)
	}
}
