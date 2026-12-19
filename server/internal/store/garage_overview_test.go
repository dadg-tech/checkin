package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
)

func TestGarageOverviewPortfolioCalendarAndCohortBenchmark(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 4, 1, 12, 0, 0, 0, time.UTC)

	owner, err := db.EnsureUserWithDefaultCar(ctx, 1001, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	db.SetOwnerTelegramID(1001)
	cars, err := db.Cars(ctx, owner.ID)
	if err != nil || len(cars) != 1 {
		t.Fatalf("expected 1 default car, got %+v err=%v", cars, err)
	}
	g30ID := cars[0].ID
	g30 := db.ForCar(domain.CarScope{UserID: owner.ID, ActorID: owner.ID, CarID: g30ID, Role: string(domain.RoleOwner)})
	if _, err := db.DB.ExecContext(ctx, `UPDATE cars SET name = 'BMW G30', spec = '530d' WHERE id = ?`, g30ID); err != nil {
		t.Fatal(err)
	}

	// Second car: archived BMW F30 (2024-01-01 .. 2024-03-31, 91 days, 3000 km)
	f30Opt, err := db.CreateCar(ctx, owner.ID, "BMW F30")
	if err != nil {
		t.Fatal(err)
	}
	f30 := db.ForCar(domain.CarScope{UserID: owner.ID, ActorID: owner.ID, CarID: f30Opt.ID, Role: string(domain.RoleOwner)})
	recordForecastReadings(t, f30, forecastReading{"2024-01-01", 100_000}, forecastReading{"2024-03-31", 103_000})
	recordPayment(t, f30, "2024-02-15", domain.Fuel, 1_500_000)
	if err := db.ArchiveCar(ctx, owner.ID, f30Opt.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE cars SET archived_at = '2024-03-31T12:00:00Z' WHERE id = ?`, f30Opt.ID); err != nil {
		t.Fatal(err)
	}

	// Seed G30 active data (2026-03-01 .. 2026-04-01, 32 days, 1000 km)
	recordForecastReadings(t, g30, forecastReading{"2026-03-01", 50_000}, forecastReading{"2026-04-01", 51_000})
	recordPayment(t, g30, "2026-04-01", domain.Fuel, 800_000)

	if err := g30.SaveMarketWatch(ctx, MarketWatch{
		Model: market.Model{ID: "bmw-5", Make: "BMW", Name: "5 Series"},
		Year:  2020,
		Months: []market.Point{
			{Month: "2026-02", PriceKopecks: 400_000_000},
			{Month: "2026-03", PriceKopecks: 396_000_000},
		},
		UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}

	prem := domain.Kopecks(1_200_000)
	if _, err := g30.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Kind: domain.InsuranceOSAGO, Company: "Ingosstrakh", PolicyNumber: "XXX-123",
		StartDate: "2025-05-01", EndDate: "2026-05-01", PremiumKopecks: &prem,
	}); err != nil {
		t.Fatal(err)
	}
	if err := g30.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{
		Season: domain.WinterTires, Date: "2025-11-01", OdometerKm: 48_000,
	}); err != nil {
		t.Fatal(err)
	}
	expected := domain.Kopecks(1_800_000)
	insertPlanItem(t, g30, "Замена масла", new("2026-04-20"), nil, &expected)

	overview, err := db.GarageOverview(ctx, owner.ID, GarageOverviewQuery{
		Month:      "2026-04",
		RoleFilter: domain.GarageRoleOwner,
		CohortMode: domain.GarageCohortEqualDays,
		Now:        now,
	})
	if err != nil {
		t.Fatalf("GarageOverview failed: %v", err)
	}

	cov := overview.Portfolio.Coverage
	if cov.TotalAccessibleCars != 2 || cov.ActiveCars != 1 || cov.ArchivedCars != 1 || cov.ExcludedArchivedCars != 1 {
		t.Fatalf("unexpected coverage envelope: %+v", cov)
	}
	if overview.Portfolio.CashTotalKopecks.Int64() != 800_000 {
		t.Fatalf("cash total = %v, want 800000", overview.Portfolio.CashTotalKopecks)
	}
	if overview.Portfolio.SinkingFund.Total3mKopecks.Int64() != 3_000_000 ||
		overview.Portfolio.SinkingFund.MonthlyReserveKopecks.Int64() != 1_000_000 {
		t.Fatalf("unexpected sinking fund: %+v", overview.Portfolio.SinkingFund)
	}
	if len(overview.Calendar.Events) != 3 {
		t.Fatalf("expected 3 unified calendar events (maint, tire_season, insurance), got %d: %+v", len(overview.Calendar.Events), overview.Calendar.Events)
	}
	if overview.Comparison.CohortTargetDays == nil || *overview.Comparison.CohortTargetDays != 32 {
		t.Fatalf("expected cohort target 32 days, got %v", overview.Comparison.CohortTargetDays)
	}
	if !overview.Comparison.NominalWarning {
		t.Fatalf("expected nominalWarning=true across 2024 and 2026")
	}
	for _, c := range overview.Comparison.Cars {
		if c.CarID == g30ID && !c.RightCensored {
			t.Fatal("active G30 must be rightCensored=true")
		}
		if c.CarID == f30Opt.ID && c.RightCensored {
			t.Fatal("archived F30 must be rightCensored=false")
		}
		if c.Days != 32 {
			t.Fatalf("car %s expected cohort-aligned 32 days, got %d", c.CarName, c.Days)
		}
	}

	// Verify equal_km cohort mode aligns both cars to 1000 km.
	byKm, err := db.GarageOverview(ctx, owner.ID, GarageOverviewQuery{
		Month:      "2026-04",
		RoleFilter: domain.GarageRoleAll,
		CohortMode: domain.GarageCohortEqualKm,
		Now:        now,
	})
	if err != nil {
		t.Fatalf("GarageOverview equal_km failed: %v", err)
	}
	if byKm.Comparison.CohortTargetKm == nil || *byKm.Comparison.CohortTargetKm != 1000 {
		t.Fatalf("expected cohort target 1000 km, got %v", byKm.Comparison.CohortTargetKm)
	}
	for _, c := range byKm.Comparison.Cars {
		if c.CarID == f30Opt.ID && !c.CohortIncomplete {
			t.Fatal("expected F30 3000km overshoot on 1000km target to be marked cohortIncomplete=true")
		}
		if c.CarID == g30ID && c.CohortIncomplete {
			t.Fatal("expected G30 exact 1000km match to have cohortIncomplete=false")
		}
	}

	// Verify roleFilter=editor excludes owner-only cars.
	editorOnly, err := db.GarageOverview(ctx, owner.ID, GarageOverviewQuery{
		Month:      "2026-04",
		RoleFilter: domain.GarageRoleEditor,
		CohortMode: domain.GarageCohortAll,
		Now:        now,
	})
	if err != nil {
		t.Fatalf("GarageOverview editor filter failed: %v", err)
	}
	if editorOnly.Portfolio.Coverage.TotalAccessibleCars != 0 || len(editorOnly.Comparison.Cars) != 0 {
		t.Fatalf("expected 0 cars for editor filter, got %+v", editorOnly.Portfolio.Coverage)
	}
}

func TestGarageOverviewMixedCurrencies(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 4, 10, 12, 0, 0, 0, time.UTC)
	owner, err := db.EnsureUserWithDefaultCar(ctx, 1001, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	db.SetOwnerTelegramID(1001)
	cars, err := db.Cars(ctx, owner.ID)
	if err != nil || len(cars) != 1 {
		t.Fatalf("expected default car, got %+v, err: %v", cars, err)
	}
	rub := cars[0]
	eur, err := db.CreateCarWithDetails(ctx, owner.ID, domain.CarSetup{CarProfileInput: domain.CarProfileInput{Name: "EUR car"}, Currency: "EUR"})
	if err != nil {
		t.Fatal(err)
	}

	for i, opt := range []domain.CarOption{rub, eur} {
		car := db.ForCar(domain.CarScope{UserID: owner.ID, ActorID: owner.ID, CarID: opt.ID, Role: string(domain.RoleOwner)})
		currency := domain.LedgerCurrency(opt.Currency)
		amount := domain.Kopecks((i + 1) * 100_000)
		if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: "2026-04-01", Category: domain.Fuel, Amount: amount, Source: domain.Manual, LedgerCurrency: currency,
		}, "", nil); err != nil {
			t.Fatal(err)
		}
		insertPlanItem(t, car, "Oil change", new("2026-04-20"), nil, &amount)
	}

	load := func() domain.GarageOverview {
		t.Helper()
		overview, err := db.GarageOverview(ctx, owner.ID, GarageOverviewQuery{Now: now})
		if err != nil {
			t.Fatal(err)
		}
		return overview
	}
	checkMixedComparison := func(overview domain.GarageOverview) {
		t.Helper()
		if overview.Comparison.Totals != nil || overview.Comparison.SparklineSharedMaxKopecks != nil {
			t.Fatal("mixed currencies must not produce a comparison total or shared scale")
		}
		if len(overview.Comparison.Cars) != 2 {
			t.Fatalf("expected both car benchmarks, got %d", len(overview.Comparison.Cars))
		}
	}

	mixed := load()
	checkMixedComparison(mixed)
	if mixed.Portfolio.CashTotalKopecks != nil || mixed.Portfolio.Accrual != nil || mixed.Portfolio.SinkingFund != nil {
		t.Fatal("mixed active currencies must not produce monthly totals")
	}
	if mixed.CurrenciesByCarID[rub.ID] != "RUB" || mixed.CurrenciesByCarID[eur.ID] != "EUR" {
		t.Fatalf("unexpected currency mapping: %v", mixed.CurrenciesByCarID)
	}
	if len(mixed.Portfolio.Cars) != 2 || len(mixed.Calendar.Events) != 2 {
		t.Fatalf("expected two car rollups and two calendar events, got %d and %d", len(mixed.Portfolio.Cars), len(mixed.Calendar.Events))
	}
	for _, car := range mixed.Portfolio.Cars {
		want := int64(100_000)
		if car.CarID == eur.ID {
			want = 200_000
		}
		if car.CashKopecks.Int64() != want || car.SinkingFund3mKopecks.Int64() != want {
			t.Errorf("car %d cash and reserve = %v, %v; want %d each", car.CarID, car.CashKopecks, car.SinkingFund3mKopecks, want)
		}
	}

	for _, event := range mixed.Calendar.Events {
		want := int64(100_000)
		if event.CarID == eur.ID {
			want = 200_000
		}
		if event.AmountKopecks == nil || int64(*event.AmountKopecks) != want {
			t.Errorf("car %d calendar amount = %v; want %d", event.CarID, event.AmountKopecks, want)
		}
	}

	if err := db.ArchiveCar(ctx, owner.ID, rub.ID); err != nil {
		t.Fatal(err)
	}
	euroOnly := load()
	checkMixedComparison(euroOnly)
	if euroOnly.Portfolio.CashTotalKopecks == nil || euroOnly.Portfolio.CashTotalKopecks.Int64() != 200_000 ||
		euroOnly.Portfolio.Accrual == nil || euroOnly.Portfolio.SinkingFund == nil {
		t.Fatalf("expected single-currency totals for the active EUR car, got %+v", euroOnly.Portfolio)
	}
}
