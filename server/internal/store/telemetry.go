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

func (s *GarageRepo) LatestTelemetry(ctx context.Context, scope domain.CarScope, mileageOnly ...bool) (*domain.StoredTelemetryEvent, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.ForCar(scope).requireCarTx(ctx, tx, false); err != nil {
		return nil, err
	}
	capture := len(mileageOnly) > 0 && mileageOnly[0]
	event, err := scanTelemetry(tx.QueryRowContext(ctx, `
		SELECT `+telemetryColumns+` FROM car_telemetry_events
		WHERE car_id = ? AND (source = ?) = ? ORDER BY observed_at DESC, id DESC LIMIT 1`,
		scope.CarID, domain.TelemetryHomeAssistant, capture))
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return event, err
}

func (s *AutomationRepo) captureMileageObservation(ctx context.Context, tx *sql.Tx, km, currentKm int64, date string, observedAt time.Time, key string) error {
	now := time.Now()
	if observedAt.Before(now.Add(-24*time.Hour)) || observedAt.After(now.Add(5*time.Minute)) {
		return &domain.ValidationError{Field: "observedAt", Message: "Передайте время замера за последние 24 часа."}
	}
	var lastReadingDate sql.NullString
	if err := tx.QueryRowContext(ctx, "SELECT odometer_updated_at FROM cars WHERE id = ?", s.scope.CarID).Scan(&lastReadingDate); err != nil {
		return err
	}
	lastDate, err := time.Parse(time.DateOnly, lastReadingDate.String)
	if err != nil || currentKm <= 0 {
		return &domain.ValidationError{Field: "odometerKm", Message: "Сначала запишите текущий пробег вручную."}
	}
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return err
	}
	if day.Before(lastDate) {
		return &domain.ValidationError{Field: "observedAt", Message: "Время замера раньше последней записи пробега."}
	}
	days := max(1, int64(day.Sub(lastDate)/(24*time.Hour)))
	if km-currentKm > 1500*days {
		return &domain.ValidationError{Field: "odometerKm", Message: "Пробег вырос слишком резко. Проверьте показание и запишите его вручную."}
	}
	if err := s.checkJournalMileageTiming(ctx, tx, observedAt, lastReadingDate.String); err != nil {
		return err
	}
	timestamp := observedAt.UTC().Format(telemetryTimeLayout)
	var newest sql.NullString
	if err := tx.QueryRowContext(ctx, `SELECT MAX(observed_at) FROM car_telemetry_events WHERE car_id = ? AND source = ?`,
		s.scope.CarID, domain.TelemetryHomeAssistant).Scan(&newest); err != nil {
		return err
	}
	if newest.Valid && timestamp <= newest.String {
		return &domain.ValidationError{Field: "observedAt", Message: "Этот замер не новее предыдущего показания Home Assistant."}
	}
	_, err = tx.ExecContext(ctx, `INSERT INTO car_telemetry_events
		(car_id, source, observed_at, odometer_km, dtc_codes, external_id, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, '[]', ?, ?, ?)`, s.scope.CarID, domain.TelemetryHomeAssistant,
		timestamp, km, key, domain.Timestamp(), s.scope.UserID)
	return err
}

// Use clock times for current journal entries. Untouched handovers and legacy
// date-only rows supply a recorded day but no precise observation time.
func (s *AutomationRepo) checkJournalMileageTiming(ctx context.Context, tx *sql.Tx, observedAt time.Time, lastReadingDate string) error {
	const earliestOffset = -12 * time.Hour
	rows, err := tx.QueryContext(ctx, `SELECT recorded_date,
		COALESCE((`+mileageCorrectionTimeSQL+`), created_at),
		handover_capture_source IS NOT NULL AND recorded_date = ?
		FROM odometer_readings WHERE car_id = ?
		AND (recorded_date >= ? OR (handover_capture_source IS NOT NULL AND recorded_date = ?))
		AND NOT EXISTS (`+mileageObservationSQL+`)
		AND (`+handoverCaptureSourceSQL+`) IS NULL`,
		lastReadingDate, s.scope.CarID, observedAt.UTC().Add(earliestOffset).Format(time.DateOnly), lastReadingDate)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var date, recordedAt string
		var correctedCurrentHandover bool
		if err := rows.Scan(&date, &recordedAt, &correctedCurrentHandover); err != nil {
			return err
		}
		entryTime, err := time.Parse(time.RFC3339Nano, recordedAt)
		if err != nil {
			if _, dateErr := time.Parse(time.DateOnly, recordedAt); dateErr == nil {
				continue
			}
			return err
		}
		if (correctedCurrentHandover || date >= entryTime.UTC().Add(earliestOffset).Format(time.DateOnly)) && !observedAt.After(entryTime) {
			return &domain.ValidationError{Field: "observedAt", Message: "Время замера не позже последней записи пробега."}
		}
	}
	return rows.Err()
}
