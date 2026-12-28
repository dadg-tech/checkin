package store

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestAnnualWrappedMigration141UpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 141)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatalf("down to 134: %v", err)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT COUNT(*) FROM annual_wrapped_snapshots"); err == nil {
		t.Fatal("annual_wrapped_snapshots exists before migration 141")
	}
	car := migrationCar(t, db, 14101)
	if _, err := provider.UpTo(ctx, 141); err != nil {
		t.Fatalf("up to 141: %v", err)
	}
	assertMigrationForeignKeys(t, db)
	payload := "{\"year\":2026,\"shareable\":true,\"includeAmounts\":false}"
	migrationExec(t, db, "INSERT INTO annual_wrapped_snapshots (car_id, user_id, year, payload_json, share_token_hash, created_at, updated_at) VALUES (?, ?, 2026, ?, 'hash', '', '')", car.scope.CarID, car.scope.UserID, payload)
	if got := migrationValue[int](t, db, "SELECT include_amounts FROM annual_wrapped_snapshots WHERE car_id = ?", car.scope.CarID); got != 0 {
		t.Fatalf("include_amounts default = %d", got)
	}
	migrationExec(t, db, "UPDATE annual_wrapped_snapshots SET include_amounts = 1 WHERE car_id = ?", car.scope.CarID)
	if got := migrationValue[int](t, db, "SELECT include_amounts FROM annual_wrapped_snapshots WHERE car_id = ?", car.scope.CarID); got != 1 {
		t.Fatalf("include_amounts integer write = %d", got)
	}
	if _, err := db.DB.ExecContext(ctx, "UPDATE annual_wrapped_snapshots SET include_amounts = 2 WHERE car_id = ?", car.scope.CarID); err == nil {
		t.Fatal("include_amounts accepted a non-boolean integer")
	}
	if _, err := db.DB.ExecContext(ctx, "INSERT INTO annual_wrapped_snapshots (car_id, user_id, year, payload_json, created_at, updated_at) VALUES (?, ?, 2026, ?, '', '')", car.scope.CarID, car.scope.UserID, payload); err == nil {
		t.Fatal("duplicate car/year snapshot accepted")
	}
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatalf("down after use: %v", err)
	}
	if _, err := db.DB.ExecContext(ctx, "SELECT 1 FROM annual_wrapped_snapshots LIMIT 1"); err == nil {
		t.Fatal("annual_wrapped_snapshots survived down migration")
	}
	if _, err := provider.UpTo(ctx, 141); err != nil {
		t.Fatalf("re-up to 141: %v", err)
	}
	migrationExec(t, db, "INSERT INTO annual_wrapped_snapshots (car_id, user_id, year, payload_json, created_at, updated_at) VALUES (?, ?, 2026, ?, '', '')", car.scope.CarID, car.scope.UserID, payload)
	migrationExec(t, db, "DELETE FROM cars WHERE id = ?", car.scope.CarID)
	if left := migrationValue[int](t, db, "SELECT COUNT(*) FROM annual_wrapped_snapshots"); left != 0 {
		t.Fatalf("snapshots left after car delete = %d", left)
	}
	assertMigrationForeignKeys(t, db)
}

func TestAnnualWrappedStoreAggregatesSharesAndResolvesToken(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 14102)
	ctx := WithActor(t.Context(), car.scope.UserID)
	migrationExec(t, db, "UPDATE cars SET currency = 'RUB', name = 'Секретное имя', plate = 'А123МТ116', vin = 'WBA5V71000A123456' WHERE id = ?", car.scope.CarID)
	migrationExec(t, db, "INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, liters_ml, subcategory, comment, created_at, updated_at) VALUES (?1, '2026-01-10', 'fuel', 300000, 40000, '', 'АЗС Лукойл, личная заметка', '', ''), (?1, '2026-02-10', 'fuel', 250000, 30000, '', 'Лукойл', '', ''), (?1, '2026-03-10', 'service', 400000, NULL, '', 'Секретный комментарий', '', ''), (?1, '2025-04-10', 'service', 800000, NULL, '', '', '', '')", car.scope.CarID)
	migrationExec(t, db, "INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at) VALUES (?1, 10000, '2026-01-01', 'manual', ''), (?1, 20000, '2026-12-31', 'manual', '')", car.scope.CarID)
	migrationExec(t, db, "INSERT INTO service_logs (car_id, kind, title, done_date, amount_kopecks, comment, created_at, updated_at) VALUES (?1, 'repair', 'Замена радиатора', '2026-05-01', 450000, 'секрет', '', '')", car.scope.CarID)

	input, err := car.AnnualWrappedInput(ctx, 2026)
	if err != nil {
		t.Fatal(err)
	}
	if input.Currency != "RUB" || len(input.Expenses) != 4 || len(input.Readings) != 2 || len(input.ServiceLogs) != 1 {
		t.Fatalf("input = %+v", input)
	}
	report := domain.BuildAnnualWrapped(input, domain.AnnualWrappedOptions{Shareable: true, IncludeAmounts: false})
	if report.DistanceKm == nil || *report.DistanceKm != 10000 || report.TotalKopecks != nil || report.TopFuelBrand != "" || !report.FuelBrandRedacted {
		t.Fatalf("redacted report = %+v", report)
	}
	if report.BiggestRepair == nil || report.BiggestRepair.Title != "" || report.BiggestRepair.AmountKopecks != nil {
		t.Fatalf("repair highlight = %+v", report.BiggestRepair)
	}
	payload, err := json.Marshal(report)
	if err != nil {
		t.Fatal(err)
	}
	token, err := car.ShareAnnualWrapped(ctx, 2026, payload, false)
	if err != nil {
		t.Fatal(err)
	}
	snapshot, err := car.AnnualWrappedSnapshot(ctx, 2026)
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.ShareTokenHash == nil || *snapshot.ShareTokenHash == token || snapshot.IncludeAmounts {
		t.Fatalf("snapshot token/default = %+v", snapshot)
	}
	if strings.Contains(snapshot.PayloadJSON, token) || strings.Contains(snapshot.PayloadJSON, "Лукойл") || strings.Contains(snapshot.PayloadJSON, "Секретное имя") || strings.Contains(snapshot.PayloadJSON, "А123МТ116") || strings.Contains(snapshot.PayloadJSON, "WBA5V71000A123456") || strings.Contains(snapshot.PayloadJSON, "секрет") || strings.Contains(snapshot.PayloadJSON, "комментарий") {
		t.Fatalf("private data leaked into payload: %s", snapshot.PayloadJSON)
	}
	public, err := db.AnnualWrappedByToken(ctx, token)
	if err != nil {
		t.Fatal(err)
	}
	if public.Year != 2026 || public.DistanceKm == nil || *public.DistanceKm != 10000 || !public.Shareable || public.TopFuelBrand != "" || public.TotalKopecks != nil {
		t.Fatalf("public card = %+v", public)
	}
	if _, err := db.AnnualWrappedByToken(ctx, "invalid-token-value-that-is-long-enough"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("unknown token error = %v", err)
	}
	// Opt-in amounts keep identifying labels redacted, and re-sharing rotates token.
	report = domain.BuildAnnualWrapped(input, domain.AnnualWrappedOptions{Shareable: true, IncludeAmounts: true})
	payload, _ = json.Marshal(report)
	rotated, err := car.ShareAnnualWrapped(ctx, 2026, payload, true)
	if err != nil {
		t.Fatal(err)
	}
	if rotated == token {
		t.Fatal("share token was not rotated")
	}
	if _, err := db.AnnualWrappedByToken(ctx, token); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old token survived rotate: %v", err)
	}
	withAmounts, err := db.AnnualWrappedByToken(ctx, rotated)
	if err != nil {
		t.Fatal(err)
	}
	if withAmounts.TotalKopecks == nil || *withAmounts.TotalKopecks != 950000 || withAmounts.TopFuelBrand != "" || withAmounts.TopFuelStation != "" || withAmounts.BiggestRepair == nil || withAmounts.BiggestRepair.Title != "" {
		t.Fatalf("opt-in public card = %+v", withAmounts)
	}
	// Archiving invalidates the public token and deletes stored snapshots.
	if err := db.ArchiveCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.AnnualWrappedByToken(ctx, rotated); !errors.Is(err, ErrNotFound) {
		t.Fatalf("token after archive = %v", err)
	}
	if left := migrationValue[int](t, db, "SELECT COUNT(*) FROM annual_wrapped_snapshots WHERE car_id = ?", car.scope.CarID); left != 0 {
		t.Fatalf("archived car snapshots left = %d", left)
	}
}

func TestAnnualWrappedShareRequiresOwnerAndActiveCar(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 14103)
	editorScope := car.scope
	editorScope.Role = string(domain.RoleEditor)
	editorScope.ActorID = 999
	editor := db.ForCar(editorScope)
	payload := []byte("{\"year\":2026,\"shareable\":true}")
	if _, err := editor.ShareAnnualWrapped(WithActor(t.Context(), 999), 2026, payload, false); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor share error = %v", err)
	}
	if err := db.ArchiveCar(t.Context(), car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.ShareAnnualWrapped(WithActor(t.Context(), car.scope.UserID), 2026, payload, false); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived car share error = %v", err)
	}
}

func TestAnnualWrappedInputPreservesPriorYearBaselineReading(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 14104)
	ctx := WithActor(t.Context(), car.scope.UserID)
	migrationExec(t, db, "INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at) VALUES (?1, 10000, '2024-12-31', 'manual', ''), (?1, 20000, '2025-12-31', 'manual', '')", car.scope.CarID)
	input, err := car.AnnualWrappedInput(ctx, 2026)
	if err != nil {
		t.Fatal(err)
	}
	if len(input.Readings) != 2 {
		t.Fatalf("readings = %+v, want both prior-year baseline and previous-year reading", input.Readings)
	}
	report := domain.BuildAnnualWrapped(input, domain.AnnualWrappedOptions{})
	if report.YearOverYear == nil || report.YearOverYear.PreviousDistanceKm == nil || *report.YearOverYear.PreviousDistanceKm != 10000 {
		t.Fatalf("year-over-year = %+v, want previous-year distance 10000 km", report.YearOverYear)
	}
}
