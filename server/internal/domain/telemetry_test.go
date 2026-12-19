package domain

import (
	"errors"
	"math"
	"reflect"
	"testing"
	"time"
)

func TestTelemetryValidation(t *testing.T) {
	observedAt := time.Date(2026, 10, 1, 2, 3, 4, 5, time.FixedZone("+03", 3*3600))
	valid := TelemetryEvent{
		Source: TelemetryOBD2, ObservedAt: observedAt, OdometerKm: new(int64(0)),
		BatteryV: new(4.0), FuelPct: new(100.0), DTCCodes: []string{" p0171 ", "u0100"}, ExternalID: " abc ",
	}
	normalized := valid
	if err := normalized.NormalizeAndValidate(); err != nil {
		t.Fatal(err)
	}
	if normalized.ObservedAt.Location() != time.UTC || !normalized.ObservedAt.Equal(observedAt) ||
		normalized.ExternalID != "abc" || !reflect.DeepEqual(normalized.DTCCodes, []string{"P0171", "U0100"}) ||
		valid.DTCCodes[0] != " p0171 " {
		t.Fatalf("unexpected normalization: %+v", normalized)
	}

	for _, tc := range []struct {
		field string
		edit  func(*TelemetryEvent)
	}{
		{"source", func(e *TelemetryEvent) { e.Source = "other" }},
		{"observedAt", func(e *TelemetryEvent) { e.ObservedAt = time.Time{} }},
		{"odometerKm", func(e *TelemetryEvent) { e.OdometerKm = new(int64(-1)) }},
		{"odometerKm", func(e *TelemetryEvent) { e.OdometerKm = new(int64(10000000)) }},
		{"batteryV", func(e *TelemetryEvent) { e.BatteryV = new(3.99) }},
		{"batteryV", func(e *TelemetryEvent) { e.BatteryV = new(30.01) }},
		{"batteryV", func(e *TelemetryEvent) { e.BatteryV = new(math.NaN()) }},
		{"fuelPct", func(e *TelemetryEvent) { e.FuelPct = new(-0.01) }},
		{"fuelPct", func(e *TelemetryEvent) { e.FuelPct = new(101.0) }},
		{"dtcCodes", func(e *TelemetryEvent) { e.DTCCodes = []string{"P4134"} }},
		{"dtcCodes", func(e *TelemetryEvent) { e.DTCCodes = make([]string, 33) }},
	} {
		event := valid
		tc.edit(&event)
		var validation *ValidationError
		if err := event.NormalizeAndValidate(); !errors.As(err, &validation) || validation.Field != tc.field {
			t.Errorf("expected %s validation error, got %v", tc.field, err)
		}
	}
}
