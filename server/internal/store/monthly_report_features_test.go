package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func addTestExpense(t *testing.T, car *CarStore, expense domain.Expense) domain.Expense {
	t.Helper()
	if expense.Source == "" {
		expense.Source = domain.Manual
	}
	saved, _, err := car.CreateExpenseWithTemplate(t.Context(), expense, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return saved
}

func TestMonthlyReportOnDemandAndHistory(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	liters := int64(50000)
	prevKm, decKm := int64(10000), int64(11000)
	addTestExpense(t, car, domain.Expense{Date: "2026-11-20", Category: domain.Fuel, Amount: 300000, LitersML: &liters, OdometerKm: &prevKm, IsFullTank: true, TankStatus: domain.TankFull})
	fuel := addTestExpense(t, car, domain.Expense{Date: "2026-12-10", Category: domain.Fuel, Amount: 500000, LitersML: &liters, OdometerKm: &decKm, IsFullTank: true, TankStatus: domain.TankFull, Comment: "Лукойл"})
	service := addTestExpense(t, car, domain.Expense{Date: "2026-12-15", Category: domain.Service, Amount: 200000, Comment: "ТО"})
	addTestExpense(t, car, domain.Expense{Date: "2026-12-20", Category: domain.Wash, Amount: 100000})
	if _, _, err := car.CreateReading(ctx, 10000, "2026-11-30"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 11000, "2026-12-31"); err != nil {
		t.Fatal(err)
	}
	due := "2027-01-15"
	dueKm := int64(11500)
	price := domain.Kopecks(850000)
	itemID := insertPlanItem(t, car, "Масло", &due, &dueKm, &price)
	if _, err := car.DB.ExecContext(ctx, "INSERT INTO monthly_report_deliveries (car_id, report_month, claimed_at, telegram_message_id) VALUES (?, '2026-12', 1, 42)", car.scope.CarID); err != nil {
		t.Fatal(err)
	}

	month := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	report, err := car.MonthlyReport(ctx, month, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.CarName == "" || report.Current.EntryCount != 3 || report.Current.TotalKopecks.String() != "800000" ||
		report.Previous.TotalKopecks.String() != "300000" {
		t.Fatalf("totals = %+v / %+v", report.Current, report.Previous)
	}
	if len(report.CategoryChanges) != 3 || report.CategoryChanges[0].Category != domain.Fuel ||
		report.CategoryChanges[0].CurrentKopecks.String() != "500000" || report.CategoryChanges[0].DeltaPercent == nil || *report.CategoryChanges[0].DeltaPercent != 67 {
		t.Fatalf("categories = %+v", report.CategoryChanges)
	}
	if len(report.Largest) != 3 || report.Largest[0].ExpenseID != fuel.ID || report.Largest[0].AmountKopecks != 500000 ||
		report.Largest[1].ExpenseID != service.ID || report.Largest[0].Comment != "Лукойл" {
		t.Fatalf("largest = %+v", report.Largest)
	}
	if report.DistanceKm == nil || *report.DistanceKm != 1000 || !report.DistanceCoverage.Complete ||
		report.DistanceCoverage.FromDate != "2026-11-30" || report.DistanceCoverage.ToDate != "2026-12-31" {
		t.Fatalf("distance = %v coverage = %+v", report.DistanceKm, report.DistanceCoverage)
	}
	if report.Fuel.FillCount != 1 || report.Fuel.TotalLiters != 50 || report.Fuel.ConsumptionIntervals != 1 ||
		report.Fuel.ConsumptionLitersPer100Km == nil || *report.Fuel.ConsumptionLitersPer100Km != 5 {
		t.Fatalf("fuel = %+v", report.Fuel)
	}
	if len(report.Plan.Items) != 1 || report.Plan.Items[0].TargetType != "maintenance" ||
		report.Plan.Items[0].TargetID != itemID || report.Plan.Items[0].Title != "Масло" {
		t.Fatalf("plan = %+v", report.Plan)
	}
	history, err := car.MonthlyReportHistory(ctx, month)
	if err != nil {
		t.Fatal(err)
	}
	var december, november *domain.MonthlyReportHistoryEntry
	for i := range history {
		switch history[i].Month {
		case "2026-12":
			december = &history[i]
		case "2026-11":
			november = &history[i]
		}
	}
	if december == nil || !december.Sent || december.EntryCount != 3 || december.TotalKopecks.String() != "800000" ||
		november == nil || november.Sent || november.TotalKopecks.String() != "300000" {
		t.Fatalf("history = %+v", history)
	}
	if report.Forecast.MonthlyReserveKopecks.Sign() <= 0 {
		t.Fatalf("expected forecast reserve: %+v", report.Forecast)
	}

	sparse := provisionTestCar(t, openStoreForCarTest(t), 303)
	addTestExpense(t, sparse, domain.Expense{Date: "2026-12-03", Category: domain.Other, Amount: 1000})
	sparseReport, err := sparse.MonthlyReport(ctx, month, now)
	if err != nil {
		t.Fatal(err)
	}
	if sparseReport.DistanceKm != nil || sparseReport.DistanceCoverage.Complete ||
		sparseReport.Fuel.ConsumptionLitersPer100Km != nil || sparseReport.Largest[0].AmountKopecks != 1000 {
		t.Fatalf("sparse report = %+v", sparseReport)
	}
	if hist := sparseReport.Plan.Items; len(hist) != 0 {
		t.Fatalf("sparse plan = %+v", hist)
	}
}

func TestMonthlyReportCoverageFuelAndHistoricalPlan(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	liters := int64(50000)
	addTestExpense(t, car, domain.Expense{Date: "2026-12-10", Category: domain.Fuel, Amount: 500000, LitersML: &liters})
	addTestExpense(t, car, domain.Expense{Date: "2026-12-11", Category: domain.Fuel, Amount: 300000})
	if _, _, err := car.CreateReading(ctx, 10000, "2026-12-10"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 10050, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	month := time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC)
	now := time.Date(2027, 1, 2, 12, 0, 0, 0, time.UTC)
	report, err := car.MonthlyReport(ctx, month, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.DistanceKm == nil || *report.DistanceKm != 50 || report.DistanceCoverage.Complete ||
		report.DistanceCoverage.FromDate != "2026-12-10" || report.DistanceCoverage.ToDate != "2026-12-11" {
		t.Fatalf("partial coverage = %v %+v", report.DistanceKm, report.DistanceCoverage)
	}
	if report.Fuel.FillCount != 2 || report.Fuel.TotalLiters != 50 || report.Fuel.MissingVolumeCount != 1 {
		t.Fatalf("fuel = %+v", report.Fuel)
	}
	older := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)
	historical, err := car.MonthlyReport(ctx, older, now)
	if err != nil {
		t.Fatal(err)
	}
	if len(historical.Plan.Items) != 0 || len(historical.Forecast.Entries) != 0 || historical.Norm != nil {
		t.Fatalf("historical report kept current plan: %+v", historical)
	}
	if historical.Plan.Items == nil || historical.Forecast.Entries == nil {
		t.Fatalf("historical report returned nil slices: %+v", historical)
	}
}

func TestMonthlyReportOptInMigrationAndPreference(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 118)
	if _, err := provider.DownTo(ctx, 118); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
		VALUES (9101, '2027-01-01', '2027-01-01')`)
	migrationExec(t, db, `INSERT INTO users (telegram_id, created_at, updated_at, notify_monthly_report)
		VALUES (9102, '2027-01-01', '2027-01-01', 0)`)
	if _, err := provider.UpTo(ctx, 120); err != nil {
		t.Fatal(err)
	}
	if enabled := migrationValue[bool](t, db, "SELECT notify_monthly_report FROM users WHERE telegram_id = 9101"); enabled {
		t.Fatal("legacy default was treated as explicit monthly-report consent")
	}
	if enabled := migrationValue[bool](t, db, "SELECT notify_monthly_report FROM users WHERE telegram_id = 9102"); enabled {
		t.Fatal("legacy explicit opt-out was overwritten")
	}
	if explicit := migrationValue[bool](t, db, "SELECT notify_monthly_report_explicit FROM users WHERE telegram_id = 9101"); explicit {
		t.Fatal("legacy default gained an explicit opt-in flag")
	}
	fresh := migrationValue[domain.UserID](t, db, `INSERT INTO users (telegram_id, created_at, updated_at)
		VALUES (9103, '2027-01-01', '2027-01-01') RETURNING id`)
	if enabled := migrationValue[bool](t, db, "SELECT notify_monthly_report FROM users WHERE id = ?", fresh); enabled {
		t.Fatal("new account monthly report defaulted to enabled")
	}
	legacy := migrationValue[domain.UserID](t, db, "SELECT id FROM users WHERE telegram_id = 9101")
	if settings, err := db.UpdateNotifications(ctx, legacy, domain.NotificationSettingsPatch{MonthlyReport: new(true)}); err != nil || !settings.MonthlyReport {
		t.Fatalf("explicit opt-in = %+v, %v", settings, err)
	}
	if explicit := migrationValue[bool](t, db, "SELECT notify_monthly_report_explicit FROM users WHERE id = ?", legacy); !explicit {
		t.Fatal("explicit opt-in was not recorded")
	}
	user, err := db.User(ctx, legacy)
	if err != nil || !user.Notifications.MonthlyReport {
		t.Fatalf("opted-in user = %+v, %v", user, err)
	}
	muted := migrationValue[domain.UserID](t, db, "SELECT id FROM users WHERE telegram_id = 9102")
	if settings, err := db.UpdateNotifications(ctx, muted, domain.NotificationSettingsPatch{DueSoon: new(false)}); err != nil || settings.MonthlyReport {
		t.Fatalf("muted user after unrelated patch = %+v, %v", settings, err)
	}
	if explicit := migrationValue[bool](t, db, "SELECT notify_monthly_report_explicit FROM users WHERE id = ?", muted); explicit {
		t.Fatal("unrelated patch inferred monthly-report consent")
	}
	if _, err := provider.DownTo(ctx, 118); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 120); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}
