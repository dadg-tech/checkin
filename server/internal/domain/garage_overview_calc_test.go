package domain

import (
	"math/big"
	"reflect"
	"testing"
)

func TestBuildGaragePortfolioCurrencyAndCosts(t *testing.T) {
	const today = "2026-04-05"
	active := GaragePortfolioCar{
		Car: CarOption{ID: 1, Currency: "RUB"}, CashKopecks: big.NewInt(100),
		OdometerKm: 100, LastReadingDate: garageTestPtr(today),
		Forecast: Forecast{TotalKopecks: big.NewInt(4)},
		Ownership: &OwnershipCost{
			FuelWashKopecks: big.NewInt(1), OtherKopecks: big.NewInt(2), ParkingKopecks: big.NewInt(3),
			ServiceKopecks: big.NewInt(4), InsuranceKopecks: big.NewInt(5), TiresKopecks: big.NewInt(6),
		},
		Market: &MarketValueChange{AmountKopecks: big.NewInt(-7)},
	}
	second := active
	second.Car.ID = 2
	second.Ownership = nil
	second.Market = nil
	second.CashKopecks = big.NewInt(25)
	second.Forecast.TotalKopecks = big.NewInt(1)
	archived := GaragePortfolioCar{Car: CarOption{ID: 3, Currency: "EUR", ArchivedAt: garageTestPtr(today)}}

	single, _ := BuildGaragePortfolio("2026-04", today, "2026-07-04", []GaragePortfolioCar{active, second, archived})
	if single.Accrual == nil || single.SinkingFund == nil {
		t.Fatalf("one active currency suppressed the rollup: %+v", single)
	}
	for _, check := range []struct {
		name string
		got  *big.Int
		want int64
	}{
		{"cash", single.CashTotalKopecks, 125},
		{"fuel and wash", single.Accrual.FuelWashKopecks, 1},
		{"other including parking", single.Accrual.OtherKopecks, 5},
		{"service", single.Accrual.ServiceKopecks, 4},
		{"insurance", single.Accrual.InsuranceKopecks, 5},
		{"tires", single.Accrual.TiresKopecks, 6},
		{"accrual total", single.Accrual.TotalKopecks, 21},
		{"market delta", single.Accrual.MarketKopecks, -7},
		{"total with market", single.Accrual.TotalWithMarketKopecks, 14},
		{"three-month fund", single.SinkingFund.Total3mKopecks, 5},
		{"monthly reserve after aggregation", single.SinkingFund.MonthlyReserveKopecks, 2},
		{"first car monthly reserve", single.Cars[0].SinkingFundMonthlyKopecks, 2},
		{"second car monthly reserve", single.Cars[1].SinkingFundMonthlyKopecks, 1},
	} {
		if check.got == nil || check.got.Cmp(big.NewInt(check.want)) != 0 {
			t.Errorf("%s = %v, want %d", check.name, check.got, check.want)
		}
	}
	second.Car.Currency = "EUR"
	multi, _ := BuildGaragePortfolio("2026-04", today, "2026-07-04", []GaragePortfolioCar{active, second, archived})
	if multi.CashTotalKopecks != nil || multi.Accrual != nil || multi.SinkingFund != nil {
		t.Errorf("mixed active currencies produced a rollup: %+v", multi)
	}
	if !reflect.DeepEqual(multi.Cars, single.Cars) || multi.Coverage != single.Coverage {
		t.Errorf("mixed currencies changed per-car values or coverage: %+v", multi)
	}

	benchmarks := []GarageCarTcoBenchmark{
		{CarID: 1, Sparkline: []GarageSparklinePoint{{CashKopecks: big.NewInt(100)}}},
		{CarID: 3, ArchivedAt: archived.Car.ArchivedAt},
	}
	comparison := BuildGarageComparison(GarageCohortAll, nil, nil, benchmarks, map[CarID]string{1: "RUB", 3: "RUB"})
	if comparison.Totals == nil || comparison.SparklineSharedMaxKopecks == nil || comparison.SparklineSharedMaxKopecks.Cmp(big.NewInt(100)) != 0 {
		t.Errorf("single-currency comparison omitted shared values: %+v", comparison)
	}
	comparison = BuildGarageComparison(GarageCohortAll, nil, nil, benchmarks, map[CarID]string{1: "RUB", 3: "EUR"})
	if comparison.Totals != nil || comparison.SparklineSharedMaxKopecks != nil || !reflect.DeepEqual(comparison.Cars, benchmarks) {
		t.Errorf("comparison with a mixed-currency archived car: %+v", comparison)
	}
}

func TestBuildGaragePortfolioMapsForecastToCalendar(t *testing.T) {
	car := GaragePortfolioCar{
		Car:         CarOption{ID: 9, Name: "Car", AccessRole: "owner"},
		CashKopecks: big.NewInt(0),
		Forecast: Forecast{
			Entries: []ForecastEntry{
				{ItemID: 3, Date: "2026-04-10", Title: "Mileage", Reason: "mileage"},
				{ItemID: 1, Date: "2026-04-04", Title: "Overdue", Reason: "overdue"},
				{ItemID: 2, Date: "2026-04-05", Title: "Date", Reason: "date"},
			},
			TotalKopecks: big.NewInt(0), UnknownCount: 2, Incomplete: true,
			Unscheduled: []string{"Brake fluid"}, MissingTarget: []string{"Belt"}, CalendarOnly: []string{"Oil"},
		},
	}
	portfolio, calendar := BuildGaragePortfolio("2026-04", "2026-04-05", "2026-07-04", []GaragePortfolioCar{car})
	wantEvents := []GarageCalendarEvent{
		{ID: "maint:9:1:2026-04-04", CarID: 9, CarName: "Car", AccessRole: "owner", Source: CalendarSourceMaintenance, Trigger: CalendarTriggerOverdue, Date: "2026-04-04", Title: "Overdue", DaysRemaining: garageTestPtr(int64(-1))},
		{ID: "maint:9:2:2026-04-05", CarID: 9, CarName: "Car", AccessRole: "owner", Source: CalendarSourceMaintenance, Trigger: CalendarTriggerDate, Date: "2026-04-05", Title: "Date", DaysRemaining: garageTestPtr(int64(0))},
		{ID: "maint:9:3:2026-04-10", CarID: 9, CarName: "Car", AccessRole: "owner", Source: CalendarSourceMaintenance, Trigger: CalendarTriggerMileage, Date: "2026-04-10", Title: "Mileage", DaysRemaining: garageTestPtr(int64(5))},
	}
	if !reflect.DeepEqual(calendar.Events, wantEvents) {
		t.Errorf("events = %+v, want %+v", calendar.Events, wantEvents)
	}

	wantKinds := []GarageIncompleteKind{IncompleteStaleOdometer, IncompleteUnscheduled, IncompleteMissingTarget, IncompleteCalendarOnly}
	wantTitles := []string{"Устаревший или отсутствующий одометр", "Brake fluid", "Belt", "Oil"}
	if len(calendar.Incomplete) != len(wantKinds) {
		t.Fatalf("incomplete items = %+v", calendar.Incomplete)
	}
	for i, item := range calendar.Incomplete {
		if item.CarID != 9 || item.CarName != "Car" || item.AccessRole != "owner" ||
			item.Kind != wantKinds[i] || item.Title != wantTitles[i] || item.Detail == "" {
			t.Errorf("incomplete item %d = %+v, want kind %s and title %q", i, item, wantKinds[i], wantTitles[i])
		}
	}
	if portfolio.Coverage.MissingOdometerCars != 1 || portfolio.Coverage.SinkingFundCompleteCars != 0 ||
		portfolio.SinkingFund.UnknownCount != 2 || !reflect.DeepEqual(portfolio.SinkingFund.IncompleteCarIDs, []CarID{9}) {
		t.Errorf("coverage = %+v, sinking fund = %+v", portfolio.Coverage, portfolio.SinkingFund)
	}
}

func TestGarageCohortTargets(t *testing.T) {
	windows := []GarageCohortWindow{
		{Days: 0},
		{Days: -1, DistanceKm: garageTestPtr(int64(-1))},
		{Days: 21, DistanceKm: garageTestPtr(int64(350))},
		{Days: 12, DistanceKm: garageTestPtr(int64(600))},
		{Days: 18, DistanceKm: garageTestPtr(int64(100))},
		{Days: 15, DistanceKm: garageTestPtr(int64(0))},
	}
	for _, tt := range []struct {
		mode     GarageCohortMode
		days, km *int64
	}{
		{mode: GarageCohortEqualDays, days: garageTestPtr(int64(12))},
		{mode: GarageCohortEqualKm, km: garageTestPtr(int64(100))},
		{mode: GarageCohortAll},
		{mode: GarageCohortMonth},
	} {
		t.Run(string(tt.mode), func(t *testing.T) {
			days, km := GarageCohortTargets(tt.mode, windows)
			if !reflect.DeepEqual(days, tt.days) || !reflect.DeepEqual(km, tt.km) {
				t.Errorf("targets for %s: days = %v, km = %v", tt.mode, days, km)
			}
			if days, km := GarageCohortTargets(tt.mode, windows[:2]); days != nil || km != nil {
				t.Errorf("invalid windows produced targets: days = %v, km = %v", days, km)
			}
		})
	}
}

func garageTestPtr[T any](v T) *T { return &v }
