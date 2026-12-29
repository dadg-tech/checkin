package store

import (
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
