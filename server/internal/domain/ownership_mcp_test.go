package domain

import (
	"math/big"
	"testing"
)

func TestOwnershipCostRatesMatchWeb(t *testing.T) {
	t.Parallel()
	distance := int64(200)
	cost := &OwnershipCost{
		From: "2024-02-01", Through: "2024-02-29", Days: 29, DistanceKm: &distance,
		FuelWashKopecks: big.NewInt(40_000), ParkingKopecks: big.NewInt(2_300), ServiceKopecks: big.NewInt(150_000),
		TiresKopecks: big.NewInt(50_000), InsuranceKopecks: big.NewInt(65_000),
		OtherKopecks: big.NewInt(5_100), TireSets: 1,
	}
	rates := OwnershipCostRates(cost, nil)
	if rates.RunningKopecks.String() != "47400" || rates.MaintenanceKopecks.String() != "265000" ||
		rates.TotalKopecks.String() != "312400" || rates.CostPerKmKopecks.String() != "1562" ||
		rates.CostPerDayKopecks.String() != "10772" {
		t.Fatalf("rates = %+v", rates)
	}
	negative := OwnershipCostRates(cost, big.NewInt(-622_500))
	if negative.TotalKopecks.String() != "-310100" || negative.CostPerKmKopecks.String() != "-1551" ||
		negative.CostPerDayKopecks.String() != "-10693" {
		t.Fatalf("negative rates = %+v", negative)
	}
	cost.DistanceKm = nil
	noDistance := OwnershipCostRates(cost, nil)
	if noDistance.CostPerKmKopecks != nil || noDistance.TotalKopecks.String() != "312400" {
		t.Fatalf("no distance rates = %+v", noDistance)
	}
	empty := OwnershipCostRates(nil, nil)
	if empty.TotalKopecks.Sign() != 0 || empty.CostPerKmKopecks != nil || empty.CostPerDayKopecks != nil {
		t.Fatalf("empty rates = %+v", empty)
	}
	veryLarge := big.NewInt(0)
	veryLarge.SetString("18000000000000000000", 10)
	cost.DistanceKm = &distance
	huge := OwnershipCostRates(&OwnershipCost{Days: 1, DistanceKm: &distance, FuelWashKopecks: veryLarge}, nil)
	if huge.TotalKopecks.String() != "18000000000000000000" || huge.CostPerKmKopecks.String() != "90000000000000000" {
		t.Fatalf("huge rates = %+v", huge)
	}
}

func TestOwnershipMarketChangeMatchesWeb(t *testing.T) {
	t.Parallel()
	distance := int64(200)
	cost := &OwnershipCost{From: "2024-02-01", Through: "2024-02-29", Days: 29, DistanceKm: &distance}
	quotes := []MarketValueQuote{
		{Month: "2023-12", PriceKopecks: 131_000_000},
		{Month: "2024-01", PriceKopecks: 130_000_000},
		{Month: "2024-02", PriceKopecks: 129_000_000},
	}
	change := OwnershipMarketChange(cost, false, "2024-03", []MarketValueQuote{quotes[2], quotes[0], quotes[1]})
	if change == nil || change.AmountKopecks.String() != "1000000" || change.FromMonth != "2024-01" ||
		change.ThroughMonth != "2024-02" || change.Projected || change.StartPriceKopecks != 130_000_000 ||
		change.EndPriceKopecks != 129_000_000 {
		t.Fatalf("change = %+v", change)
	}
	march := &OwnershipCost{From: "2024-03-01", Through: "2024-03-10", Days: 10, DistanceKm: &distance}
	projected := OwnershipMarketChange(march, false, "2024-03", quotes)
	if projected == nil || projected.AmountKopecks.String() != "333333" || projected.FromMonth != "2023-12" ||
		projected.ThroughMonth != "2024-02" || !projected.Projected {
		t.Fatalf("projected = %+v", projected)
	}
	rising := []MarketValueQuote{quotes[1], {Month: "2024-02", PriceKopecks: 130_000_003}}
	if got := OwnershipMarketChange(march, false, "2024-03", rising); got == nil || got.AmountKopecks.String() != "-1" {
		t.Fatalf("rising = %+v", got)
	}
	if got := OwnershipMarketChange(march, false, "2024-04", quotes); got != nil {
		t.Fatalf("future current month = %+v", got)
	}
	if got := OwnershipMarketChange(march, true, "2024-03", quotes); got != nil {
		t.Fatalf("stale = %+v", got)
	}
	if got := OwnershipMarketChange(cost, false, "2024-03", quotes[2:]); got != nil {
		t.Fatalf("single quote = %+v", got)
	}
	long := &OwnershipCost{From: "2020-01-01", Through: "2024-03-10", Days: 1531}
	if got := OwnershipMarketChange(long, false, "2024-03", quotes); got != nil {
		t.Fatalf("long projection = %+v", got)
	}
	if got := OwnershipMarketChange(nil, false, "2024-03", quotes); got != nil {
		t.Fatalf("nil cost = %+v", got)
	}
}

func TestExpenseForecastMonthsFixed(t *testing.T) {
	t.Parallel()
	base := big.NewInt(100_000)
	decAmount, febAmount, marAmount := Kopecks(250_000), Kopecks(500_000), Kopecks(100_000)
	forecast := Forecast{
		AsOf: "2026-12-15", Until: "2027-03-14",
		Entries: []ForecastEntry{
			{ItemID: 1, Title: "Техосмотр", Date: "2026-12-20", AmountKopecks: &decAmount},
			{ItemID: 2, Title: "Без цены", Date: "2027-01-10"},
			{ItemID: 3, Title: "Тормоза", Date: "2027-02-01", AmountKopecks: &febAmount},
			{ItemID: 4, Title: "Масло", Date: "2027-03-14", AmountKopecks: &marAmount},
		},
	}
	months := ExpenseForecastMonths(base, forecast)
	if len(months) != 4 {
		t.Fatalf("months = %+v", months)
	}
	want := []struct {
		month, total string
		unknown      int
	}{
		{"2026-12", "350000", 0}, {"2027-01", "100000", 1},
		{"2027-02", "600000", 0}, {"2027-03", "200000", 0},
	}
	for i, w := range want {
		got := months[i]
		if got.Month != w.month || got.TotalKopecks.String() != w.total || got.UnknownCount != w.unknown ||
			got.RecurringBaseKopecks == nil || got.RecurringBaseKopecks.String() != "100000" {
			t.Fatalf("month %d = %+v, want %+v", i, got, w)
		}
	}
	if base.String() != "100000" || decAmount != 250_000 {
		t.Fatal("inputs mutated")
	}
	withoutBase := ExpenseForecastMonths(nil, forecast)
	if withoutBase[0].RecurringBaseKopecks != nil || withoutBase[0].TotalKopecks.String() != "250000" ||
		withoutBase[1].TotalKopecks.String() != "0" || withoutBase[1].UnknownCount != 1 {
		t.Fatalf("without base = %+v", withoutBase)
	}
	if got := ExpenseForecastMonths(base, Forecast{}); len(got) != 0 {
		t.Fatalf("empty forecast = %+v", got)
	}
}
