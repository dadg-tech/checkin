package domain

import (
	"strings"
	"testing"
)

func TestNormalizeCarCheatSheet(t *testing.T) {
	t.Parallel()
	sheet := CarCheatSheet{
		Fluids: CarCheatSheetFluids{
			EngineOil:    "  5W-30  ",
			Transmission: " ATF 8 ",
			Coolant:      " G12++ ",
			BrakeFluid:   " DOT 4 ",
		},
		Wheels: CarCheatSheetWheels{
			PressureFront:  " 2.4 ",
			PressureRear:   " 2.6 ",
			PressureLoaded: " 2.9 ",
			LugTorqueNm:    " 140 ",
			Fasteners:      " M14x1.5 ",
		},
		Wipers: CarCheatSheetWipers{
			Driver:    " 600 ",
			Passenger: " 600 ",
			Rear:      " 350 ",
			Mount:     " hook ",
		},
		Battery: CarCheatSheetBattery{
			CapacityAh: " 92 ",
			CCA:        " 680 ",
			Type:       " agm ",
			Polarity:   " прямая ",
			Dimensions: " 315x175x190 ",
		},
		Bulbs: CarCheatSheetBulbs{
			LowBeam:    " H7 ",
			HighBeam:   " H7 ",
			Fog:        " H11 ",
			TurnSignal: " PY21W ",
		},
	}
	if err := NormalizeCarCheatSheet(&sheet); err != nil {
		t.Fatal(err)
	}
	if sheet.Fluids.EngineOil != "5W-30" || sheet.Fluids.Transmission != "ATF 8" ||
		sheet.Wheels.Fasteners != "M14x1.5" || sheet.Battery.Type != "agm" ||
		sheet.Bulbs.TurnSignal != "PY21W" {
		t.Fatalf("unexpected normalized sheet: %+v", sheet)
	}
	for _, sheetType := range []string{"", "agm", "efb", "standard"} {
		valid := sheet
		valid.Battery.Type = sheetType
		if err := NormalizeCarCheatSheet(&valid); err != nil {
			t.Fatalf("battery type %q rejected: %v", sheetType, err)
		}
	}
	for _, tc := range []struct {
		name  string
		edit  func(*CarCheatSheet)
		field string
	}{
		{"long engine oil", func(s *CarCheatSheet) { s.Fluids.EngineOil = strings.Repeat("я", 121) }, "fluids.engineOil"},
		{"long transmission", func(s *CarCheatSheet) { s.Fluids.Transmission = strings.Repeat("x", 121) }, "fluids.transmission"},
		{"newline coolant", func(s *CarCheatSheet) { s.Fluids.Coolant = "G12\nplus" }, "fluids.coolant"},
		{"carriage return brake fluid", func(s *CarCheatSheet) { s.Fluids.BrakeFluid = "DOT 4\r" }, "fluids.brakeFluid"},
		{"control char", func(s *CarCheatSheet) { s.Fluids.BrakeFluid = "DOT\x00 4" }, "fluids.brakeFluid"},
		{"delete control", func(s *CarCheatSheet) { s.Wheels.PressureFront = "2.4\x7f" }, "wheels.pressureFront"},
		{"line separator", func(s *CarCheatSheet) { s.Wipers.Driver = "600\u2028" }, "wipers.driver"},
		{"long battery capacity", func(s *CarCheatSheet) { s.Battery.CapacityAh = strings.Repeat("9", 121) }, "battery.capacityAh"},
		{"long bulb", func(s *CarCheatSheet) { s.Bulbs.TurnSignal = strings.Repeat("W", 121) }, "bulbs.turnSignal"},
		{"invalid battery type", func(s *CarCheatSheet) { s.Battery.Type = "lithium" }, "battery.type"},
		{"uppercase battery type", func(s *CarCheatSheet) { s.Battery.Type = "AGM" }, "battery.type"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			invalid := sheet
			tc.edit(&invalid)
			if err := NormalizeCarCheatSheet(&invalid); validationField(err) != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestParseTankVolumeLiters(t *testing.T) {
	for _, tc := range []struct {
		raw  string
		want float64
	}{
		{" 60 ", 60}, {"60 л", 60}, {"60.5", 60.5}, {"60,5 л", 60.5}, {"300", 300},
		{"", 0}, {"л 60", 0}, {"-60", 0}, {"0", 0}, {"300.1 л", 0}, {"NaN", 0},
	} {
		t.Run(tc.raw, func(t *testing.T) {
			got := ParseTankVolumeLiters(tc.raw)
			if tc.want == 0 && got != nil || tc.want != 0 && (got == nil || *got != tc.want) {
				t.Fatalf("volume = %v, want %v", got, tc.want)
			}
		})
	}
	sheet := CarCheatSheet{Fluids: CarCheatSheetFluids{FuelTankLiters: " 60,5 л "}}
	if err := NormalizeCarCheatSheet(&sheet); err != nil || sheet.Fluids.FuelTankLiters != "60,5 л" {
		t.Fatalf("normalized volume = %q, %v", sheet.Fluids.FuelTankLiters, err)
	}
}

func TestEnrichFuelStats(t *testing.T) {
	stats := FuelStats{AvgLitersPer100Km: new(9.2)}
	EnrichFuelStats(&stats, new(60.0), new(8.0))
	if stats.ConsumptionAnomalyPercent != nil || stats.EstimatedRangeKm == nil || *stats.EstimatedRangeKm != 652 {
		t.Fatalf("exactly 15%% above norm: %+v", stats)
	}
	stats.AvgLitersPer100Km = new(13.8)
	EnrichFuelStats(&stats, new(60.0), new(12.0))
	if stats.ConsumptionAnomalyPercent != nil {
		t.Fatalf("rounded float at the exact threshold: %+v", stats)
	}
	stats.AvgLitersPer100Km = new(10.0)
	EnrichFuelStats(&stats, new(60.0), new(8.0))
	if stats.ConsumptionAnomalyPercent == nil || *stats.ConsumptionAnomalyPercent != 25 || *stats.EstimatedRangeKm != 600 {
		t.Fatalf("above norm: %+v", stats)
	}
	stats.AvgLitersPer100Km = nil
	EnrichFuelStats(&stats, new(60.0), new(8.04))
	if *stats.Baseline90dLitersPer100Km != 8 || *stats.EstimatedRangeKm != 750 || stats.ConsumptionAnomalyPercent != nil {
		t.Fatalf("range from baseline: %+v", stats)
	}
	EnrichFuelStats(&stats, nil, nil)
	if stats.EstimatedRangeKm != nil || stats.TankVolumeLiters != nil || stats.Baseline90dLitersPer100Km != nil {
		t.Fatalf("empty inputs preserved derived stats: %+v", stats)
	}
}
