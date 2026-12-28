package store

import (
	"errors"
	"math/big"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestFleetTierMigrationUpDown(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 142)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 142); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 82001)
	if _, err := provider.UpTo(ctx, 143); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO fleet_profiles (user_id, enabled, base_currency, company_name, tax_id, updated_at)
		VALUES (?, 1, 'USD', 'Fleet', 'TAX-1', '')`, car.scope.UserID)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM fleet_profiles WHERE user_id = ?", car.scope.UserID); count != 1 {
		t.Fatalf("profile rows = %d", count)
	}
	assertMigrationForeignKeys(t, db)
	migrationExec(t, db, "DELETE FROM users WHERE id = ?", car.scope.UserID)
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM fleet_profiles"); count != 0 {
		t.Fatalf("profile survived user delete: %d", count)
	}
	if _, err := provider.DownTo(ctx, 142); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM fleet_profiles LIMIT 1"); err == nil {
		t.Fatal("fleet_profiles survived down migration")
	}
	if _, err := provider.UpTo(ctx, 143); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestFleetOverviewProfileAndExportIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	owner, err := db.EnsureUserWithDefaultCar(ctx, 83001, "Fleet Owner")
	if err != nil {
		t.Fatal(err)
	}
	ownerCar := migrationValue[domain.CarID](t, db, "SELECT id FROM cars WHERE user_id = ? ORDER BY id LIMIT 1", owner.ID)
	usdCar := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id, name, currency, created_at, updated_at)
		VALUES (?, 'US Car', 'USD', '', '') RETURNING id`, owner.ID)
	archivedCar := migrationValue[domain.CarID](t, db, `INSERT INTO cars (user_id, name, currency, archived_at, created_at, updated_at)
		VALUES (?, 'Archived', 'RUB', '2026-01-02', '', '') RETURNING id`, owner.ID)
	other, err := db.EnsureUserWithDefaultCar(ctx, 83002, "Other Owner")
	if err != nil {
		t.Fatal(err)
	}
	otherCar := migrationValue[domain.CarID](t, db, "SELECT id FROM cars WHERE user_id = ? ORDER BY id LIMIT 1", other.ID)

	profile, err := db.FleetProfile(ctx, owner.ID)
	if err != nil || profile.Enabled || profile.BaseCurrency != "RUB" || profile.UpdatedAt != "" {
		t.Fatalf("default profile = %+v, %v", profile, err)
	}
	saved, err := db.SaveFleetProfile(ctx, owner.ID, domain.FleetProfileInput{
		Enabled: true, BaseCurrency: " usd ", CompanyName: "  Fleet LLC  ", TaxID: "  TAX-42  ",
	})
	if err != nil || !saved.Enabled || saved.BaseCurrency != "USD" || saved.CompanyName != "Fleet LLC" ||
		saved.TaxID != "TAX-42" || saved.UpdatedAt == "" {
		t.Fatalf("saved profile = %+v, %v", saved, err)
	}
	if _, err := db.SaveFleetProfile(ctx, owner.ID, domain.FleetProfileInput{BaseCurrency: "XXX"}); err == nil {
		t.Fatal("invalid profile currency accepted")
	}
	reloaded, err := db.FleetProfile(ctx, owner.ID)
	if err != nil || reloaded != saved {
		t.Fatalf("reloaded profile = %+v, %v", reloaded, err)
	}
	if stored := migrationValue[int](t, db, "SELECT enabled FROM fleet_profiles WHERE user_id = ?", owner.ID); stored != 1 {
		t.Fatalf("stored enabled = %d, want integer 1", stored)
	}

	migrationExec(t, db, `INSERT INTO maintenance_items
		(car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Oil', '', '2026-12-10', 14, 1000, '', ''),
		       (?, 'document', 'STS', '', '2026-12-25', 14, 0, '', '')`, ownerCar, ownerCar)
	migrationExec(t, db, `INSERT INTO insurance_policies
		(car_id, company, policy_number, kind, start_date, end_date, created_at, updated_at)
		VALUES (?, 'Alpha', 'OSAGO-1', 'osago', '2025-01-01', '2026-12-15', '', ''),
		       (?, 'Beta', 'KASKO-1', 'kasko', '2026-01-01', '2027-02-01', '', '')`, ownerCar, ownerCar)
	migrationExec(t, db, `INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at)
		VALUES (?, 1000, '2026-01-01', 'manual', ''), (?, 3000, '2026-06-01', 'manual', ''),
		       (?, 400, '2026-02-01', 'manual', ''), (?, 900, '2026-06-10', 'manual', ''),
		       (?, 1, '2026-01-01', 'manual', ''), (?, 999999, '2026-06-01', 'manual', '')`,
		ownerCar, ownerCar, usdCar, usdCar, archivedCar, archivedCar)

	fuelID := migrationValue[int64](t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, subcategory, created_at, updated_at)
		VALUES (?, '2026-11-15', 'fuel', 100000, 'Fuel', 'petrol', '', '') RETURNING id`, ownerCar)
	migrationExec(t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, refund_of_expense_id, created_at, updated_at)
		VALUES (?, '2026-12-01', 'other', 20000, 'Refund', ?, '', '')`, ownerCar, fuelID)
	migrationExec(t, db, `INSERT INTO expenses
		(car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (?, '2026-12-05', 'service', 50000, 'Service', '', ''),
		       (?, '2026-12-06', 'other', 999999, 'Archived', '', ''),
		       (?, '2026-12-07', 'other', 777777, 'Other user', '', '')`, usdCar, archivedCar, otherCar)

	overview, err := db.FleetOverview(ctx, owner.ID, time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if overview.AsOf != "2026-12-20" || overview.ActiveCarCount != 2 || !overview.FleetModeEligible ||
		!overview.Profile.Enabled || overview.Profile.CompanyName != "Fleet LLC" {
		t.Fatalf("overview envelope = %+v", overview)
	}
	if len(overview.Matrix) != 2 || len(overview.Currencies) != 2 {
		t.Fatalf("overview matrix=%d currencies=%d", len(overview.Matrix), len(overview.Currencies))
	}
	first := overview.Matrix[0]
	if first.CarID != ownerCar || first.Currency != "RUB" || first.Overall != domain.FleetComplianceOverdue ||
		first.Maintenance.Overdue != 1 || first.Documents.DueSoon != 1 || first.Insurance.Overdue != 1 ||
		first.Insurance.OK != 1 {
		t.Fatalf("owner car compliance = %+v", first)
	}
	if overview.Matrix[1].CarID != usdCar || overview.Matrix[1].Overall != domain.FleetComplianceOK {
		t.Fatalf("usd car compliance = %+v", overview.Matrix[1])
	}
	rub, usd := overview.Currencies[0], overview.Currencies[1]
	if rub.Currency != "RUB" || rub.CarCount != 1 || rub.TotalKopecks.Cmp(big.NewInt(80000)) != 0 ||
		rub.DistanceKm != 2000 || rub.CostPerKmKopecks.Cmp(big.NewInt(40)) != 0 {
		t.Fatalf("RUB summary = %+v", rub)
	}
	if usd.Currency != "USD" || usd.CarCount != 1 || usd.TotalKopecks.Cmp(big.NewInt(50000)) != 0 ||
		usd.DistanceKm != 500 || usd.CostPerKmKopecks.Cmp(big.NewInt(100)) != 0 {
		t.Fatalf("USD summary = %+v", usd)
	}

	rows, err := db.FleetExpensesForExport(ctx, owner.ID, FleetExportFilter{})
	if err != nil || len(rows) != 3 {
		t.Fatalf("all export rows = %+v, %v", rows, err)
	}
	if rows[0].CarID != ownerCar || rows[0].Date != "2026-11-15" || rows[0].Category != domain.Fuel ||
		rows[1].RefundOfExpenseID == nil || rows[2].CarID != usdCar || rows[2].Currency != "USD" {
		t.Fatalf("export rows = %+v", rows)
	}
	fromRows, err := db.FleetExpensesForExport(ctx, owner.ID, FleetExportFilter{From: "2026-12-01"})
	if err != nil || len(fromRows) != 2 {
		t.Fatalf("from filter rows = %+v, %v", fromRows, err)
	}
	toRows, err := db.FleetExpensesForExport(ctx, owner.ID, FleetExportFilter{To: "2026-11-30"})
	if err != nil || len(toRows) != 1 || toRows[0].Date != "2026-11-15" {
		t.Fatalf("to filter rows = %+v, %v", toRows, err)
	}
	carFilter := usdCar
	carRows, err := db.FleetExpensesForExport(ctx, owner.ID, FleetExportFilter{CarID: &carFilter})
	if err != nil || len(carRows) != 1 || carRows[0].CarID != usdCar {
		t.Fatalf("car filter rows = %+v, %v", carRows, err)
	}
	for _, foreign := range []domain.CarID{archivedCar, otherCar} {
		foreignID := foreign
		if _, err := db.FleetExpensesForExport(ctx, owner.ID, FleetExportFilter{CarID: &foreignID}); !errors.Is(err, ErrNotFound) {
			t.Fatalf("foreign/archived car %d export error = %v", foreign, err)
		}
	}
	otherRows, err := db.FleetExpensesForExport(ctx, other.ID, FleetExportFilter{})
	if err != nil || len(otherRows) != 1 || otherRows[0].CarID != otherCar {
		t.Fatalf("other user rows = %+v, %v", otherRows, err)
	}
	disabled, err := db.SaveFleetProfile(ctx, owner.ID, domain.FleetProfileInput{Enabled: false, BaseCurrency: "USD"})
	if err != nil || disabled.Enabled {
		t.Fatalf("disabled profile = %+v, %v", disabled, err)
	}
	if stored := migrationValue[int](t, db, "SELECT enabled FROM fleet_profiles WHERE user_id = ?", owner.ID); stored != 0 {
		t.Fatalf("stored disabled enabled = %d, want integer 0", stored)
	}
}
