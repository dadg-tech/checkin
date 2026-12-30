package domain

import (
	"encoding/json"
	"errors"
	"math"
	"reflect"
	"strings"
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
		{"externalId", func(e *TelemetryEvent) { e.ExternalID = "bad\x00id" }},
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

func validOBDTrip() OBDTripIngest {
	started := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	return OBDTripIngest{
		ID:              "trip-1",
		StartedAt:       started,
		AdapterName:     "Adapter",
		DurationSeconds: 300,
		Samples: OBDTripSamples{
			{Timestamp: started, RPM: new(900.0), SpeedKmh: new(20), CoolantTempC: new(80),
				ModuleVoltage: new(13.8), FuelLevelPercent: new(55.0), OdometerKm: new(1000.0)},
		},
		DTCSnapshots: OBDTripDTCSnapshots{{Timestamp: started, Codes: []string{"P0171"}}},
	}
}

func TestOBDTripValidationBoundsAndNUL(t *testing.T) {
	valid := validOBDTrip()
	if normalized := valid; normalized.NormalizeAndValidate() != nil {
		t.Fatalf("valid trip rejected: %v", normalized.NormalizeAndValidate())
	}
	vinWithNUL := "WBA\x00000000000000"
	for _, tc := range []struct {
		field string
		edit  func(*OBDTripIngest)
	}{
		{"id", func(t *OBDTripIngest) { t.ID = "bad\x00id" }},
		{"adapterName", func(t *OBDTripIngest) { t.AdapterName = "bad\x00adapter" }},
		{"vin", func(t *OBDTripIngest) { t.VIN = &vinWithNUL }},
		{"durationSeconds", func(t *OBDTripIngest) { t.DurationSeconds = 31536001 }},
		{"durationSeconds", func(t *OBDTripIngest) { t.DurationSeconds = math.Inf(1) }},
		{"odometerKm", func(t *OBDTripIngest) { t.OdometerKm = new(10000000.0) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].RPM = new(30001.0) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].RPM = new(math.NaN()) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].SpeedKmh = new(1001) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].CoolantTempC = new(-61) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].ModuleVoltage = new(math.Inf(1)) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].FuelLevelPercent = new(math.NaN()) }},
		{"samples", func(t *OBDTripIngest) { t.Samples[0].OdometerKm = new(-1.0) }},
	} {
		trip := validOBDTrip()
		tc.edit(&trip)
		var validation *ValidationError
		if err := trip.NormalizeAndValidate(); !errors.As(err, &validation) || validation.Field != tc.field {
			t.Errorf("expected %s validation error, got %v", tc.field, err)
		}
	}
}

func TestOBDTripRejectsOversizedSlicesBeforeDecode(t *testing.T) {
	var samples strings.Builder
	samples.WriteString(`{"id":"trip-1","startedAt":"2026-12-20T09:00:00Z","adapterName":"A","durationSeconds":1,"samples":[`)
	for i := 0; i <= maxOBDTripSamples; i++ {
		if i > 0 {
			samples.WriteByte(',')
		}
		samples.WriteString(`{"timestamp":"2026-12-20T09:00:00Z"}`)
	}
	samples.WriteString(`],"dtcSnapshots":[]}`)
	var trip OBDTripIngest
	if err := json.Unmarshal([]byte(samples.String()), &trip); err == nil {
		t.Fatal("expected oversized samples to be rejected")
	}

	var snapshots strings.Builder
	snapshots.WriteString(`{"id":"trip-1","startedAt":"2026-12-20T09:00:00Z","adapterName":"A","durationSeconds":1,"samples":[],"dtcSnapshots":[`)
	for i := 0; i <= maxOBDTripDTCSnapshots; i++ {
		if i > 0 {
			snapshots.WriteByte(',')
		}
		snapshots.WriteString(`{"timestamp":"2026-12-20T09:00:00Z","milOn":false,"dtcCount":0,"codes":[],"rawHex":""}`)
	}
	snapshots.WriteString(`]}`)
	if err := json.Unmarshal([]byte(snapshots.String()), &trip); err == nil {
		t.Fatal("expected oversized dtcSnapshots to be rejected")
	}
}

func TestOBDTripAggregatesIgnoreInvalidVoltage(t *testing.T) {
	trip := validOBDTrip()
	started := trip.StartedAt
	trip.Samples = append(trip.Samples,
		OBDTripSample{Timestamp: started, ModuleVoltage: new(2.0), RPM: new(-500.0)},
		OBDTripSample{Timestamp: started, ModuleVoltage: new(12.2)},
	)
	aggregates := trip.Aggregates()
	if aggregates.AvgVoltage == nil || *aggregates.AvgVoltage != 13.0 {
		t.Fatalf("avg voltage = %v, want 13.0", aggregates.AvgVoltage)
	}
	if aggregates.MaxRPM == nil || *aggregates.MaxRPM != 900 {
		t.Fatalf("max rpm = %v, want 900", aggregates.MaxRPM)
	}
}
