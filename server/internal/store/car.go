package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"time"

	"checkin/server/internal/domain"
)

func (s *GarageRepo) ForCar(scope domain.CarScope) *CarStore {
	return newCarStore(s.storeCore, scope)
}

func (s *CarRepo) Car(ctx context.Context) (domain.Car, error) {
	return queryCar(ctx, s.DB, s.scope.CarID)
}

type rowsQuerier interface {
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func queryItems[T any](ctx context.Context, db rowsQuerier, scan func(scanner) (T, error), query string, args ...any) ([]T, error) {
	return queryItemsInto(ctx, db, scan, []T{}, query, args...)
}

func queryItemsInto[T any](ctx context.Context, db rowsQuerier, scan func(scanner) (T, error), items []T, query string, args ...any) ([]T, error) {
	return queryMatchingItems(ctx, db, scan, items, nil, 0, query, args...)
}

func queryMatchingItems[T any](ctx context.Context, db rowsQuerier, scan func(scanner) (T, error), items []T, keep func(T) bool, limit int, query string, args ...any) ([]T, error) {
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		item, err := scan(rows)
		if err != nil {
			return nil, err
		}
		if keep != nil && !keep(item) {
			continue
		}
		items = append(items, item)
		if limit > 0 && len(items) >= limit {
			break
		}
	}
	return items, rows.Err()
}

// carQuerier is a transaction or database that can both read one row and scan fuel fills.
type carQuerier interface {
	rowQuerier
	rowsQuerier
}

func queryCar(ctx context.Context, db carQuerier, carID domain.CarID) (domain.Car, error) {
	var car domain.Car
	var amount *domain.Kopecks
	var priceML *int64
	var pinned int
	var lightsJSON, cheatSheetJSON sql.NullString
	err := db.QueryRowContext(ctx, `
		WITH priced AS (
		    SELECT amount_kopecks, liters_ml FROM expenses
		    WHERE car_id = ? AND category = 'fuel' AND liters_ml IS NOT NULL AND refund_of_expense_id IS NULL
		    ORDER BY entry_date DESC, id DESC LIMIT 1
		)
		SELECT id, name, currency, spec, plate, vin, odometer_km, odometer_updated_at, photo_path,
		       photo_updated_at, photo_focal_y, photo_style, studio_lights_json, archived_at,
		       body_code, cover_catalog_id, cover_source, cover_pinned, powertrain, battery_capacity_kwh,
		       (SELECT amount_kopecks FROM priced), (SELECT liters_ml FROM priced),
               (SELECT data_json FROM car_cheat_sheets WHERE car_id = cars.id)
		FROM cars WHERE id = ?`, carID, carID).Scan(
		&car.ID, &car.Name, &car.Currency, &car.Spec, &car.Plate, &car.VIN, &car.OdometerKm, &car.OdometerUpdatedAt,
		&car.PhotoPath, &car.PhotoUpdatedAt, &car.PhotoFocalY, &car.PhotoStyle, &lightsJSON, &car.ArchivedAt,
		&car.BodyCode, &car.CoverCatalogID, &car.CoverSource, &pinned, &car.Powertrain, &car.BatteryCapacityKwh, &amount, &priceML, &cheatSheetJSON)
	car.CoverPinned = pinned == 1
	if lightsJSON.Valid && lightsJSON.String != "" {
		var lights []domain.StudioLight
		if json.Unmarshal([]byte(lightsJSON.String), &lights) == nil && len(lights) > 0 {
			car.StudioLights = lights
		}
	}
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Car{}, ErrNotFound
	}
	if err != nil {
		return domain.Car{}, err
	}
	car.FuelStats.AvgLitersPer100Km, err = latestFuelConsumption(ctx, db, carID)
	if err != nil {
		return domain.Car{}, err
	}
	baseline, err := baseline90dFuelConsumption(ctx, db, carID, car.FuelStats.AvgLitersPer100Km)
	if err != nil {
		return domain.Car{}, err
	}
	var sheet domain.CarCheatSheet
	var tank *float64
	if cheatSheetJSON.Valid && json.Unmarshal([]byte(cheatSheetJSON.String), &sheet) == nil {
		tank = domain.ParseTankVolumeLiters(sheet.Fluids.FuelTankLiters)
	}
	car.FuelStats.LastPricePerLiterKopecks = domain.PricePerLiter(amount, priceML)
	domain.EnrichFuelStats(&car.FuelStats, tank, baseline)
	return car, nil
}

func (s *CarRepo) UpdateCar(ctx context.Context, explicit *string, apply func(*domain.Car) error) (domain.Car, error) {
	return s.UpdateCarWithLights(ctx, explicit, nil, apply)
}

// UpdateCarWithLights updates the car profile and, when lights is non-nil,
// replaces studio_lights_json (an empty slice clears it to NULL). A nil lights
// pointer leaves the stored headlight coordinates untouched.
func (s *CarRepo) UpdateCarWithLights(ctx context.Context, explicit *string, lights *[]domain.StudioLight, apply func(*domain.Car) error) (domain.Car, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Car{}, err
	}
	defer tx.Rollback()
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.Car{}, err
	}
	if err = apply(&car); err != nil {
		return domain.Car{}, err
	}
	if err = s.writeCarProfile(ctx, tx, car, explicit, nil); err != nil {
		return domain.Car{}, err
	}
	if lights != nil {
		var param *string
		if len(*lights) > 0 {
			raw, err := json.Marshal(*lights)
			if err != nil {
				return domain.Car{}, err
			}
			encoded := string(raw)
			param = &encoded
		}
		if _, err = tx.ExecContext(ctx, "UPDATE cars SET studio_lights_json = ?, updated_at = ? WHERE id = ?",
			param, domain.Timestamp(), s.scope.CarID); err != nil {
			return domain.Car{}, err
		}
	}
	car, err = queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.Car{}, err
	}
	return car, tx.Commit()
}

func (s *carCore) writeCarProfile(ctx context.Context, tx *sql.Tx, car domain.Car, explicitCover, vin *string) error {
	const update = "UPDATE cars SET name = ?, spec = ?, plate = ?, powertrain = ?, battery_capacity_kwh = ?, updated_at = ?, "
	args := []any{car.Name, car.Spec, car.Plate, car.Powertrain, car.BatteryCapacityKwh, domain.Timestamp()}
	var err error
	if vin != nil {
		_, err = tx.ExecContext(ctx, update+"vin = ? WHERE id = ? AND user_id = ?",
			append(args, *vin, s.scope.CarID, s.scope.UserID)...)
	} else {
		_, err = tx.ExecContext(ctx, update+"photo_focal_y = ?, photo_style = ? WHERE id = ?",
			append(args, car.PhotoFocalY, car.PhotoStyle, s.scope.CarID)...)
	}
	if err != nil {
		return err
	}
	return syncCover(ctx, tx, s.covers, s.scope.CarID, explicitCover)
}

func (s *CarRepo) Photo(ctx context.Context) (path, contentType *string, err error) {
	err = s.DB.QueryRowContext(ctx, "SELECT photo_path, photo_content_type FROM cars WHERE id = ?", s.scope.CarID).Scan(&path, &contentType)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return
}

func (s *CarRepo) ReplacePhoto(ctx context.Context, path, contentType *string, sizes ...int64) (domain.Car, *string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Car{}, nil, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return domain.Car{}, nil, err
	}
	var previous *string
	if err = tx.QueryRowContext(ctx, "SELECT photo_path FROM cars WHERE id = ?", s.scope.CarID).Scan(&previous); errors.Is(err, sql.ErrNoRows) {
		return domain.Car{}, nil, ErrNotFound
	} else if err != nil {
		return domain.Car{}, nil, err
	}

	now := domain.Timestamp()
	var photoUpdatedAt *string
	var photoSize *int64
	if path != nil {
		photoUpdatedAt = &now
		var size int64
		if len(sizes) > 0 {
			size = sizes[0]
			photoSize = &size
		}
		if err := s.checkMediaQuota(ctx, tx, size, 1, true); err != nil {
			return domain.Car{}, nil, err
		}
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE cars SET photo_path = ?, photo_content_type = ?, photo_updated_at = ?, photo_size_bytes = ?, studio_lights_json = NULL, updated_at = ?
		WHERE id = ?`, path, contentType, photoUpdatedAt, photoSize, now, s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	if err = syncCover(ctx, tx, s.covers, s.scope.CarID, nil); err != nil {
		return domain.Car{}, nil, err
	}
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Car{}, nil, err
	}
	return car, previous, nil
}

func (s *CarRepo) ReplaceStudioPhoto(ctx context.Context, path, contentType string, lights []domain.StudioLight, size int64) (domain.Car, *string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Car{}, nil, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return domain.Car{}, nil, err
	}
	var previous *string
	if err = tx.QueryRowContext(ctx, "SELECT photo_path FROM cars WHERE id = ?", s.scope.CarID).Scan(&previous); errors.Is(err, sql.ErrNoRows) {
		return domain.Car{}, nil, ErrNotFound
	} else if err != nil {
		return domain.Car{}, nil, err
	}

	if err := s.checkMediaQuota(ctx, tx, size, 1, true); err != nil {
		return domain.Car{}, nil, err
	}
	var lightsParam *string
	if len(lights) > 0 {
		raw, err := json.Marshal(lights)
		if err != nil {
			return domain.Car{}, nil, err
		}
		encoded := string(raw)
		lightsParam = &encoded
	}
	now := domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		UPDATE cars
		SET photo_path = ?, photo_content_type = ?, photo_updated_at = ?, photo_size_bytes = ?,
		    photo_style = 'studio', photo_focal_y = 50, studio_lights_json = ?, updated_at = ?
		WHERE id = ?`, path, contentType, now, size, lightsParam, now, s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	if err = syncCover(ctx, tx, s.covers, s.scope.CarID, nil); err != nil {
		return domain.Car{}, nil, err
	}
	car, err := queryCar(ctx, tx, s.scope.CarID)
	if err != nil {
		return domain.Car{}, nil, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Car{}, nil, err
	}
	return car, previous, nil
}

const mileageCorrectionTimeSQL = `SELECT created_at FROM record_audit
	WHERE car_id = odometer_readings.car_id AND record_id = odometer_readings.id
	AND record_type = '` + RecordTypeOdometerReading + `' AND action = 'update' AND changes <> '[]'
	ORDER BY id DESC LIMIT 1`

const mileageObservationSQL = `SELECT observed_at FROM car_telemetry_events AS capture
	WHERE capture.car_id = odometer_readings.car_id AND capture.source = 'home_assistant'
	AND capture.external_id = odometer_readings.mcp_request_key
	AND capture.odometer_km = odometer_readings.odometer_km
	AND NOT EXISTS (` + mileageCorrectionTimeSQL + `)`

const handoverCaptureSourceSQL = "CASE WHEN handover_capture_source IS NOT NULL AND NOT EXISTS (" +
	mileageCorrectionTimeSQL + ") THEN handover_capture_source END"

const readingColumns = "id, odometer_km, recorded_date, source, expense_id, service_log_id, created_at" +
	authorColumn + ", (" + mileageObservationSQL + "), " + handoverCaptureSourceSQL

func scanReading(row scanner) (domain.Reading, error) {
	var r domain.Reading
	var author, observedAt, handoverSource sql.NullString
	err := row.Scan(&r.ID, &r.OdometerKm, &r.RecordedDate, &r.Source, &r.ExpenseID, &r.ServiceLogID, &r.CreatedAt, &author, &observedAt, &handoverSource)
	if observedAt.Valid || handoverSource.Valid {
		r.CaptureSource = domain.TelemetryHomeAssistant
		r.ObservedAt = observedAt.String
	}
	r.CreatedBy = decodeAuthor(author)
	return r, err
}

func (s *CarRepo) Readings(ctx context.Context) ([]domain.Reading, error) {
	return listReadings(ctx, s.DB, s.scope.CarID)
}

func listReadings(ctx context.Context, db rowsQuerier, carID domain.CarID) ([]domain.Reading, error) {
	return queryItems(ctx, db, scanReading, `
		SELECT `+readingColumns+` FROM odometer_readings
		WHERE car_id = ? ORDER BY recorded_date DESC, odometer_km DESC, id DESC`, carID)
}

func (s *CarRepo) CreateReading(ctx context.Context, km int64, date string) (domain.Reading, domain.Car, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	defer tx.Rollback()

	r, car, err := createReading(ctx, tx, s.scope.CarID, km, date)
	if err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	return r, car, tx.Commit()
}

func createReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, km int64, date string) (domain.Reading, domain.Car, error) {
	reading, _, err := insertManualReading(ctx, tx, carID, km, date, "")
	if err != nil {
		return domain.Reading{}, domain.Car{}, err
	}
	car, err := queryCar(ctx, tx, carID)
	return reading, car, err
}

func (s *CarRepo) CreateReadingWithKey(ctx context.Context, km int64, date, key string) (domain.Reading, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Reading{}, false, err
	}
	defer tx.Rollback()

	existing, err := manualReadingByKey(ctx, tx, s.scope.CarID, key)
	if err == nil {
		return existing, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return domain.Reading{}, false, err
	}
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Reading{}, false, err
	}
	reading, created, err := insertManualReading(ctx, tx, s.scope.CarID, km, date, key)
	if err != nil || !created {
		return reading, false, err
	}
	if err := tx.Commit(); err != nil {
		return domain.Reading{}, false, err
	}
	return reading, true, nil
}

// CreateReadingIdempotent stores an HTTP odometer reading together with a
// per-car receipt and a key on the reading itself, so retries and concurrent
// requests return the original reading instead of adding a duplicate.
func (s *CarRepo) CreateReadingIdempotent(ctx context.Context, km int64, date, key string, requestHash [32]byte) (domain.Reading, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Reading{}, false, err
	}
	defer tx.Rollback()

	if key != "" {
		receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencyOdometerCreate, key, requestHash)
		if err != nil {
			return domain.Reading{}, false, err
		}
		if found {
			reading, err := scanReading(tx.QueryRowContext(ctx, "SELECT "+readingColumns+" FROM odometer_readings WHERE car_id = ? AND id = ?", s.scope.CarID, receipt.RecordID))
			return reading, false, err
		}
		existing, err := httpReadingByKey(ctx, tx, s.scope.CarID, key)
		if err == nil {
			return s.finishHTTPReading(ctx, tx, existing, false, km, date, key, requestHash)
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return domain.Reading{}, false, err
		}
	}

	// A replay of a stored reading is answered above, even on an archived car.
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Reading{}, false, err
	}
	reading, err := insertManualReadingRow(ctx, tx, s.scope.CarID, km, date, key, insertHTTPReadingSQL)
	if errors.Is(err, sql.ErrNoRows) && key != "" {
		existing, err := httpReadingByKey(ctx, tx, s.scope.CarID, key)
		if err != nil {
			return domain.Reading{}, false, err
		}
		return s.finishHTTPReading(ctx, tx, existing, false, km, date, key, requestHash)
	}
	if err != nil {
		return domain.Reading{}, false, err
	}
	if err := finishManualReading(ctx, tx, s.scope.CarID, &reading); err != nil {
		return domain.Reading{}, false, err
	}
	return s.finishHTTPReading(ctx, tx, reading, true, km, date, key, requestHash)
}

func httpReadingByKey(ctx context.Context, tx *sql.Tx, carID domain.CarID, key string) (domain.Reading, error) {
	return scanReading(tx.QueryRowContext(ctx, "SELECT "+readingColumns+" FROM odometer_readings WHERE car_id = ? AND idempotency_key = ?", carID, key))
}

func (s *CarRepo) finishHTTPReading(ctx context.Context, tx *sql.Tx, reading domain.Reading, created bool, km int64, date, key string, requestHash [32]byte) (domain.Reading, bool, error) {
	if !created && (reading.OdometerKm != km || reading.RecordedDate != date) {
		return domain.Reading{}, false, ErrIdempotencyConflict
	}
	if key != "" {
		if err := s.saveIdempotencyReceipt(ctx, tx, IdempotencyOdometerCreate, key, requestHash, reading.ID, created); err != nil {
			return domain.Reading{}, false, err
		}
	}
	if err := tx.Commit(); err != nil {
		return domain.Reading{}, false, err
	}
	return reading, created, nil
}

const insertHTTPReadingSQL = `
	INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_by_user_id, created_at, idempotency_key)
	VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''))
	ON CONFLICT (car_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`

const insertLegacyReadingSQL = `
	INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_by_user_id, created_at, mcp_request_key)
	VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, '')) ON CONFLICT (car_id, mcp_request_key) DO NOTHING RETURNING id`

func insertManualReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, km int64, date, key string) (domain.Reading, bool, error) {
	reading, err := insertManualReadingRow(ctx, tx, carID, km, date, key, insertLegacyReadingSQL)
	if errors.Is(err, sql.ErrNoRows) {
		reading, err = manualReadingByKey(ctx, tx, carID, key)
		return reading, false, err
	}
	if err != nil {
		return domain.Reading{}, false, err
	}
	if err := finishManualReading(ctx, tx, carID, &reading); err != nil {
		return domain.Reading{}, false, err
	}
	return reading, true, nil
}

func insertManualReadingRow(ctx context.Context, tx *sql.Tx, carID domain.CarID, km int64, date, key, query string) (domain.Reading, error) {
	reading := domain.Reading{OdometerKm: km, RecordedDate: date, Source: "manual", CreatedAt: domain.Timestamp()}
	if err := tx.QueryRowContext(ctx, query, carID, km, date, reading.Source, actorArg(ctx), reading.CreatedAt, key).Scan(&reading.ID); err != nil {
		return domain.Reading{}, err
	}
	return reading, nil
}

func finishManualReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, reading *domain.Reading) error {
	reading.CreatedBy = loadActor(ctx, tx)
	if err := recordUsefulAction(ctx, tx, carID, "reading", reading.ID, reading.CreatedAt); err != nil {
		return err
	}
	return reconcileOdometer(ctx, tx, carID)
}

func manualReadingByKey(ctx context.Context, tx *sql.Tx, carID domain.CarID, key string) (domain.Reading, error) {
	var r domain.Reading
	err := tx.QueryRowContext(ctx, `
		SELECT id, odometer_km, recorded_date, source, created_at
		FROM odometer_readings WHERE car_id = ? AND mcp_request_key = ?`, carID, key).
		Scan(&r.ID, &r.OdometerKm, &r.RecordedDate, &r.Source, &r.CreatedAt)
	return r, err
}

func reconcileOdometer(ctx context.Context, tx *sql.Tx, carID domain.CarID) error {
	var owner domain.UserID
	var archived *string
	data := odometerWebhookData{CarID: carID, UpdatedAt: domain.Timestamp()}
	err := tx.QueryRowContext(ctx, `
		WITH latest AS (
		    SELECT odometer_km, recorded_date FROM odometer_readings WHERE car_id = ?
		    ORDER BY recorded_date DESC, odometer_km DESC, id DESC LIMIT 1
		)
		UPDATE cars
		SET odometer_km = COALESCE((SELECT odometer_km FROM latest), 0),
		    odometer_updated_at = (SELECT recorded_date FROM latest),
		    updated_at = ?
		WHERE id = ? AND (odometer_km IS DISTINCT FROM COALESCE((SELECT odometer_km FROM latest), 0)
		    OR odometer_updated_at IS DISTINCT FROM (SELECT recorded_date FROM latest))
		RETURNING user_id, archived_at, odometer_km, odometer_updated_at`, carID, data.UpdatedAt, carID).
		Scan(&owner, &archived, &data.OdometerKm, &data.Date)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil || archived != nil {
		return err
	}
	return enqueueWebhookEventTx(ctx, tx, owner, carID, domain.WebhookEventOdometerUpdated, data, time.Now())
}

// AllCarPhotoPaths enumerates photos for local backup verification.
func (s *GarageRepo) AllCarPhotoPaths(ctx context.Context) ([]string, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT photo_path FROM cars WHERE photo_path IS NOT NULL AND photo_path <> ''")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var paths []string
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return nil, err
		}
		paths = append(paths, path)
	}
	return paths, rows.Err()
}
