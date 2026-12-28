package domain

import "testing"

func TestCalculateEVStats(t *testing.T) {
	t.Parallel()
	wh := func(v int64) *int64 { return &v }
	ct := func(v ChargingType) *ChargingType { return &v }
	odo := func(v int64) *int64 { return &v }
	soh := func(v float64) *float64 { return &v }
	stats := CalculateEVStats([]EVStatsEntry{
		{Date: "2026-01-01", Category: Fuel, AmountKopecks: 25000, EnergyWh: wh(10000), ChargingType: ct(ChargingHomeNight), OdometerKm: odo(1000), BatterySoHPct: soh(92)},
		{Date: "2026-01-05", Category: Fuel, AmountKopecks: 30000, EnergyWh: wh(5000), ChargingType: ct(ChargingDCFast), OdometerKm: odo(1100), BatterySoHPct: soh(90)},
		{Date: "2026-01-06", Category: Fuel, AmountKopecks: 50000, OdometerKm: odo(1100)},
	})
	if stats.ChargingCount != 2 || stats.TotalEnergyWh != 15000 || stats.TotalKwh != 15 ||
		stats.DistanceKm != 100 || stats.AverageKwhPer100Km == nil || *stats.AverageKwhPer100Km != 15 {
		t.Fatalf("energy stats = %+v", stats)
	}
	if stats.TotalChargingKopecks != 55000 || stats.TotalFuelKopecks != 50000 ||
		stats.CostPerKwhKopecks == nil || *stats.CostPerKwhKopecks != 3667 ||
		stats.ElectricCostPerKmKopecks == nil || *stats.ElectricCostPerKmKopecks != 550 ||
		stats.FuelCostPerKmKopecks == nil || *stats.FuelCostPerKmKopecks != 500 {
		t.Fatalf("cost stats = %+v", stats)
	}
	if stats.LatestBatterySoHPct == nil || *stats.LatestBatterySoHPct != 90 {
		t.Fatalf("soh = %v", stats.LatestBatterySoHPct)
	}
	if len(stats.Tariffs) != 2 || stats.Tariffs[0].ChargingType != ChargingHomeNight ||
		stats.Tariffs[0].CostPerKwhKopecks == nil || *stats.Tariffs[0].CostPerKwhKopecks != 2500 ||
		stats.Tariffs[1].ChargingType != ChargingDCFast ||
		stats.Tariffs[1].CostPerKwhKopecks == nil || *stats.Tariffs[1].CostPerKwhKopecks != 6000 {
		t.Fatalf("tariffs = %+v", stats.Tariffs)
	}
}

func TestCalculateEVStatsWithoutDistanceOrNegativeRefunds(t *testing.T) {
	t.Parallel()
	wh := int64(4000)
	ct := ChargingACPublic
	stats := CalculateEVStats([]EVStatsEntry{
		{Date: "2026-02-01", Category: Fuel, AmountKopecks: 12000, EnergyWh: &wh, ChargingType: &ct},
		{Date: "2026-02-02", Category: Fuel, AmountKopecks: 3000, EnergyWh: &wh, ChargingType: &ct, Refund: true},
	})
	if stats.TotalEnergyWh != 0 || stats.TotalChargingKopecks != 9000 || stats.AverageKwhPer100Km != nil ||
		stats.ElectricCostPerKmKopecks != nil || stats.CostPerKwhKopecks != nil {
		t.Fatalf("refund/no-distance stats = %+v", stats)
	}
	if stats.ChargingCount != 1 || len(stats.Tariffs) != 1 || stats.Tariffs[0].EnergyKwh != 0 {
		t.Fatalf("tariffs = %+v", stats.Tariffs)
	}
}

func TestNormalizeTripAndPowertrainEnums(t *testing.T) {
	t.Parallel()
	if p, err := NormalizeTripPurpose(""); err != nil || p != TripPurposePersonal {
		t.Fatalf("purpose default = %q, %v", p, err)
	}
	if s, err := NormalizeTripSource(""); err != nil || s != TripSourceManual {
		t.Fatalf("source default = %q, %v", s, err)
	}
	if p, err := NormalizePowertrain(""); err != nil || p != PowertrainICE {
		t.Fatalf("powertrain default = %q, %v", p, err)
	}
	if _, err := NormalizeTripPurpose("commute"); err == nil {
		t.Fatal("expected invalid purpose rejection")
	}
	if _, err := NormalizeTripSource("gps"); err == nil {
		t.Fatal("expected invalid source rejection")
	}
	if _, err := NormalizePowertrain("diesel"); err == nil {
		t.Fatal("expected invalid powertrain rejection")
	}
}
