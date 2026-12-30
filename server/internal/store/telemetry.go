package store

import (
	"bytes"
	"compress/gzip"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

// Fixed-width UTC timestamps preserve observation order, including fractional seconds.
const telemetryTimeLayout = "2006-01-02T15:04:05.000000000Z"

const telemetryColumns = `id, car_id, source, observed_at, odometer_km, battery_v, fuel_pct,
	soc_pct, soh_pct, dtc_codes, external_id, created_at` + authorColumn

func scanTelemetry(row scanner) (*domain.StoredTelemetryEvent, error) {
	var e domain.StoredTelemetryEvent
	var observedAt, codes string
	var author sql.NullString
	err := row.Scan(&e.ID, &e.CarID, &e.Source, &observedAt, &e.OdometerKm, &e.BatteryV,
		&e.FuelPct, &e.SocPct, &e.SohPct, &codes, &e.ExternalID, &e.CreatedAt, &author)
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
	stored, created, err := s.ingestTelemetryTx(ctx, tx, event)
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return stored, created, nil
}

func (s *CarRepo) ingestActor() domain.UserID {
	if s.scope.ActorID != 0 {
		return s.scope.ActorID
	}
	return s.scope.UserID
}

func (s *CarRepo) ingestTelemetryTx(ctx context.Context, tx *sql.Tx, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error) {
	actor := s.ingestActor()
	ctx = WithActor(ctx, actor)
	codes, err := json.Marshal(event.DTCCodes)
	if err != nil {
		return nil, false, err
	}
	stored, err := scanTelemetry(tx.QueryRowContext(ctx, `
		INSERT INTO car_telemetry_events (car_id, source, observed_at, odometer_km, battery_v,
		    fuel_pct, soc_pct, soh_pct, dtc_codes, external_id, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, source, external_id) WHERE external_id != '' DO NOTHING
		RETURNING `+telemetryColumns, s.scope.CarID, event.Source, event.ObservedAt.Format(telemetryTimeLayout),
		event.OdometerKm, event.BatteryV, event.FuelPct, event.SocPct, event.SohPct, string(codes), event.ExternalID, domain.Timestamp(), actor))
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
	if err := s.upsertDTCDrafts(ctx, tx, event.DTCCodes, event.ObservedAt.Format(telemetryTimeLayout)); err != nil {
		return nil, false, err
	}
	// Zero is a valid observation, but the garage journal only accepts positive readings.
	if event.OdometerKm != nil && *event.OdometerKm > 0 {
		if _, _, err := insertManualReading(ctx, tx, s.scope.CarID, *event.OdometerKm, event.ObservedAt.Format(time.DateOnly), ""); err != nil {
			return nil, false, err
		}
	}
	return stored, true, nil
}

const obdTripColumns = `id, car_id, external_id, started_at, ended_at, duration_seconds, vin, adapter_name,
	is_auto_detected, sample_count, dtc_count, max_rpm, max_speed_kmh, max_coolant_c, min_coolant_c,
	avg_voltage, odometer_km, telemetry_event_id, created_at` + authorColumn

func scanOBDTrip(row scanner, withPayload bool) (*domain.StoredOBDTrip, []byte, error) {
	var trip domain.StoredOBDTrip
	var startedAt, author, endedAt sql.NullString
	var maxRPM, avgVoltage sql.NullFloat64
	var maxSpeed, maxCoolant, minCoolant, odometer, telemetryEventID sql.NullInt64
	var isAutoDetected int
	dest := []any{
		&trip.ID, &trip.CarID, &trip.ExternalID, &startedAt, &endedAt, &trip.DurationSeconds, &trip.VIN,
		&trip.AdapterName, &isAutoDetected, &trip.SampleCount, &trip.DTCCount, &maxRPM, &maxSpeed,
		&maxCoolant, &minCoolant, &avgVoltage, &odometer, &telemetryEventID, &trip.CreatedAt, &author,
	}
	var payload []byte
	if withPayload {
		dest = append(dest, &payload)
	}
	err := row.Scan(dest...)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil, ErrNotFound
	}
	if err != nil {
		return nil, nil, err
	}
	trip.IsAutoDetected = isAutoDetected != 0
	if trip.StartedAt, err = time.Parse(telemetryTimeLayout, startedAt.String); err != nil {
		return nil, nil, err
	}
	if endedAt.Valid {
		parsed, err := time.Parse(telemetryTimeLayout, endedAt.String)
		if err != nil {
			return nil, nil, err
		}
		trip.EndedAt = &parsed
	}
	if maxRPM.Valid {
		value := maxRPM.Float64
		trip.MaxRPM = &value
	}
	if maxSpeed.Valid {
		value := maxSpeed.Int64
		trip.MaxSpeedKmh = new(int)
		*trip.MaxSpeedKmh = int(value)
	}
	if maxCoolant.Valid {
		value := maxCoolant.Int64
		trip.MaxCoolantC = new(int)
		*trip.MaxCoolantC = int(value)
	}
	if minCoolant.Valid {
		value := minCoolant.Int64
		trip.MinCoolantC = new(int)
		*trip.MinCoolantC = int(value)
	}
	if avgVoltage.Valid {
		value := avgVoltage.Float64
		trip.AvgVoltage = &value
	}
	if odometer.Valid {
		value := odometer.Int64
		trip.OdometerKm = &value
	}
	if telemetryEventID.Valid {
		value := telemetryEventID.Int64
		trip.TelemetryEventID = &value
	}
	trip.CreatedBy = decodeAuthor(author)
	return &trip, payload, nil
}

// IngestOBDTrip stores the compressed trip and its summary telemetry atomically.
func (s *CarRepo) IngestOBDTrip(ctx context.Context, trip domain.OBDTripIngest) (*domain.StoredOBDTrip, bool, error) {
	if err := trip.NormalizeAndValidate(); err != nil {
		return nil, false, err
	}
	event := trip.SummaryTelemetryEvent()
	if err := event.NormalizeAndValidate(); err != nil {
		return nil, false, err
	}
	payloadGzip, err := encodeOBDTripPayload(trip)
	if err != nil {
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
	actor := s.ingestActor()
	existing, _, err := scanOBDTrip(tx.QueryRowContext(ctx,
		`SELECT `+obdTripColumns+` FROM car_obd_trips WHERE car_id = ? AND external_id = ?`,
		s.scope.CarID, trip.ID), false)
	if err == nil {
		if existing.CreatedBy == nil || existing.CreatedBy.ID != actor {
			return nil, false, ErrIdempotencyConflict
		}
		if err := tx.Commit(); err != nil {
			return nil, false, err
		}
		return existing, false, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return nil, false, err
	}
	ctx = WithActor(ctx, actor)
	storedEvent, created, err := s.ingestTelemetryTx(ctx, tx, event)
	if err != nil {
		return nil, false, err
	}
	if !created && !telemetrySummaryMatches(storedEvent, event) {
		return nil, false, ErrIdempotencyConflict
	}
	aggregates := trip.Aggregates()
	vin := ""
	if trip.VIN != nil {
		vin = *trip.VIN
	}
	isAutoDetected := 0
	if trip.IsAutoDetected {
		isAutoDetected = 1
	}
	var endedAt any
	if trip.EndedAt != nil {
		endedAt = trip.EndedAt.UTC().Format(telemetryTimeLayout)
	}
	stored, _, err := scanOBDTrip(tx.QueryRowContext(ctx, `
		INSERT INTO car_obd_trips (car_id, external_id, started_at, ended_at, duration_seconds, vin,
			adapter_name, is_auto_detected, sample_count, dtc_count, max_rpm, max_speed_kmh,
			max_coolant_c, min_coolant_c, avg_voltage, odometer_km, payload_gzip,
			telemetry_event_id, created_at, created_by_user_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING `+obdTripColumns,
		s.scope.CarID, trip.ID, trip.StartedAt.UTC().Format(telemetryTimeLayout), endedAt,
		trip.DurationSeconds, vin, trip.AdapterName, isAutoDetected, aggregates.SampleCount,
		aggregates.DTCCount, aggregates.MaxRPM, aggregates.MaxSpeedKmh, aggregates.MaxCoolantC,
		aggregates.MinCoolantC, aggregates.AvgVoltage, storedEvent.OdometerKm, payloadGzip,
		storedEvent.ID, domain.Timestamp(), actor), false)
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return stored, true, nil
}

func encodeOBDTripPayload(trip domain.OBDTripIngest) ([]byte, error) {
	raw, err := json.Marshal(trip)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	writer := gzip.NewWriter(&buf)
	if _, err := writer.Write(raw); err != nil {
		return nil, err
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func telemetrySummaryMatches(stored *domain.StoredTelemetryEvent, summary domain.TelemetryEvent) bool {
	if stored == nil || !stored.ObservedAt.Equal(summary.ObservedAt) ||
		!equalInt64Ptr(stored.OdometerKm, summary.OdometerKm) ||
		!equalFloat64Ptr(stored.BatteryV, summary.BatteryV) ||
		!equalFloat64Ptr(stored.FuelPct, summary.FuelPct) ||
		!equalFloat64Ptr(stored.SocPct, summary.SocPct) ||
		!equalFloat64Ptr(stored.SohPct, summary.SohPct) ||
		!slices.Equal(stored.DTCCodes, summary.DTCCodes) {
		return false
	}
	return true
}

func equalInt64Ptr(a, b *int64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

func equalFloat64Ptr(a, b *float64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// OBDTrips lists stored trips for the scoped car without payload blobs.
func (s *CarRepo) OBDTrips(ctx context.Context, limit int) ([]domain.StoredOBDTrip, error) {
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}
	rows, err := s.DB.QueryContext(ctx, `
		SELECT `+obdTripColumns+` FROM car_obd_trips
		WHERE car_id = ?
		ORDER BY started_at DESC, id DESC
		LIMIT ?`, s.scope.CarID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	trips := make([]domain.StoredOBDTrip, 0)
	for rows.Next() {
		trip, _, err := scanOBDTrip(rows, false)
		if err != nil {
			return nil, err
		}
		trips = append(trips, *trip)
	}
	return trips, rows.Err()
}

// OBDTrip loads one trip scoped to the car and decompresses its full payload.
func (s *CarRepo) OBDTrip(ctx context.Context, id int64) (*domain.StoredOBDTripDetail, error) {
	stored, payload, err := scanOBDTrip(s.DB.QueryRowContext(ctx, `
		SELECT `+obdTripColumns+`, payload_gzip FROM car_obd_trips
		WHERE car_id = ? AND id = ?`, s.scope.CarID, id), true)
	if err != nil {
		return nil, err
	}
	reader, err := gzip.NewReader(bytes.NewReader(payload))
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	raw, err := io.ReadAll(reader)
	if err != nil {
		return nil, err
	}
	var ingest domain.OBDTripIngest
	if err := json.Unmarshal(raw, &ingest); err != nil {
		return nil, err
	}
	detail := &domain.StoredOBDTripDetail{
		StoredOBDTrip: *stored,
		Samples:       ingest.Samples,
		DTCSnapshots:  ingest.DTCSnapshots,
	}
	if detail.Samples == nil {
		detail.Samples = []domain.OBDTripSample{}
	}
	if detail.DTCSnapshots == nil {
		detail.DTCSnapshots = []domain.OBDTripDTCSnapshot{}
	}
	return detail, nil
}

func (s *CarRepo) upsertDTCDrafts(ctx context.Context, tx *sql.Tx, codes []string, observedAt string) error {
	for _, code := range codes {
		info := domain.DTCInfoFor(code)
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO dtc_symptom_drafts (car_id, dtc_code, title, severity, status, first_seen_at, last_seen_at)
			VALUES (?, ?, ?, ?, 'open', ?, ?)
			ON CONFLICT (car_id, dtc_code) DO UPDATE SET
				first_seen_at = CASE WHEN excluded.first_seen_at < dtc_symptom_drafts.first_seen_at
					THEN excluded.first_seen_at ELSE dtc_symptom_drafts.first_seen_at END,
				last_seen_at = CASE WHEN excluded.last_seen_at > dtc_symptom_drafts.last_seen_at
					THEN excluded.last_seen_at ELSE dtc_symptom_drafts.last_seen_at END`,
			s.scope.CarID, info.Code, domain.DTCDraftTitle(info.Code), info.Severity, observedAt, observedAt); err != nil {
			return err
		}
	}
	return nil
}

var (
	ErrDTCDraftPromoted  = errors.New("dtc draft already promoted")
	ErrDTCDraftDismissed = errors.New("dtc draft dismissed")
)

const dtcDraftColumns = `id, car_id, dtc_code, title, severity, status, symptom_id, first_seen_at, last_seen_at`

func scanDTCDraft(row scanner) (domain.DTCDraft, error) {
	var draft domain.DTCDraft
	var severity, status, firstSeen, lastSeen string
	var symptomID sql.NullInt64
	err := row.Scan(&draft.ID, &draft.CarID, &draft.DTCCode, &draft.Title, &severity, &status,
		&symptomID, &firstSeen, &lastSeen)
	if errors.Is(err, sql.ErrNoRows) {
		return draft, ErrNotFound
	}
	if err != nil {
		return draft, err
	}
	draft.Severity = domain.IssueSeverity(severity)
	draft.Status = domain.DTCDraftStatus(status)
	if symptomID.Valid {
		id := symptomID.Int64
		draft.SymptomID = &id
	}
	if draft.FirstSeenAt, err = time.Parse(telemetryTimeLayout, firstSeen); err != nil {
		return draft, err
	}
	if draft.LastSeenAt, err = time.Parse(telemetryTimeLayout, lastSeen); err != nil {
		return draft, err
	}
	return draft, nil
}

func (s *CarRepo) DTCDrafts(ctx context.Context) ([]domain.DTCDraft, error) {
	rows, err := s.DB.QueryContext(ctx, `
		SELECT `+dtcDraftColumns+` FROM dtc_symptom_drafts
		WHERE car_id = ?
		ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, last_seen_at DESC, id DESC`, s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	drafts := make([]domain.DTCDraft, 0)
	for rows.Next() {
		draft, err := scanDTCDraft(rows)
		if err != nil {
			return nil, err
		}
		drafts = append(drafts, draft)
	}
	return drafts, rows.Err()
}

func (s *CarRepo) dtcDraftByID(ctx context.Context, tx *sql.Tx, id int64) (domain.DTCDraft, error) {
	query := `SELECT ` + dtcDraftColumns + ` FROM dtc_symptom_drafts WHERE car_id = ? AND id = ?`
	if s.isPG() {
		query += " FOR UPDATE"
	}
	return scanDTCDraft(tx.QueryRowContext(ctx, query, s.scope.CarID, id))
}

// PromoteDTCDraft creates a symptom once and links it to the draft. Replaying
// an already promoted draft returns the original symptom, or nil when that
// symptom was deleted, without creating a replacement.
func (s *CarRepo) PromoteDTCDraft(ctx context.Context, id int64) (domain.DTCDraft, *domain.Symptom, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	draft, err := s.dtcDraftByID(ctx, tx, id)
	if err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	if draft.Status == domain.DTCDraftDismissed {
		return domain.DTCDraft{}, nil, false, ErrDTCDraftDismissed
	}
	if draft.Status == domain.DTCDraftPromoted {
		var symptom *domain.Symptom
		if draft.SymptomID != nil {
			existing, err := symptomByID(ctx, tx, s.scope.CarID, *draft.SymptomID)
			if err == nil {
				symptom = &existing
			} else if !errors.Is(err, ErrNotFound) {
				return domain.DTCDraft{}, nil, false, err
			}
		}
		if err := tx.Commit(); err != nil {
			return domain.DTCDraft{}, nil, false, err
		}
		return draft, symptom, false, nil
	}
	var odometer *int64
	if err := tx.QueryRowContext(ctx, "SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?", s.scope.CarID).Scan(&odometer); err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	note := strings.TrimSpace(draft.Title)
	if note == "" {
		note = draft.DTCCode
	}
	symptom, _, err := s.insertSymptom(ctx, tx, domain.Symptom{Date: domain.Today(), OdometerKm: odometer, Note: note}, "")
	if err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	draft, err = scanDTCDraft(tx.QueryRowContext(ctx, `
		UPDATE dtc_symptom_drafts SET status = 'promoted', symptom_id = ?
		WHERE car_id = ? AND id = ? RETURNING `+dtcDraftColumns, symptom.ID, s.scope.CarID, id))
	if err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return domain.DTCDraft{}, nil, false, err
	}
	return draft, &symptom, true, nil
}

// DismissDTCDraft closes an open draft. Repeating dismiss is a no-op; a draft
// already promoted to a symptom cannot be dismissed.
func (s *CarRepo) DismissDTCDraft(ctx context.Context, id int64) (domain.DTCDraft, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.DTCDraft{}, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.DTCDraft{}, false, err
	}
	draft, err := s.dtcDraftByID(ctx, tx, id)
	if err != nil {
		return domain.DTCDraft{}, false, err
	}
	if draft.Status == domain.DTCDraftPromoted {
		return domain.DTCDraft{}, false, ErrDTCDraftPromoted
	}
	if draft.Status == domain.DTCDraftDismissed {
		return draft, false, nil
	}
	draft, err = scanDTCDraft(tx.QueryRowContext(ctx, `
		UPDATE dtc_symptom_drafts SET status = 'dismissed'
		WHERE car_id = ? AND id = ? RETURNING `+dtcDraftColumns, s.scope.CarID, id))
	if err != nil {
		return domain.DTCDraft{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return domain.DTCDraft{}, false, err
	}
	return draft, true, nil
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
