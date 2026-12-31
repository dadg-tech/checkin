package store

import (
	"context"
	"crypto/rand"
	"database/sql"
	"encoding/hex"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

var (
	storeTemplateOnce  sync.Once
	storeTemplateBytes []byte
	storeTemplateErr   error
)

func openStoreForCarTest(t *testing.T) *Store {
	t.Helper()
	if pgURL := os.Getenv("CHECKIN_TEST_POSTGRES_URL"); pgURL != "" {
		return openPostgresForTest(t, pgURL)
	}
	storeTemplateOnce.Do(func() {
		dir, err := os.MkdirTemp("", "checkin-store-template-*")
		if err != nil {
			storeTemplateErr = err
			return
		}
		defer os.RemoveAll(dir)
		path := filepath.Join(dir, "template.sqlite")
		ctx := context.Background()
		s, err := Open(ctx, path)
		if err != nil {
			storeTemplateErr = err
			return
		}
		if _, err = s.DB.ExecContext(ctx, "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
			_ = s.DB.Close()
			storeTemplateErr = err
			return
		}
		if err = s.Migrate(ctx); err != nil {
			_ = s.DB.Close()
			storeTemplateErr = err
			return
		}
		if _, err = s.DB.ExecContext(ctx, "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode = DELETE;"); err != nil {
			_ = s.DB.Close()
			storeTemplateErr = err
			return
		}
		if err = s.DB.Close(); err != nil {
			storeTemplateErr = err
			return
		}
		storeTemplateBytes, storeTemplateErr = os.ReadFile(path)
	})
	if storeTemplateErr != nil {
		t.Fatalf("prepare migrated template: %v", storeTemplateErr)
	}
	path := filepath.Join(t.TempDir(), "checkin.sqlite")
	if err := os.WriteFile(path, storeTemplateBytes, 0600); err != nil {
		t.Fatal(err)
	}
	ctx := t.Context()
	s, err := Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.DB.Close() })
	if _, err = s.DB.ExecContext(ctx, "PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;"); err != nil {
		t.Fatal(err)
	}
	return s
}

var (
	pgAdminPoolsMu sync.Mutex
	pgAdminPools   = map[string]*sql.DB{}
)

func sharedPostgresAdmin(t *testing.T, pgURL string) *sql.DB {
	t.Helper()
	pgAdminPoolsMu.Lock()
	defer pgAdminPoolsMu.Unlock()
	if admin, ok := pgAdminPools[pgURL]; ok {
		return admin
	}
	admin, err := sql.Open(postgresDriverName, pgURL)
	if err != nil {
		t.Fatal(err)
	}
	admin.SetMaxOpenConns(4)
	admin.SetMaxIdleConns(2)
	pgAdminPools[pgURL] = admin
	return admin
}

func openPostgresForTest(t *testing.T, pgURL string) *Store {
	t.Helper()
	var buf [8]byte
	if _, err := rand.Read(buf[:]); err != nil {
		t.Fatal(err)
	}
	schema := "t_" + hex.EncodeToString(buf[:])
	admin := sharedPostgresAdmin(t, pgURL)
	if _, err := admin.ExecContext(t.Context(), "CREATE SCHEMA "+schema); err != nil {
		t.Fatalf("create test schema %s: %v", schema, err)
	}
	dsn, err := WithPostgresSearchPath(pgURL, schema)
	if err != nil {
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatal(err)
	}
	s, err := Open(t.Context(), dsn)
	if err != nil {
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatal(err)
	}
	s.DB.SetMaxOpenConns(4)
	s.DB.SetMaxIdleConns(1)
	if err := s.Migrate(t.Context()); err != nil {
		_ = s.Close()
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
		t.Fatalf("migrate test schema %s: %v", schema, err)
	}
	t.Cleanup(func() {
		_ = s.Close()
		_, _ = admin.ExecContext(context.Background(), "DROP SCHEMA IF EXISTS "+schema+" CASCADE")
	})
	return s
}

func openMigratedStore(t *testing.T) *CarStore {
	t.Helper()
	return provisionTestCar(t, openStoreForCarTest(t), 123456789)
}

func provisionTestCar(t *testing.T, db *Store, telegramID int64) *CarStore {
	t.Helper()
	user, err := db.EnsureUserWithDefaultCar(t.Context(), telegramID, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}
	return db.ForCar(scope)
}

func insertPlanItem(t *testing.T, s *CarStore, title string, dueDate *string, dueKm *int64, expected *domain.Kopecks) int64 {
	t.Helper()
	var id int64
	now := domain.Timestamp()
	err := s.DB.QueryRowContext(t.Context(), `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, due_odometer_km, expected_amount_kopecks,
			remind_days_before, remind_km_before, created_at, updated_at
		) VALUES (?, 'service', ?, '', ?, ?, ?, 14, 1000, ?, ?) RETURNING id`,
		s.scope.CarID, title, dueDate, dueKm, expected, now, now).Scan(&id)
	if err != nil {
		t.Fatalf("insert maintenance item %q: %v", title, err)
	}
	return id
}

func insertLinkedLog(t *testing.T, s *CarStore, itemID *int64, doneDate string, amount *domain.Kopecks) int64 {
	t.Helper()
	var id int64
	now := domain.Timestamp()
	err := s.DB.QueryRowContext(t.Context(), `
		INSERT INTO service_logs (
			car_id, kind, title, done_date, amount_kopecks, comment, maintenance_item_id, created_at, updated_at
		) VALUES (?, 'service', 'Работа', ?, ?, '', ?, ?, ?) RETURNING id`,
		s.scope.CarID, doneDate, amount, itemID, now, now).Scan(&id)
	if err != nil {
		t.Fatalf("insert service log (%s): %v", doneDate, err)
	}
	return id
}

func TestExpectedAmountValidation(t *testing.T) {
	t.Parallel()
	due := "2027-01-15"
	k := func(v domain.Kopecks) *domain.Kopecks { return &v }

	for _, tc := range []struct {
		name    string
		amount  *domain.Kopecks
		wantErr bool
	}{
		{"nil", nil, false},
		{"zero", k(0), false},
		{"max", k(domain.MaxExpectedAmountKopecks), false},
		{"negative", k(-1), true},
		{"over max", k(domain.MaxExpectedAmountKopecks + 1), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			item := domain.NewMaintenance(domain.MaintenanceService)
			item.Title = "Масло"
			item.DueDate = &due
			item.ExpectedAmountKopecks = tc.amount
			err := domain.ValidateMaintenance(item)
			if tc.wantErr {
				var ve *domain.ValidationError
				if !errors.As(err, &ve) || ve.Field != "expectedAmountKopecks" {
					t.Fatalf("err = %v, want ValidationError on expectedAmountKopecks", err)
				}
			} else if err != nil {
				t.Fatalf("unexpected validation error: %v", err)
			}
		})
	}
}

func TestMigration00008UpDownAndQueryPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s, provider := migrationDB(t, 7)
	var existingID int64
	now := domain.Timestamp()
	if err := s.DB.QueryRowContext(ctx, `
		INSERT INTO maintenance_items (
			kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at
		) VALUES ('service', 'ТО-1', '', '2027-01-10', 14, 1000, ?, ?) RETURNING id`, now, now).Scan(&existingID); err != nil {
		t.Fatal(err)
	}

	if _, err := provider.UpTo(ctx, 8); err != nil {
		t.Fatalf("UpTo(8) error = %v", err)
	}

	var expected *int64
	if err := s.DB.QueryRowContext(ctx, "SELECT expected_amount_kopecks FROM maintenance_items WHERE id = ?", existingID).Scan(&expected); err != nil {
		t.Fatal(err)
	}
	if expected != nil {
		t.Fatalf("existing row expected_amount_kopecks = %v, want nil", *expected)
	}

	// CHECK constraint accepts 0 and 10_000_000_000, rejects -1 and 10_000_000_001.
	for _, valid := range []int64{0, int64(domain.MaxExpectedAmountKopecks)} {
		if _, err := s.DB.ExecContext(ctx, "UPDATE maintenance_items SET expected_amount_kopecks = ? WHERE id = ?", valid, existingID); err != nil {
			t.Fatalf("expected valid value %d rejected: %v", valid, err)
		}
	}
	for _, invalid := range []int64{-1, int64(domain.MaxExpectedAmountKopecks) + 1} {
		if _, err := s.DB.ExecContext(ctx, "UPDATE maintenance_items SET expected_amount_kopecks = ? WHERE id = ?", invalid, existingID); err == nil {
			t.Fatalf("invalid expected_amount_kopecks %d unexpectedly accepted", invalid)
		}
	}

	// Version 8 uses the original single-car lookup.
	const legacyLastAmount = `(SELECT sl.amount_kopecks FROM service_logs sl WHERE sl.maintenance_item_id = maintenance_items.id ORDER BY sl.done_date DESC, sl.id DESC LIMIT 1)`
	rows, err := s.DB.QueryContext(ctx, "EXPLAIN QUERY PLAN SELECT id, "+legacyLastAmount+" FROM maintenance_items")
	if err != nil {
		t.Fatal(err)
	}
	var plans []string
	for rows.Next() {
		var id, parent, notused int
		var detail string
		if err := rows.Scan(&id, &parent, &notused, &detail); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		plans = append(plans, detail)
	}
	rows.Close()
	joined := strings.Join(plans, "\n")
	if !strings.Contains(joined, "service_logs_maintenance_latest_idx") {
		t.Fatalf("query plan did not use service_logs_maintenance_latest_idx:\n%s", joined)
	}

	if _, err := provider.DownTo(ctx, 7); err != nil {
		t.Fatalf("DownTo(7) error = %v", err)
	}
	var count int
	if err := s.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM maintenance_items WHERE id = ?", existingID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("existing maintenance item count after rollback = %d, err = %v", count, err)
	}
}

func TestSummaryForecastBoundariesPrecedenceAndExactTotals(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	s := openMigratedStore(t)

	str := func(v string) *string { return &v }
	i64 := func(v int64) *int64 { return &v }
	kop := func(v domain.Kopecks) *domain.Kopecks { return &v }

	// Seed an expense in 2026-10 (independent of plan month 2027-01) and a large expense in 2026-12.
	if _, _, err := s.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-10-15", Category: domain.Fuel, Amount: 320000, LitersML: i64(48500), Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Service, Amount: 9007199254740993, Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}

	// The live forecast is independent of the selected expense month.
	now := time.Date(2027, time.January, 1, 0, 0, 0, 0, time.UTC)
	emptySummary, err := s.summary(ctx, "2026-10", domain.SummaryMonth, now)
	if err != nil || emptySummary.Forecast == nil || len(emptySummary.Forecast.Entries) != 0 ||
		emptySummary.Forecast.MonthlyReserveKopecks.Sign() != 0 {
		t.Fatalf("empty forecast = %+v, err = %v", emptySummary.Forecast, err)
	}

	// Items in 2027-01 (plan month):
	// 1) Boundary start 2027-01-01: explicit expected overrides latest log.
	item1 := insertPlanItem(t, s, "Масло", str("2027-01-01"), nil, kop(850000))
	insertLinkedLog(t, s, &item1, "2026-06-01", kop(750000))

	// 2) Boundary end 2027-01-31: explicit 0 overrides non-zero latest log and is priced (not unpriced).
	item2 := insertPlanItem(t, s, "Гарантийное ТО", str("2027-01-31"), nil, kop(0))
	insertLinkedLog(t, s, &item2, "2026-07-01", kop(990000))

	// 3) No expected amount: falls back to latest linked log by done_date DESC, id DESC.
	item3 := insertPlanItem(t, s, "ОСАГО", str("2027-01-15"), nil, nil)
	insertLinkedLog(t, s, &item3, "2025-12-01", kop(500000))
	insertLinkedLog(t, s, &item3, "2026-12-01", kop(600000)) // same date, earlier id
	insertLinkedLog(t, s, &item3, "2026-12-01", kop(650000)) // same date, later id -> winner

	// 4) No expected amount, latest linked log has NULL amount -> unpriced even though older log had an amount.
	item4 := insertPlanItem(t, s, "Фильтр", str("2027-01-20"), nil, nil)
	insertLinkedLog(t, s, &item4, "2026-01-01", kop(400000))
	insertLinkedLog(t, s, &item4, "2026-11-01", nil)

	// 5) No expected amount, no linked logs -> unpriced.
	insertPlanItem(t, s, "Диагностика", str("2027-01-25"), nil, nil)

	// Unlinked service log should never leak into any item.
	insertLinkedLog(t, s, nil, "2026-12-11", kop(777777))

	// Past deadlines carry over to today. Future costs inside the horizon also count.
	// - Day before plan month (2026-12-31)
	insertPlanItem(t, s, "Прошлый месяц", str("2026-12-31"), nil, kop(111111))
	// - Day after plan month (2027-02-01)
	insertPlanItem(t, s, "Следующий месяц", str("2027-02-01"), nil, kop(222222))
	// - Mileage-only item (due_date IS NULL)
	insertPlanItem(t, s, "Только по пробегу", nil, i64(90000), kop(333333))

	got, err := s.summary(ctx, "2026-10", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	// Expense summary for 2026-10 preserved.
	if got.Month != "2026-10" || got.TotalKopecks.Cmp(big.NewInt(320000)) != 0 ||
		got.EntryCount != 1 || got.FuelCount != 1 || got.TotalLiters != 48.5 ||
		strings.Join(got.AvailableMonths, ",") != "2026-12,2026-10" {
		t.Fatalf("expense summary mismatch: %+v", got)
	}
	plan := got.Forecast
	if plan == nil || len(plan.Entries) != 7 || plan.UnknownCount != 2 ||
		plan.TotalKopecks.String() != "1833333" || plan.MonthlyReserveKopecks.String() != "611111" ||
		len(plan.Unscheduled) != 1 || got.MonthlyNorm != nil {
		t.Fatalf("unexpected forecast = %+v", plan)
	}

	// Exact big.Int summation check with multiple max-value items in February (including Feb 29 leap day).
	maxAmt := domain.MaxExpectedAmountKopecks
	insertPlanItem(t, s, "Крупная 1", str("2028-02-01"), nil, kop(maxAmt))
	insertPlanItem(t, s, "Крупная 2", str("2028-02-29"), nil, kop(maxAmt))
	insertPlanItem(t, s, "Крупная 3", str("2028-02-15"), nil, kop(maxAmt))
	if _, err := s.DB.ExecContext(ctx, "DELETE FROM maintenance_items WHERE car_id = ? AND title NOT LIKE 'Крупная %'", s.scope.CarID); err != nil {
		t.Fatal(err)
	}
	now = time.Date(2028, time.February, 1, 0, 0, 0, 0, time.UTC)
	febSummary, err := s.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	if febSummary.TotalKopecks.Cmp(big.NewInt(9007199254740993)) != 0 {
		t.Fatalf("2026-12 expense total = %s", febSummary.TotalKopecks)
	}
	wantFeb := new(big.Int).Mul(big.NewInt(int64(maxAmt)), big.NewInt(3))
	if len(febSummary.Forecast.Entries) != 3 ||
		febSummary.Forecast.UnknownCount != 0 ||
		febSummary.Forecast.TotalKopecks.Cmp(wantFeb) != 0 {
		t.Fatalf("feb forecast = %+v, want total=%s items=3 unpriced=0", febSummary.Forecast, wantFeb)
	}
}

func TestSummaryDistanceAndCostPerKm(t *testing.T) {
	t.Parallel()
	ctx := t.Context()

	t.Run("two readings in same month", func(t *testing.T) {
		s := openMigratedStore(t)
		if _, _, err := s.CreateReading(ctx, 80000, "2026-10-02"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 80004, "2026-10-25"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: "2026-10-15", Category: domain.Fuel, Amount: 1002, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}

		got, err := s.SummaryForPeriod(ctx, "2026-10", domain.SummaryMonth)
		if err != nil {
			t.Fatal(err)
		}
		if got.DistanceCoverage != (domain.PeriodCoverage{FromDate: "2026-10-02", ToDate: "2026-10-25"}) {
			t.Fatalf("expected partial distance: %+v", got.DistanceCoverage)
		}
		// 1002 / 4 = 250.5 -> half-up rounds to 251 kopecks/km.
		if got.DistanceKm == nil || *got.DistanceKm != 4 {
			t.Fatalf("DistanceKm = %v, want 4", got.DistanceKm)
		}
		if got.CostPerKmKopecks == nil || got.CostPerKmKopecks.Cmp(big.NewInt(251)) != 0 {
			t.Fatalf("CostPerKmKopecks = %v, want 251", got.CostPerKmKopecks)
		}
	})

	t.Run("previous month baseline preferred over earliest in current month", func(t *testing.T) {
		s := openMigratedStore(t)
		if _, _, err := s.CreateReading(ctx, 79000, "2026-12-05"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 80000, "2026-12-28"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 80400, "2027-01-05"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 81200, "2027-01-25"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: "2027-01-10", Category: domain.Fuel, Amount: 455000, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}

		got, err := s.SummaryForPeriod(ctx, "2027-01", domain.SummaryMonth)
		if err != nil {
			t.Fatal(err)
		}
		// 81200 - 80000 = 1200 km; 455000 / 1200 = 379.166... -> 379.
		if got.DistanceKm == nil || *got.DistanceKm != 1200 {
			t.Fatalf("DistanceKm = %v, want 1200", got.DistanceKm)
		}
		if got.CostPerKmKopecks == nil || got.CostPerKmKopecks.Cmp(big.NewInt(379)) != 0 {
			t.Fatalf("CostPerKmKopecks = %v, want 379", got.CostPerKmKopecks)
		}
	})

	t.Run("stale reading from 3 months ago and single current reading yields nil", func(t *testing.T) {
		s := openMigratedStore(t)
		if _, _, err := s.CreateReading(ctx, 70000, "2026-09-15"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 75000, "2026-12-10"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: "2026-12-10", Category: domain.Fuel, Amount: 300000, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}

		got, err := s.SummaryForPeriod(ctx, "2026-12", domain.SummaryMonth)
		if err != nil {
			t.Fatal(err)
		}
		if got.DistanceKm != nil || got.CostPerKmKopecks != nil {
			t.Fatalf("got distanceKm=%v costPerKmKopecks=%v, want both nil", got.DistanceKm, got.CostPerKmKopecks)
		}
	})

	t.Run("zero expenses with valid distance yields zero costPerKmKopecks", func(t *testing.T) {
		s := openMigratedStore(t)
		if _, _, err := s.CreateReading(ctx, 80000, "2026-11-30"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateReading(ctx, 81000, "2026-12-15"); err != nil {
			t.Fatal(err)
		}

		got, err := s.SummaryForPeriod(ctx, "2026-12", domain.SummaryMonth)
		if err != nil {
			t.Fatal(err)
		}
		if got.DistanceKm == nil || *got.DistanceKm != 1000 {
			t.Fatalf("DistanceKm = %v, want 1000", got.DistanceKm)
		}
		if got.CostPerKmKopecks == nil || got.CostPerKmKopecks.Sign() != 0 {
			t.Fatalf("CostPerKmKopecks = %v, want 0", got.CostPerKmKopecks)
		}
	})
}

func TestSummaryPeriodBoundaries(t *testing.T) {
	t.Parallel()
	s := openMigratedStore(t)
	now := time.Date(2026, time.January, 5, 23, 0, 0, 0, time.FixedZone("server", -8*3600))
	for _, reading := range []struct {
		date string
		km   int64
	}{
		{"2025-11-30", 1000},
		{"2025-12-01", 1100},
		{"2025-12-31", 1200},
		{"2026-01-02", 1250},
		{"2026-01-05", 1400},
		{"2026-01-06", 2000},
	} {
		if _, _, err := s.CreateReading(t.Context(), reading.km, reading.date); err != nil {
			t.Fatal(err)
		}
	}
	for _, expense := range []struct {
		date   string
		amount domain.Kopecks
	}{
		{"2025-12-31", 101},
		{"2026-01-02", 500},
		{"2026-01-05", 502},
		{"2026-01-06", 4998},
		{"2026-02-01", 10000},
	} {
		if _, _, err := s.CreateExpenseWithTemplate(t.Context(), domain.Expense{
			Date: expense.date, Amount: expense.amount, Category: domain.Other, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}
	}

	for _, tc := range []struct {
		name, month            string
		period                 domain.SummaryPeriod
		total, count, distance int64
		perKm, perDay          int64
		months                 string
	}{
		{"ongoing month", "2026-01", domain.SummaryMonth, 6000, 3, 800, 8, 200, "2026-02,2026-01,2025-12"},
		{"ongoing year", "2026-12", domain.SummaryYear, 1002, 2, 200, 5, 200, "2026-01,2025-12"},
		{"previous year", "2025-12", domain.SummaryYear, 101, 1, 200, 1, 3, "2026-01,2025-12"},
		{"all time", "2025-12", domain.SummaryAll, 1103, 3, 400, 3, 30, "2026-01,2025-12"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got, err := s.summary(t.Context(), tc.month, tc.period, now)
			if err != nil {
				t.Fatal(err)
			}
			if got.TotalKopecks.Cmp(big.NewInt(tc.total)) != 0 || got.EntryCount != tc.count ||
				got.DistanceKm == nil || *got.DistanceKm != tc.distance ||
				got.CostPerKmKopecks == nil || got.CostPerKmKopecks.Cmp(big.NewInt(tc.perKm)) != 0 ||
				got.CostPerDayKopecks == nil || got.CostPerDayKopecks.Cmp(big.NewInt(tc.perDay)) != 0 ||
				got.TrackingStartedOn == nil || *got.TrackingStartedOn != "2025-11-30" ||
				strings.Join(got.AvailableMonths, ",") != tc.months {
				t.Fatalf("summary = %+v; want total=%d count=%d distance=%d perKm=%d perDay=%d months=%s and tracking from 2025-11-30",
					got, tc.total, tc.count, tc.distance, tc.perKm, tc.perDay, tc.months)
			}
		})
	}
}

func TestSummaryTrackingDays(t *testing.T) {
	t.Parallel()
	now := time.Date(2028, time.February, 29, 0, 0, 0, 0, time.UTC)

	t.Run("no tracked days before the first record", func(t *testing.T) {
		s := openMigratedStore(t)
		for _, period := range []domain.SummaryPeriod{domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll} {
			got, err := s.summary(t.Context(), "2028-02", period, now)
			if err != nil {
				t.Fatal(err)
			}
			if got.TotalKopecks.Sign() != 0 || got.CostPerDayKopecks != nil || got.TrackingStartedOn != nil ||
				got.DistanceKm != nil || got.CostPerKmKopecks != nil {
				t.Fatalf("empty %s summary = %+v", period, got)
			}
		}
		insertLinkedLog(t, s, nil, "2028-03-01", nil)
		if _, _, err := s.CreateReading(t.Context(), 1000, "2028-03-01"); err != nil {
			t.Fatal(err)
		}
		if _, _, err := s.CreateExpenseWithTemplate(t.Context(), domain.Expense{
			Date: "2028-03-01", Amount: 101, Category: domain.Other, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}

		for _, period := range []domain.SummaryPeriod{domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll} {
			got, err := s.summary(t.Context(), "2028-03", period, now)
			if err != nil {
				t.Fatal(err)
			}
			want := int64(0)
			if period == domain.SummaryMonth {
				want = 101
			}
			if got.TotalKopecks.Cmp(big.NewInt(want)) != 0 || got.CostPerDayKopecks != nil || got.TrackingStartedOn != nil {
				t.Fatalf("future-only %s summary = %+v; want total=%d with no tracking or daily rate", period, got, want)
			}
		}
	})

	t.Run("first expense today is one day", func(t *testing.T) {
		s := openMigratedStore(t)
		if _, _, err := s.CreateExpenseWithTemplate(t.Context(), domain.Expense{
			Date: "2028-02-29", Amount: 101, Category: domain.Other, Source: domain.Manual,
		}, "", nil); err != nil {
			t.Fatal(err)
		}

		got, err := s.summary(t.Context(), "2028-02", domain.SummaryAll, now)
		if err != nil {
			t.Fatal(err)
		}
		if got.CostPerDayKopecks == nil || got.CostPerDayKopecks.Cmp(big.NewInt(101)) != 0 ||
			got.TrackingStartedOn == nil || *got.TrackingStartedOn != "2028-02-29" {
			t.Fatalf("same-day summary = %+v; want 101 per day starting 2028-02-29", got)
		}

		got, err = s.summary(t.Context(), "2028-01", domain.SummaryMonth, now)
		if err != nil {
			t.Fatal(err)
		}
		if got.CostPerDayKopecks != nil || got.TrackingStartedOn == nil || *got.TrackingStartedOn != "2028-02-29" {
			t.Fatalf("summary before tracking = %+v; want global start date and no rate", got)
		}
	})

	t.Run("service log starts tracking and large rates round exactly", func(t *testing.T) {
		s := openMigratedStore(t)
		insertLinkedLog(t, s, nil, "2028-02-28", nil)
		zero, err := s.summary(t.Context(), "2028-02", domain.SummaryAll, now)
		if err != nil {
			t.Fatal(err)
		}
		if zero.CostPerDayKopecks == nil || zero.CostPerDayKopecks.Sign() != 0 {
			t.Fatalf("tracked days with no expenses: cost per day = %v, want 0", zero.CostPerDayKopecks)
		}
		for _, km := range []int64{80000, 80002} {
			if _, _, err := s.CreateReading(t.Context(), km, "2028-02-29"); err != nil {
				t.Fatal(err)
			}
		}
		if _, err := s.DB.ExecContext(t.Context(), `
			WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM seq WHERE n < 101)
			INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, created_at, updated_at)
			SELECT ?, '2028-02-29', 'other', 9223372036854775807, ?, ? FROM seq`,
			s.scope.CarID, domain.Timestamp(), domain.Timestamp()); err != nil {
			t.Fatal(err)
		}

		got, err := s.summary(t.Context(), "2028-02", domain.SummaryAll, now)
		if err != nil {
			t.Fatal(err)
		}
		const wantCost = "465780287861166178254"
		if got.EntryCount != 101 || got.TotalKopecks.String() != "931560575722332356507" ||
			got.TrackingStartedOn == nil || *got.TrackingStartedOn != "2028-02-28" ||
			got.DistanceKm == nil || *got.DistanceKm != 2 ||
			got.CostPerKmKopecks == nil || got.CostPerKmKopecks.String() != wantCost ||
			got.CostPerDayKopecks == nil || got.CostPerDayKopecks.String() != wantCost {
			t.Fatalf("large summary = %+v; want 101 expenses and %s per day and km", got, wantCost)
		}
	})
}

func TestSummaryServiceVisitCount(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	now := time.Date(2026, time.December, 12, 12, 0, 0, 0, time.UTC)
	addWork := func(kind domain.ServiceLogKind, date string, amount *domain.Kopecks) ServiceLogResult {
		t.Helper()
		work, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
			Kind: kind, Title: "Работа", WorkInput: domain.WorkInput{DoneDate: date, Amount: amount},
		}, "")
		if err != nil {
			t.Fatal(err)
		}
		return work
	}
	amount := domain.Kopecks(500000)
	addWork(domain.LogService, "2025-12-31", nil)
	addWork(domain.LogRepair, "2026-11-30", nil)
	addWork(domain.LogDocument, "2026-12-01", &amount)
	addWork(domain.LogService, "2026-12-04", nil)
	addWork(domain.LogRepair, "2026-12-04", nil)
	paid := addWork(domain.LogService, "2026-12-05", &amount)
	if _, err := car.UpdateExpense(ctx, paid.Expense.ID, func(e *domain.Expense) error {
		e.Date = "2026-12-06"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	for _, entry := range []domain.Expense{
		{Date: "2026-12-04", Category: domain.Service},
		{Date: "2026-12-07", Category: domain.Wash},
		{Date: "2026-12-12", Category: domain.Service},
		{Date: "2026-12-20", Category: domain.Service},
	} {
		entry.Amount, entry.Source = 10000, domain.Manual
		if _, _, err := car.CreateExpenseWithTemplate(ctx, entry, "", nil); err != nil {
			t.Fatal(err)
		}
	}

	for _, tc := range []struct {
		car    *CarStore
		month  string
		period domain.SummaryPeriod
		want   int64
	}{
		{car, "2026-12", domain.SummaryMonth, 4},
		{car, "2026-12", domain.SummaryYear, 4},
		{car, "2025-12", domain.SummaryYear, 1},
		{car, "2026-12", domain.SummaryAll, 5},
		{other, "2026-12", domain.SummaryMonth, 0},
	} {
		got, err := tc.car.summary(ctx, tc.month, tc.period, now)
		if err != nil {
			t.Fatal(err)
		}
		if got.ServiceVisitCount != tc.want {
			t.Errorf("car %d, %s %s: got %d visits, want %d", tc.car.scope.CarID, tc.month, tc.period, got.ServiceVisitCount, tc.want)
		}
	}
}

func TestSummaryDistanceCoverage(t *testing.T) {
	t.Parallel()
	s := openMigratedStore(t)
	for index, day := range []string{"2023-12-25", "2024-01-31", "2024-04-01", "2024-04-20", "2024-05-02", "2024-06-30", "2024-12-31", "2025-07-01"} {
		if _, _, err := s.CreateReading(t.Context(), int64(index+1)*100, day); err != nil {
			t.Fatal(err)
		}
	}
	for _, tc := range []struct {
		month  string
		period domain.SummaryPeriod
		want   domain.PeriodCoverage
	}{
		{"2024-01", domain.SummaryMonth, domain.PeriodCoverage{FromDate: "2023-12-25", ToDate: "2024-01-31", Complete: true}},
		{"2024-04", domain.SummaryMonth, domain.PeriodCoverage{FromDate: "2024-04-01", ToDate: "2024-05-02", Complete: true}},
		{"2024-01", domain.SummaryYear, domain.PeriodCoverage{FromDate: "2023-12-25", ToDate: "2024-12-31", Complete: true}},
		{"2025-01", domain.SummaryYear, domain.PeriodCoverage{FromDate: "2024-12-31", ToDate: "2025-07-01"}},
	} {
		got, err := s.SummaryForPeriod(t.Context(), tc.month, tc.period)
		if err != nil || got.DistanceCoverage != tc.want {
			t.Fatalf("%s %s: coverage %+v, want %+v, err %v", tc.month, tc.period, got.DistanceCoverage, tc.want, err)
		}
	}
}
