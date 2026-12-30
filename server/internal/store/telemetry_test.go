package store

import (
	"errors"
	"math"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestTelemetryIdempotencyAndLatest(t *testing.T) {
	db := openStoreForCarTest(t)
	s := provisionTestCar(t, db, 123456789)
	ctx := t.Context()
	empty, err := db.LatestTelemetry(ctx, s.scope)
	if err != nil || empty != nil {
		t.Fatalf("empty latest = %+v, %v", empty, err)
	}
	at := time.Date(2026, 8, 12, 13, 0, 0, 0, time.UTC)
	event := domain.TelemetryEvent{Source: domain.TelemetryWiCAN, ObservedAt: at.Add(time.Nanosecond),
		OdometerKm: new(int64(600)), DTCCodes: []string{"p0171"}, ExternalID: "1"}
	first, created, err := s.IngestTelemetry(ctx, event)
	if err != nil || !created || first.DTCCodes[0] != "P0171" || first.CreatedBy == nil || first.CreatedBy.ID != s.scope.UserID {
		t.Fatalf("insert = %+v, %v, %v", first, created, err)
	}
	event.OdometerKm = new(int64(1000))
	replayed, created, err := s.IngestTelemetry(ctx, event)
	if err != nil || created || replayed.ID != first.ID || *replayed.OdometerKm != 600 {
		t.Fatalf("replay = %+v, %v, %v", replayed, created, err)
	}
	for _, e := range []domain.TelemetryEvent{
		{Source: domain.TelemetryOBD2, ExternalID: "1", ObservedAt: at, OdometerKm: new(int64(0))},
		{Source: domain.TelemetryWiCAN, ObservedAt: at.Add(-24 * time.Hour), OdometerKm: new(int64(500))},
		{Source: domain.TelemetryWiCAN, ObservedAt: at},
	} {
		if _, created, err := s.IngestTelemetry(ctx, e); err != nil || !created {
			t.Fatalf("independent event = %v, %v", created, err)
		}
	}
	latest, err := db.LatestTelemetry(ctx, s.scope)
	if err != nil || latest.ID != first.ID {
		t.Fatalf("latest = %+v, %v", latest, err)
	}
	readings, err := s.Readings(ctx)
	if err != nil || len(readings) != 2 || readings[0].OdometerKm != 600 || readings[1].OdometerKm != 500 {
		t.Fatalf("readings = %+v, %v", readings, err)
	}
	car, err := s.Car(ctx)
	if err != nil || car.OdometerKm != 600 {
		t.Fatalf("car = %+v, %v", car, err)
	}
	other := provisionTestCar(t, db, 912345)
	otherEvent, created, err := other.IngestTelemetry(ctx, event)
	if err != nil || !created || otherEvent.CarID != other.scope.CarID {
		t.Fatalf("other car = %+v, %v, %v", otherEvent, created, err)
	}
}

func obdFixtureTrip(id string, started time.Time) domain.OBDTripIngest {
	ended := started.Add(5 * time.Minute)
	vin := "WBA00000000000000"
	rpm1, rpm2 := 900.0, 3200.0
	speed1, speed2 := 20, 96
	coolant1, coolant2 := 78, 92
	fuel := 55.0
	voltage1, voltage2 := 13.8, 14.1
	odometer := 12345.4
	second := started.Add(30 * time.Second)
	return domain.OBDTripIngest{
		ID:              id,
		StartedAt:       started,
		EndedAt:         &ended,
		VIN:             &vin,
		AdapterName:     "Vgate iCar Pro",
		IsAutoDetected:  false,
		DurationSeconds: 300,
		Samples: []domain.OBDTripSample{
			{
				Timestamp: started, RPM: &rpm1, SpeedKmh: &speed1, CoolantTempC: &coolant1,
				FuelLevelPercent: &fuel, ModuleVoltage: &voltage1,
				RawHex: map[string]string{"010C": "1AF8"},
			},
			{
				Timestamp: second, RPM: &rpm2, SpeedKmh: &speed2, CoolantTempC: &coolant2,
				FuelLevelPercent: &fuel, ModuleVoltage: &voltage2, OdometerKm: &odometer,
				RawHex: map[string]string{},
			},
		},
		DTCSnapshots: []domain.OBDTripDTCSnapshot{
			{
				Timestamp: second, MilOn: true, DTCCount: 3,
				Codes: []string{"p0171", "U0100", "bad"}, RawHex: "43010171020000",
			},
		},
	}
}

func TestOBDTripIngestReadAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	started := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	trip := obdFixtureTrip("11111111-2222-3333-4444-555555555555", started)

	stored, created, err := car.IngestOBDTrip(ctx, trip)
	if err != nil || !created {
		t.Fatalf("ingest trip: created=%t err=%v", created, err)
	}
	if stored.ID <= 0 || stored.CarID != car.scope.CarID || stored.ExternalID != trip.ID ||
		stored.SampleCount != 2 || stored.DTCCount != 2 || stored.CreatedBy == nil ||
		stored.CreatedBy.ID != car.scope.UserID || stored.TelemetryEventID == nil ||
		!stored.StartedAt.Equal(started) || stored.EndedAt == nil ||
		!stored.EndedAt.Equal(started.Add(5*time.Minute)) || stored.VIN != "WBA00000000000000" ||
		stored.AdapterName != "Vgate iCar Pro" || stored.DurationSeconds != 300 ||
		stored.OdometerKm == nil || *stored.OdometerKm != 12345 {
		t.Fatalf("stored trip = %+v", stored)
	}
	if stored.MaxRPM == nil || *stored.MaxRPM != 3200 || stored.MaxSpeedKmh == nil || *stored.MaxSpeedKmh != 96 ||
		stored.MaxCoolantC == nil || *stored.MaxCoolantC != 92 || stored.MinCoolantC == nil || *stored.MinCoolantC != 78 ||
		stored.AvgVoltage == nil || math.Abs(*stored.AvgVoltage-13.95) > 1e-9 {
		t.Fatalf("trip aggregates = %+v", stored)
	}

	latest, err := db.LatestTelemetry(ctx, car.scope)
	if err != nil || latest == nil || latest.Source != domain.TelemetryOBD2 || latest.ExternalID != trip.ID ||
		latest.OdometerKm == nil || *latest.OdometerKm != 12345 || latest.BatteryV == nil || *latest.BatteryV != 14.1 ||
		latest.FuelPct == nil || *latest.FuelPct != 55 || len(latest.DTCCodes) != 2 ||
		latest.DTCCodes[0] != "P0171" || latest.DTCCodes[1] != "U0100" {
		t.Fatalf("summary telemetry = %+v, err=%v", latest, err)
	}
	drafts, err := car.DTCDrafts(ctx)
	if err != nil || len(drafts) != 2 {
		t.Fatalf("dtc drafts = %+v, err=%v", drafts, err)
	}
	readings, err := car.Readings(ctx)
	if err != nil || len(readings) != 1 || readings[0].OdometerKm != 12345 {
		t.Fatalf("odometer readings = %+v, err=%v", readings, err)
	}

	replay, created, err := car.IngestOBDTrip(ctx, trip)
	if err != nil || created || replay.ID != stored.ID {
		t.Fatalf("replay trip: %+v, created=%t err=%v", replay, created, err)
	}
	if drafts, err := car.DTCDrafts(ctx); err != nil || len(drafts) != 2 {
		t.Fatalf("drafts after replay = %+v, err=%v", drafts, err)
	}
	if readings, err := car.Readings(ctx); err != nil || len(readings) != 1 {
		t.Fatalf("readings after replay = %+v, err=%v", readings, err)
	}

	newer := obdFixtureTrip("22222222-3333-4444-5555-666666666666", started.Add(24*time.Hour))
	if second, created, err := car.IngestOBDTrip(ctx, newer); err != nil || !created {
		t.Fatalf("ingest second trip: %+v, created=%t err=%v", second, created, err)
	}
	trips, err := car.OBDTrips(ctx, 0)
	if err != nil || len(trips) != 2 || trips[0].ExternalID != newer.ID || trips[1].ID != stored.ID {
		t.Fatalf("trip list = %+v, err=%v", trips, err)
	}
	limited, err := car.OBDTrips(ctx, 1)
	if err != nil || len(limited) != 1 || limited[0].ExternalID != newer.ID {
		t.Fatalf("limited trip list = %+v, err=%v", limited, err)
	}

	detail, err := car.OBDTrip(ctx, stored.ID)
	if err != nil || len(detail.Samples) != 2 || detail.Samples[1].RPM == nil || *detail.Samples[1].RPM != 3200 ||
		len(detail.DTCSnapshots) != 1 || len(detail.DTCSnapshots[0].Codes) != 3 || detail.ExternalID != trip.ID {
		t.Fatalf("trip detail = %+v, err=%v", detail, err)
	}

	other := provisionTestCar(t, db, 912345)
	if otherTrips, err := other.OBDTrips(ctx, 0); err != nil || len(otherTrips) != 0 {
		t.Fatalf("foreign car trip list = %+v, err=%v", otherTrips, err)
	}
	if _, err := other.OBDTrip(ctx, stored.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign car trip detail err = %v", err)
	}
	if err := db.ArchiveCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	third := obdFixtureTrip("33333333-4444-5555-6666-777777777777", started.Add(48*time.Hour))
	if _, _, err := car.IngestOBDTrip(ctx, third); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived car ingest err = %v", err)
	}
}

func TestOBDTripRejectsConflictingSummaryTelemetry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	started := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	trip := obdFixtureTrip("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", started)
	if _, created, err := car.IngestTelemetry(ctx, domain.TelemetryEvent{
		Source: domain.TelemetryOBD2, ObservedAt: started, OdometerKm: new(int64(999999)), ExternalID: trip.ID,
	}); err != nil || !created {
		t.Fatalf("seed telemetry: created=%t err=%v", created, err)
	}
	if _, _, err := car.IngestOBDTrip(ctx, trip); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("conflicting trip err = %v", err)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM car_obd_trips WHERE car_id = ?`, car.scope.CarID); count != 0 {
		t.Fatalf("trip rows after conflict = %d", count)
	}
}

func TestAutomationTelemetryScopeMigrationPreservesLastUsedAt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 150)
	if _, err := provider.DownTo(ctx, 149); err != nil {
		t.Fatalf("down to 00149: %v", err)
	}
	car := provisionTestCar(t, db, 123456789)
	t.Cleanup(func() {
		_, _ = provider.Up(ctx)
	})
	now := time.Now().Unix()
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO automation_tokens (user_id, car_id, name, digest, created_at, expires_at, scope, last_used_at)
		VALUES (?, ?, 'legacy', ?, ?, ?, 'widget', 42)`,
		car.scope.UserID, car.scope.CarID, []byte{7}, now-10, now+1000); err != nil {
		t.Fatalf("insert legacy token before 00150: %v", err)
	}
	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("up through 00150: %v", err)
	}
	if lastUsed := migrationValue[int64](t, db, `SELECT last_used_at FROM automation_tokens WHERE name = 'legacy'`); lastUsed != 42 {
		t.Fatalf("last_used_at after 00150 = %d, want 42", lastUsed)
	}
	token, err := db.IssueAutomationToken(ctx, car.scope, "OBD", domain.AutomationTelemetry, []byte{8}, time.Now())
	if err != nil || token.Scope != domain.AutomationTelemetry {
		t.Fatalf("issue telemetry token after 00150 = %+v, err=%v", token, err)
	}
	if _, err := provider.DownTo(ctx, 149); err != nil {
		t.Fatalf("down through 00150: %v", err)
	}
	if lastUsed := migrationValue[int64](t, db, `SELECT last_used_at FROM automation_tokens WHERE name = 'legacy'`); lastUsed != 42 {
		t.Fatalf("last_used_at after down 00150 = %d, want 42", lastUsed)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM automation_tokens WHERE scope = 'telemetry'`); count != 0 {
		t.Fatalf("telemetry tokens after down 00150 = %d", count)
	}
}
