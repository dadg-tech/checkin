package store

import (
	"errors"
	"testing"
	"time"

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

func TestAutoTripIdempotencyKeysBindToOriginalTrip(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	first, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000}, "auto-start-key")
	if err != nil || !created {
		t.Fatalf("auto start = %+v, created=%v, err=%v", first, created, err)
	}
	finished, err := car.AutoFinishTrip(ctx, 1100, nil, "auto-finish-key")
	if err != nil || finished.ID != first.ID {
		t.Fatalf("auto finish = %+v, %v", finished, err)
	}
	replayedStart, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000}, "auto-start-key")
	if err != nil || created || replayedStart.ID != first.ID {
		t.Fatalf("auto start replay = %+v, created=%v, err=%v", replayedStart, created, err)
	}
	if _, _, err = car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1001}, "auto-start-key"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed auto-start replay err = %v", err)
	}
	second, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1200}, "auto-start-key-2")
	if err != nil || !created || second.ID == first.ID {
		t.Fatalf("second auto start = %+v, created=%v, err=%v", second, created, err)
	}
	replayedFinish, err := car.AutoFinishTrip(ctx, 1100, nil, "auto-finish-key")
	if err != nil || replayedFinish.ID != first.ID || replayedFinish.EndOdometerKm == nil || *replayedFinish.EndOdometerKm != 1100 {
		t.Fatalf("auto finish replay = %+v, %v", replayedFinish, err)
	}
	active, err := car.Trips(ctx, true)
	if err != nil || len(active) != 1 || active[0].ID != second.ID {
		t.Fatalf("newer active trip was disturbed by finish replay: %+v, %v", active, err)
	}
	replayedStart, created, err = car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000}, "auto-start-key")
	if err != nil || created || replayedStart.ID != first.ID {
		t.Fatalf("auto start replay while newer trip active = %+v, created=%v, err=%v", replayedStart, created, err)
	}
}

func TestManualTripReplaySurvivesPurposeAndSourcePatch(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	input := StartTripInput{Name: "Деловая", OdometerKm: 500, Purpose: domain.TripPurposePersonal}
	started, created, err := car.StartTrip(ctx, input, "manual-patch-key")
	if err != nil || !created {
		t.Fatalf("manual start = %+v, created=%v, err=%v", started, created, err)
	}
	if _, err = car.UpdateTrip(ctx, started.ID, TripUpdateInput{
		Purpose: newPtr(domain.TripPurposeBusiness),
		Source:  newPtr(domain.TripSourceAuto),
	}); err != nil {
		t.Fatal(err)
	}
	replayed, created, err := car.StartTrip(ctx, input, "manual-patch-key")
	if err != nil || created || replayed.ID != started.ID || replayed.Purpose != domain.TripPurposeBusiness || replayed.Source != domain.TripSourceAuto {
		t.Fatalf("manual replay after patch = %+v, created=%v, err=%v", replayed, created, err)
	}
}

func TestPHEVChargingDoesNotBreakPetrolConsumption(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	first := domain.Expense{
		Date: "2026-01-01", Category: domain.Fuel, Amount: 50000,
		LitersML: newPtr(int64(10000)), OdometerKm: newPtr(int64(10000)), IsFullTank: true,
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, first, "petrol-1", nil); err != nil {
		t.Fatal(err)
	}
	charge := domain.Expense{
		Date: "2026-01-05", Category: domain.Fuel, Amount: 12000,
		OdometerKm: newPtr(int64(10500)), EnergyWh: newPtr(int64(10000)),
		ChargingType: newPtr(domain.ChargingHomeNight), IsFullTank: true,
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, charge, "phev-charge", nil); err != nil {
		t.Fatal(err)
	}
	second := domain.Expense{
		Date: "2026-01-10", Category: domain.Fuel, Amount: 250000,
		LitersML: newPtr(int64(50000)), OdometerKm: newPtr(int64(11000)), IsFullTank: true,
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, second, "petrol-2", nil); err != nil {
		t.Fatal(err)
	}
	got, err := car.Car(ctx)
	if err != nil || got.FuelStats.AvgLitersPer100Km == nil || *got.FuelStats.AvgLitersPer100Km != 5 ||
		got.FuelStats.Baseline90dLitersPer100Km == nil || *got.FuelStats.Baseline90dLitersPer100Km != 5 {
		t.Fatalf("petrol consumption broken by charging: %+v err=%v", got.FuelStats, err)
	}
	history, err := car.FuelHistory(ctx, "2026-01-01", "2026-01-31")
	if err != nil || len(history.Prices) != 2 || len(history.Consumption) != 2 ||
		history.Consumption[1].LitersPer100Km == nil || *history.Consumption[1].LitersPer100Km != 5 {
		t.Fatalf("petrol history broken by charging: %+v err=%v", history, err)
	}
}

func TestChargingRefundUsesOriginalExpenseForReportAndEVSummary(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	today := domain.Today()
	yesterday := time.Now().AddDate(0, 0, -1).Format(time.DateOnly)
	started, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000}, "")
	if err != nil || !created {
		t.Fatalf("auto start = %+v, created=%v, err=%v", started, created, err)
	}
	if _, err = car.UpdateTrip(ctx, started.ID, TripUpdateInput{Purpose: newPtr(domain.TripPurposeBusiness)}); err != nil {
		t.Fatal(err)
	}
	charging, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: yesterday, Category: domain.Fuel, Amount: 25000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1000)), EnergyWh: newPtr(int64(10000)),
		ChargingType: newPtr(domain.ChargingHomeNight),
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: today, Category: domain.Fuel, Amount: 50000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1100)),
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: today, Category: domain.Other, Amount: 10000,
		RefundOfExpenseID: newPtr(charging.ID), RefundReason: "Возврат за зарядку",
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	report, err := car.TripReport(ctx, domain.TripPurposeBusiness, today, today)
	if err != nil || report.TripCount != 1 || report.TotalKm != 100 || report.EnergyKwh != 10 ||
		report.EnergyCostKopecks.Int64() != 15000 || report.FuelCostKopecks.Int64() != 50000 ||
		report.TotalCostKopecks.Int64() != 65000 {
		t.Fatalf("business report with charging refund = %+v, %v", report, err)
	}
	summary, err := car.EVSummary(ctx, "", "")
	if err != nil || summary.TotalEnergyWh != 10000 || summary.TotalChargingKopecks != 15000 ||
		summary.TotalFuelKopecks != 50000 || summary.CostPerKwhKopecks == nil || *summary.CostPerKwhKopecks != 1500 ||
		len(summary.Tariffs) != 1 || summary.Tariffs[0].ChargingType != domain.ChargingHomeNight ||
		summary.Tariffs[0].CostKopecks != 15000 {
		t.Fatalf("ev summary with charging refund = %+v, %v", summary, err)
	}
}

func TestAutoTripLifecyclePurposeReportAndEVSummary(t *testing.T) {
	car := openMigratedStore(t)
	ctx := WithActor(t.Context(), car.scope.UserID)
	started, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1000}, "")
	if err != nil || !created || started.Purpose != domain.TripPurposePersonal || started.Source != domain.TripSourceAuto {
		t.Fatalf("auto start = %+v, created=%v, err=%v", started, created, err)
	}
	again, created, err := car.AutoStartTrip(ctx, StartTripInput{OdometerKm: 1200}, "")
	if err != nil || created || again.ID != started.ID || again.StartOdometerKm != 1000 {
		t.Fatalf("auto start retry = %+v, created=%v, err=%v", again, created, err)
	}
	today := domain.Today()
	yesterday := time.Now().AddDate(0, 0, -1).Format(time.DateOnly)
	charging := domain.Expense{
		Date: yesterday, Category: domain.Fuel, Amount: 25000, TripID: &started.ID,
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
		Date: today, Category: domain.Fuel, Amount: 30000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1050)), EnergyWh: newPtr(int64(5000)),
		ChargingType: newPtr(domain.ChargingDCFast),
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: today, Category: domain.Fuel, Amount: 50000, TripID: &started.ID,
		OdometerKm: newPtr(int64(1100)),
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	updated, err := car.UpdateTrip(ctx, started.ID, TripUpdateInput{Purpose: newPtr(domain.TripPurposeBusiness)})
	if err != nil || updated.Purpose != domain.TripPurposeBusiness {
		t.Fatalf("updated trip = %+v, %v", updated, err)
	}
	finished, err := car.AutoFinishTrip(ctx, 1100, nil, "")
	if err != nil || finished.EndOdometerKm == nil || *finished.EndOdometerKm != 1100 || finished.DistanceKm != 100 {
		t.Fatalf("auto finish = %+v, %v", finished, err)
	}
	closed, err := car.AutoFinishTrip(ctx, 1100, nil, "")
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
		*summary.AverageKwhPer100Km != 5 || summary.LatestBatterySoHPct == nil || *summary.LatestBatterySoHPct != 88 ||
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
