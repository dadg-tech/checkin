package domain

import (
	"math/big"
	"testing"
)

func TestComputeTcoRatioOfSumsIsNonAdditive(t *testing.T) {
	t.Parallel()
	d1, d2 := int64(10000), int64(2000)
	// Car 1 (F30): 360 days, 10,000 km, fixed 120,000 kop (10,000/mo), variable 200,000 kop (20/km)
	c1 := BuildCarTcoBenchmark(
		1, "BMW F30", "320i", RoleOwner, new("2024-06-01T00:00:00Z"),
		&OwnershipCost{
			From: "2023-06-07", Through: "2024-06-01", Days: 360, DistanceKm: &d1,
			InsuranceKopecks: big.NewInt(120_000),
			FuelWashKopecks:  big.NewInt(150_000),
			ServiceKopecks:   big.NewInt(50_000),
			TiresKopecks:     big.NewInt(0),
			OtherKopecks:     big.NewInt(0),
		},
		&MarketValueChange{AmountKopecks: big.NewInt(60_000)},
		360, &d1, false, nil,
	)
	// Car 2 (G30): 60 days, 2,000 km, fixed 60,000 kop (30,000/mo), variable 100,000 kop (50/km)
	c2 := BuildCarTcoBenchmark(
		2, "BMW G30", "530d", RoleOwner, nil,
		&OwnershipCost{
			From: "2026-10-18", Through: "2026-12-16", Days: 60, DistanceKm: &d2,
			InsuranceKopecks: big.NewInt(60_000),
			FuelWashKopecks:  big.NewInt(80_000),
			ServiceKopecks:   big.NewInt(20_000),
			TiresKopecks:     big.NewInt(0),
			OtherKopecks:     big.NewInt(0),
		},
		nil,
		60, &d2, false, nil,
	)
	// Car 3 (no distance): 30 days, distance nil, variable 90,000 kop — must NOT pollute variable/km numerator!
	c3 := BuildCarTcoBenchmark(
		3, "Weekend", "", RoleEditor, nil,
		&OwnershipCost{
			From: "2026-11-17", Through: "2026-12-16", Days: 30, DistanceKm: nil,
			InsuranceKopecks: big.NewInt(30_000),
			FuelWashKopecks:  big.NewInt(90_000),
			ServiceKopecks:   big.NewInt(0),
			TiresKopecks:     big.NewInt(0),
			OtherKopecks:     big.NewInt(0),
		},
		nil,
		30, nil, false, nil,
	)

	if c1.RightCensored {
		t.Fatal("archived car must not be right-censored")
	}
	if !c2.RightCensored {
		t.Fatal("active car must be right-censored")
	}
	if c1.FixedPerMonthKopecks.Int64() != 10_000 {
		t.Fatalf("c1 fixed/mo = %v, want 10000", c1.FixedPerMonthKopecks)
	}
	if c1.FixedPerMonthWithMarketKopecks.Int64() != 15_000 {
		t.Fatalf("c1 fixed+market/mo = %v, want 15000", c1.FixedPerMonthWithMarketKopecks)
	}
	if c1.VariablePerKmKopecks.Int64() != 20 {
		t.Fatalf("c1 var/km = %v, want 20", c1.VariablePerKmKopecks)
	}
	if c2.VariablePerKmKopecks.Int64() != 50 {
		t.Fatalf("c2 var/km = %v, want 50", c2.VariablePerKmKopecks)
	}

	totals := ComputeTcoRatioOfSums([]GarageCarTcoBenchmark{c1, c2, c3})
	// Non-additive ratio-of-sums for Variable/km:
	// Naive mean of (20, 50) = 35. True ratio-of-sums = (200,000 + 100,000) / (10,000 + 2,000) = 25!
	if totals.VariablePerKmKopecks == nil || totals.VariablePerKmKopecks.Int64() != 25 {
		t.Fatalf("portfolio variable/km = %v, want 25 (ratio-of-sums)", totals.VariablePerKmKopecks)
	}
	// Fixed/mo: (120,000 + 60,000 + 30,000) * 30 / (360 + 60 + 30) = 210,000 * 30 / 450 = 14,000
	if totals.FixedPerMonthKopecks == nil || totals.FixedPerMonthKopecks.Int64() != 14_000 {
		t.Fatalf("portfolio fixed/mo = %v, want 14000", totals.FixedPerMonthKopecks)
	}
	if totals.CarsWithDistance != 2 || totals.CarsWithMarket != 1 || totals.IncludedCars != 3 {
		t.Fatalf("unexpected coverage counts: %+v", totals)
	}

	minY, maxY, warn := ComparisonYearBounds([]GarageCarTcoBenchmark{c1, c2})
	if !warn || minY == nil || maxY == nil || *minY != 2023 || *maxY != 2026 {
		t.Fatalf("expected nominal warning 2023..2026, got %v %v %v", minY, maxY, warn)
	}
}

func TestBuildUnifiedTireAndInsuranceEvents(t *testing.T) {
	t.Parallel()
	today := "2026-03-20"
	until := AddCalendarDays(AddCalendarMonths(today, 3), -1) // 2026-06-19
	winter := WinterTires
	lifespan := int64(40000)
	pace := MileageForecast{km: 3000, days: 90} // ~33.3 km/day

	events, incomplete := BuildUnifiedTireEvents(
		1, "G30", RoleOwner, &winter,
		[]TireUsageSummary{
			{Set: TireSet{Season: WinterTires, TireSetDetails: TireSetDetails{Model: "Michelin X-Ice", LifespanKm: &lifespan}}, UsedKm: 39000},
			{Set: TireSet{Season: SummerTires, TireSetDetails: TireSetDetails{Model: "PS4S", LifespanKm: &lifespan}}, UsedKm: 0},
		},
		pace, today, until,
	)
	if len(events) != 2 {
		t.Fatalf("expected 2 tire events (season + wear), got %d: %+v", len(events), events)
	}
	if len(incomplete) != 1 || incomplete[0].Kind != IncompleteTireMileageMissing {
		t.Fatalf("expected 1 tire_mileage_missing incomplete item, got %+v", incomplete)
	}

	prem := Kopecks(1_200_000)
	insEvents, ins3m, unknown := BuildUnifiedInsuranceEvents(
		1, "G30", RoleOwner,
		[]InsurancePolicy{
			{ID: 1, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Old", EndDate: "2025-04-01", PremiumKopecks: &prem}},
			{ID: 2, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Ingosstrakh", EndDate: "2026-04-10", PremiumKopecks: &prem}},
			{ID: 3, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceKASKO, Company: "Alfa", EndDate: "2026-05-01"}},
		},
		today, until,
	)
	if len(insEvents) != 2 {
		t.Fatalf("expected 2 insurance events, got %d", len(insEvents))
	}
	if ins3m.Int64() != 1_200_000 || unknown != 1 {
		t.Fatalf("unexpected insurance sinking fund: sum=%v unknown=%d", ins3m, unknown)
	}
}
