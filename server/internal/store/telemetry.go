package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

// Fixed-width UTC timestamps preserve observation order, including fractional seconds.
const telemetryTimeLayout = "2006-01-02T15:04:05.000000000Z"

const telemetryColumns = `id, car_id, source, observed_at, odometer_km, battery_v, fuel_pct,
	dtc_codes, external_id, created_at` + authorColumn

func scanTelemetry(row scanner) (*domain.StoredTelemetryEvent, error) {
	var e domain.StoredTelemetryEvent
	var observedAt, codes string
	var author sql.NullString
	err := row.Scan(&e.ID, &e.CarID, &e.Source, &observedAt, &e.OdometerKm, &e.BatteryV,
		&e.FuelPct, &codes, &e.ExternalID, &e.CreatedAt, &author)
	if err != nil {
		return nil, err
	}
	e.ObservedAt, err = time.Parse(telemetryTimeLayout, observedAt)
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(codes), &e.DTCCodes); err != nil {
		return nil, err
	}
	e.CreatedBy = decodeAuthor(author)
	return &e, nil
}

// IngestTelemetry inserts the event and its garage reading in the same transaction.
func (s *CarRepo) IngestTelemetry(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error) {
	if err := event.NormalizeAndValidate(); err != nil {
		return nil, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return nil, false, err
	}
	actor := s.scope.ActorID
	if actor == 0 {
		actor = s.scope.UserID
	}
	ctx = WithActor(ctx, actor)
	codes, err := json.Marshal(event.DTCCodes)
	if err != nil {
		return nil, false, err
	}
	stored, err := scanTelemetry(tx.QueryRowContext(ctx, `
		INSERT INTO car_telemetry_events (car_id, source, observed_at, odometer_km, battery_v,
		    fuel_pct, dtc_codes, external_id, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, source, external_id) WHERE external_id != '' DO NOTHING
		RETURNING `+telemetryColumns, s.scope.CarID, event.Source, event.ObservedAt.Format(telemetryTimeLayout),
		event.OdometerKm, event.BatteryV, event.FuelPct, string(codes), event.ExternalID, domain.Timestamp(), actor))
	if errors.Is(err, sql.ErrNoRows) && event.ExternalID != "" {
		stored, err = scanTelemetry(tx.QueryRowContext(ctx, `
			SELECT `+telemetryColumns+` FROM car_telemetry_events
			WHERE car_id = ? AND source = ? AND external_id = ?`, s.scope.CarID, event.Source, event.ExternalID))
		if err != nil {
			return nil, false, err
		}
		if stored.CreatedBy == nil || stored.CreatedBy.ID != actor {
			return nil, false, ErrIdempotencyConflict
		}
		return stored, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	// Zero is a valid observation, but the garage journal only accepts positive readings.
	if event.OdometerKm != nil && *event.OdometerKm > 0 {
		if _, _, err := insertManualReading(ctx, tx, s.scope.CarID, *event.OdometerKm, event.ObservedAt.Format(time.DateOnly), ""); err != nil {
			return nil, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return stored, true, nil
}

func (s *GarageRepo) LatestTelemetry(ctx context.Context, scope domain.CarScope) (*domain.StoredTelemetryEvent, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.ForCar(scope).requireCarTx(ctx, tx, false); err != nil {
		return nil, err
	}
	event, err := scanTelemetry(tx.QueryRowContext(ctx, `
		SELECT `+telemetryColumns+` FROM car_telemetry_events
		WHERE car_id = ? ORDER BY observed_at DESC, id DESC LIMIT 1`, scope.CarID))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return event, err
}
