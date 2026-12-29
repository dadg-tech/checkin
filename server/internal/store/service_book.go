package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/domain"
)

type ServiceBook struct {
	Car      ServiceBookCar       `json:"car"`
	Works    []ServiceBookWork    `json:"works"`
	Readings []ServiceBookReading `json:"readings"`
}

type ServiceBookCar struct {
	Name              string  `json:"name"`
	Spec              string  `json:"spec"`
	Plate             string  `json:"plate"`
	VIN               string  `json:"vin"`
	OdometerKm        int64   `json:"odometerKm"`
	OdometerUpdatedAt *string `json:"odometerUpdatedAt"`
	BodyCode          string  `json:"bodyCode"`
	CoverCatalogID    string  `json:"coverCatalogId"`
	CoverSource       string  `json:"coverSource"`
	CoverURL          string  `json:"coverUrl"`
	CoverShareURL     string  `json:"coverShareUrl"`
	PhotoPath         *string `json:"-"`
	PhotoUpdatedAt    *string `json:"-"`
}

type ServiceBookWork struct {
	DossierWork
	ID               int64                   `json:"id"`
	HandoverEligible bool                    `json:"handoverEligible,omitempty"`
	ExpenseID        *int64                  `json:"expenseId,omitempty"`
	Operation        string                  `json:"operation,omitempty"`
	AmountKopecks    *domain.Kopecks         `json:"amountKopecks"`
	Comment          string                  `json:"comment"`
	Supplies         []domain.UsedSupply     `json:"supplies,omitempty"`
	Attachments      []ServiceBookAttachment `json:"attachments"`
	createdAt        string
	verification     domain.VerificationLevel
}

type ServiceBookAttachment struct {
	ID           int64  `json:"id"`
	OriginalName string `json:"originalName"`
}

type ServiceBookReading struct {
	ID            int64                  `json:"id"`
	OdometerKm    int64                  `json:"odometerKm"`
	RecordedDate  string                 `json:"recordedDate"`
	Source        string                 `json:"source"`
	Archived      bool                   `json:"archived"`
	CaptureSource domain.TelemetrySource `json:"captureSource,omitempty"`
	ObservedAt    string                 `json:"observedAt,omitempty"`
	createdDate   string
	createdAt     string
	verification  domain.VerificationLevel
}

func (r ServiceBookReading) provenance() string {
	if r.CaptureSource != "" {
		return string(r.CaptureSource)
	}
	return r.Source
}

func (s *MaintenanceRepo) ServiceBook(ctx context.Context) (ServiceBook, error) {
	return buildServiceBook(ctx, s.DB, s.isPG(), s.scope.CarID)
}

func buildServiceBook(ctx context.Context, db *sql.DB, pg bool, carID domain.CarID) (ServiceBook, error) {
	tx, err := db.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return ServiceBook{}, err
	}
	defer tx.Rollback()

	car, err := queryServiceBookCar(ctx, tx, carID)
	if err != nil {
		return ServiceBook{}, err
	}
	today := domain.Today()
	works, workIndex, err := queryServiceBookWorks(ctx, tx, pg, carID, today, true, false)
	if err != nil {
		return ServiceBook{}, err
	}
	if len(works) > 0 {
		if err = attachServiceBookFiles(ctx, tx, carID, works, workIndex); err != nil {
			return ServiceBook{}, err
		}
	}
	readings, err := queryServiceBookReadings(ctx, tx, carID, today)
	if err != nil {
		return ServiceBook{}, err
	}
	return ServiceBook{Car: car, Works: works, Readings: readings}, nil
}

func queryServiceBookCar(ctx context.Context, db rowQuerier, carID domain.CarID) (ServiceBookCar, error) {
	var car ServiceBookCar
	err := db.QueryRowContext(ctx, `
		SELECT name, spec, plate, vin, odometer_km, odometer_updated_at,
		       body_code, cover_catalog_id, cover_source, photo_path, photo_updated_at
		FROM cars WHERE id = ?`, carID).Scan(
		&car.Name, &car.Spec, &car.Plate, &car.VIN, &car.OdometerKm, &car.OdometerUpdatedAt,
		&car.BodyCode, &car.CoverCatalogID, &car.CoverSource, &car.PhotoPath, &car.PhotoUpdatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ServiceBookCar{}, ErrNotFound
	}
	return car, err
}

// Bind the car as ?1 so SQLite can find non-technical imports once per car.
// Only wash/detailing bookings create service logs in the pilot scope, even
// when a prepaid pass means no expense is recorded.
func technicalServiceLog(pg bool) string {
	return `sl.kind IN ('service', 'repair')
	AND sl.idempotency_scope IS DISTINCT FROM 'pilot'
	AND NOT EXISTS (SELECT 1 FROM expenses ex
	    WHERE ex.car_id = sl.car_id AND ex.id = ` + linkedExpenseID + ` AND ex.category <> 'service')
	AND sl.id NOT IN (
	    SELECT ids.value FROM telegram_intake_batches batch
	    JOIN expenses ex ON ex.car_id = batch.car_id AND ex.id = batch.expense_id
	    JOIN ` + sqlJSONEachInts(pg, "batch.service_log_ids", "ids") + ` ON TRUE
	    WHERE batch.car_id = ?1 AND ex.category <> 'service' AND ids.value IS NOT NULL
	)`

}

// Telegram intake can associate several works with a single order, instead
// of setting expense_id on the individual log. A plain upload is only evidence
// of a file, never proof of a receipt or its contents.
func serviceBookHistory(pg bool) string {
	return `
	WITH intake AS MATERIALIZED (
	    SELECT ids.value AS log_id, b.expense_id, b.attachment_id
	    FROM telegram_intake_batches b JOIN ` + sqlJSONEachInts(pg, "b.service_log_ids", "ids") + ` ON TRUE
	    WHERE b.car_id = ?1
	)
	SELECT sl.id, sl.kind, sl.title, sl.done_date, sl.odometer_km, sl.created_at,
	    CASE
	        WHEN e.source = 'qr' THEN 'qr'
	        WHEN (e.source = 'photo' AND i.attachment_id IS NOT NULL)
	             OR e.id IN (SELECT ids.value FROM receipt_expense_batches b
	                         JOIN ` + sqlJSONEachInts(pg, "b.expense_ids", "ids") + ` ON TRUE WHERE b.car_id = ?1) THEN 'receipt'
	        WHEN i.attachment_id IS NOT NULL
	             OR EXISTS (SELECT 1 FROM attachments a WHERE a.car_id = sl.car_id AND a.service_log_id = sl.id AND a.deleted_at IS NULL)
	             OR EXISTS (SELECT 1 FROM attachments a WHERE a.car_id = sl.car_id AND a.expense_id = e.id AND a.deleted_at IS NULL) THEN 'attachment'
	        ELSE 'none'
	    END,
	    (SELECT ` + sqlJSONAgg(pg, sqlJSONObj(pg, "'name', p.name, 'sku', p.sku, 'manufacturer', p.manufacturer")+" ORDER BY p.name, p.sku") + `
	     FROM installed_parts p WHERE p.car_id = sl.car_id AND p.service_log_id = sl.id),
	    ` + workVerificationSQL(pg) + `,
	    ` + workFallbackVerificationSQL(pg) + `,
	    COALESCE(e.ofd_fiscal_key, '') `
}

func workVerificationSQL(pg bool) string {
	return `CASE
	    WHEN e.ofd_fiscal_key <> '' OR e.source = 'qr' THEN 'ofd'
	    ` + workFallbackVerificationCase(pg) + `
	    ELSE 'self_reported'
	END`
}

func workFallbackVerificationSQL(pg bool) string {
	return `CASE
	    ` + workFallbackVerificationCase(pg) + `
	    ELSE 'self_reported'
	END`
}

func workFallbackVerificationCase(pg bool) string {
	return `WHEN e.source IN ('sber','tbank','alfa','vtb','ozon','yandex_pay','raiffeisen','bank') THEN 'bank'
	    WHEN EXISTS (SELECT 1 FROM pilot_requests pr WHERE pr.car_id = sl.car_id AND pr.log_id = sl.id AND pr.state IN ('confirmed', 'reported')) THEN 'partner'
	    WHEN (e.source = 'photo' AND i.attachment_id IS NOT NULL)
	         OR e.id IN (SELECT ids.value FROM receipt_expense_batches b
	                     JOIN ` + sqlJSONEachInts(pg, "b.expense_ids", "ids") + ` ON TRUE WHERE b.car_id = ?1)
	         OR i.attachment_id IS NOT NULL
	         OR EXISTS (SELECT 1 FROM attachments a WHERE a.car_id = sl.car_id AND a.service_log_id = sl.id AND a.deleted_at IS NULL)
	         OR EXISTS (SELECT 1 FROM attachments a WHERE a.car_id = sl.car_id AND a.expense_id = e.id AND a.deleted_at IS NULL) THEN 'photo_odo'`
}

const readingVerificationSQL = `CASE
	WHEN (` + handoverCaptureSourceSQL + `) IS NOT NULL THEN 'photo_odo'
	WHEN source = 'expense' AND EXISTS (
	    SELECT 1 FROM expenses e WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id
	    AND (e.ofd_fiscal_key <> '' OR e.source = 'qr')) THEN 'ofd'
	WHEN source = 'expense' AND EXISTS (
	    SELECT 1 FROM expenses e WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id
	    AND e.source IN ('sber','tbank','alfa','vtb','ozon','yandex_pay','raiffeisen','bank')) THEN 'bank'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM service_logs sl JOIN expenses e ON e.car_id = sl.car_id AND e.id = sl.expense_id
	    WHERE sl.car_id = odometer_readings.car_id AND sl.id = odometer_readings.service_log_id
	    AND (e.ofd_fiscal_key <> '' OR e.source = 'qr')) THEN 'ofd'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM service_logs sl JOIN expenses e ON e.car_id = sl.car_id AND e.id = sl.expense_id
	    WHERE sl.car_id = odometer_readings.car_id AND sl.id = odometer_readings.service_log_id
	    AND e.source IN ('sber','tbank','alfa','vtb','ozon','yandex_pay','raiffeisen','bank')) THEN 'bank'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM pilot_requests pr WHERE pr.car_id = odometer_readings.car_id
	    AND pr.log_id = odometer_readings.service_log_id AND pr.state IN ('confirmed', 'reported')) THEN 'partner'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM attachments a WHERE a.car_id = odometer_readings.car_id
	    AND a.service_log_id = odometer_readings.service_log_id AND a.deleted_at IS NULL) THEN 'photo_odo'
	WHEN source = 'expense' AND EXISTS (
	    SELECT 1 FROM expenses e WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id
	    AND e.source = 'photo') THEN 'photo_odo'
	ELSE 'self_reported'
END`

const readingFallbackVerificationSQL = `CASE
	WHEN source = 'expense' AND EXISTS (
	    SELECT 1 FROM expenses e WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id
	    AND e.source IN ('sber','tbank','alfa','vtb','ozon','yandex_pay','raiffeisen','bank')) THEN 'bank'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM service_logs sl JOIN expenses e ON e.car_id = sl.car_id AND e.id = sl.expense_id
	    WHERE sl.car_id = odometer_readings.car_id AND sl.id = odometer_readings.service_log_id
	    AND e.source IN ('sber','tbank','alfa','vtb','ozon','yandex_pay','raiffeisen','bank')) THEN 'bank'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM pilot_requests pr WHERE pr.car_id = odometer_readings.car_id
	    AND pr.log_id = odometer_readings.service_log_id AND pr.state IN ('confirmed', 'reported')) THEN 'partner'
	WHEN source = 'service' AND EXISTS (
	    SELECT 1 FROM attachments a WHERE a.car_id = odometer_readings.car_id
	    AND a.service_log_id = odometer_readings.service_log_id AND a.deleted_at IS NULL) THEN 'photo_odo'
	WHEN source = 'expense' AND EXISTS (
	    SELECT 1 FROM expenses e WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id
	    AND e.source = 'photo') THEN 'photo_odo'
	ELSE 'self_reported'
END`

const readingOFDKeySQL = `COALESCE(CASE
	WHEN source = 'expense' THEN (
	    SELECT e.ofd_fiscal_key FROM expenses e
	    WHERE e.car_id = odometer_readings.car_id AND e.id = odometer_readings.expense_id)
	WHEN source = 'service' THEN (
	    SELECT e.ofd_fiscal_key FROM service_logs sl
	    JOIN expenses e ON e.car_id = sl.car_id AND e.id = sl.expense_id
	    WHERE sl.car_id = odometer_readings.car_id AND sl.id = odometer_readings.service_log_id)
	ELSE ''
END, '')`

func queryServiceBookWorks(ctx context.Context, db rowsQuerier, pg bool, carID domain.CarID, today string, private, showAmounts bool) ([]ServiceBookWork, map[int64]int, error) {
	query, filter := serviceBookHistory(pg), technicalServiceLog(pg)
	if private {
		query += `, e.id, COALESCE((SELECT operation FROM work_order_prices p
			WHERE p.car_id = sl.car_id AND p.service_log_id = sl.id), ''),
			sl.comment,` + logSuppliesSQL(pg) + `, (` + technicalServiceLog(pg) + `)`
		filter = "sl.kind IN ('service', 'repair')"
	}
	if private || showAmounts {
		query += ", sl.amount_kopecks"
	}
	rows, err := db.QueryContext(ctx, query+`
		FROM service_logs sl
		LEFT JOIN intake i ON i.log_id = sl.id
		LEFT JOIN expenses e ON e.car_id = sl.car_id AND e.id = COALESCE(`+linkedExpenseID+`, i.expense_id)
		WHERE sl.car_id = ?1 AND `+filter+`
		ORDER BY sl.done_date DESC, sl.id DESC`, carID)
	if err != nil {
		return nil, nil, err
	}
	defer rows.Close()

	works := make([]ServiceBookWork, 0)
	index := make(map[int64]int)
	for rows.Next() {
		var work ServiceBookWork
		var parts, supplies []byte
		var verification, fallback, ofdKey string
		fields := []any{&work.ID, &work.Kind, &work.Title, &work.DoneDate, &work.OdometerKm, &work.createdAt, &work.Evidence, &parts, &verification, &fallback, &ofdKey}
		if private {
			fields = append(fields, &work.ExpenseID, &work.Operation, &work.Comment, &supplies, &work.HandoverEligible)
		}
		if private || showAmounts {
			fields = append(fields, &work.AmountKopecks)
		}
		if err = rows.Scan(fields...); err != nil {
			return nil, nil, err
		}
		work.verification = domain.VerificationLevelFor(verification)
		if work.verification == domain.VerificationOFD && !domain.ValidOFDFiscalKey(ofdKey) {
			work.verification = domain.VerificationLevelFor(fallback)
		}
		if err = json.Unmarshal(parts, &work.Parts); err != nil {
			return nil, nil, err
		}
		if private {
			if err = json.Unmarshal(supplies, &work.Supplies); err != nil {
				return nil, nil, err
			}
			work.Attachments = []ServiceBookAttachment{}
			index[work.ID] = len(works)
		}
		work.CreatedDate, work.Archived = chronology(work.createdAt, work.DoneDate, today)
		works = append(works, work)
	}
	return works, index, rows.Err()
}

func attachServiceBookFiles(ctx context.Context, db rowsQuerier, carID domain.CarID, works []ServiceBookWork, index map[int64]int) error {
	rows, err := db.QueryContext(ctx, `
		SELECT sl.id, a.id, a.original_name
		FROM attachments a
		JOIN service_logs sl ON sl.car_id = a.car_id AND sl.id = a.service_log_id
		WHERE sl.car_id = ? AND sl.kind IN ('service', 'repair') AND a.deleted_at IS NULL
		UNION ALL
		SELECT sl.id, a.id, a.original_name
		FROM attachments a
		JOIN service_logs sl ON sl.car_id = a.car_id AND `+linkedExpenseID+` = a.expense_id
		WHERE sl.car_id = ? AND sl.kind IN ('service', 'repair') AND a.deleted_at IS NULL
		ORDER BY 2 DESC`, carID, carID)
	if err != nil {
		return err
	}
	defer rows.Close()

	for rows.Next() {
		var workID int64
		var att ServiceBookAttachment
		if err = rows.Scan(&workID, &att.ID, &att.OriginalName); err != nil {
			return err
		}
		i, ok := index[workID]
		if !ok {
			continue
		}
		works[i].Attachments = append(works[i].Attachments, att)
	}
	return rows.Err()
}

func queryServiceBookReadings(ctx context.Context, db rowsQuerier, carID domain.CarID, today string) ([]ServiceBookReading, error) {
	rows, err := db.QueryContext(ctx, `
		SELECT id, odometer_km, recorded_date, source, created_at, (`+mileageObservationSQL+`), `+handoverCaptureSourceSQL+`,
		       (`+readingVerificationSQL+`), (`+readingFallbackVerificationSQL+`), (`+readingOFDKeySQL+`)
		FROM odometer_readings
		WHERE car_id = ?
		ORDER BY recorded_date DESC, odometer_km DESC, id DESC`, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	readings := make([]ServiceBookReading, 0)
	for rows.Next() {
		var r ServiceBookReading
		var observedAt, handoverSource sql.NullString
		var verification, fallback, ofdKey string
		if err = rows.Scan(&r.ID, &r.OdometerKm, &r.RecordedDate, &r.Source, &r.createdAt, &observedAt, &handoverSource, &verification, &fallback, &ofdKey); err != nil {
			return nil, err
		}
		r.verification = domain.VerificationLevelFor(verification)
		if r.verification == domain.VerificationOFD && !domain.ValidOFDFiscalKey(ofdKey) {
			r.verification = domain.VerificationLevelFor(fallback)
		}
		if observedAt.Valid || handoverSource.Valid {
			r.CaptureSource = domain.TelemetryHomeAssistant
			r.ObservedAt = observedAt.String
		}
		r.createdDate, r.Archived = chronology(r.createdAt, r.RecordedDate, today)
		readings = append(readings, r)
	}
	return readings, rows.Err()
}
