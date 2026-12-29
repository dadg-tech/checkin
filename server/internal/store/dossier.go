package store

import (
	"context"
	"database/sql"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/domain"
)

// Only these fields may be passed to the public page. Never embed a private
// service book, car, part, or warranty here: they carry personal data.
type Dossier struct {
	Name, Spec, MaskedVIN                    string
	OdometerKm                               int64
	LiveSince, LiveUntil                     string
	LiveCount, AttachmentCount, ReceiptCount int
	TransparencyIndex                        domain.TransparencyIndex `json:"transparencyIndex"`
	Works                                    []DossierWork
	Readings                                 []DossierReading
	Warranties                               []DossierWarranty
	TireSets                                 []DossierTireSet
}

type DossierWork struct {
	PublishedAmount *domain.Kopecks          `json:"-"`
	Kind            domain.ServiceLogKind    `json:"kind"`
	Title           string                   `json:"title"`
	DoneDate        string                   `json:"doneDate"`
	OdometerKm      *int64                   `json:"odometerKm"`
	Archived        bool                     `json:"archived"`
	Evidence        string                   `json:"evidence"`
	Verification    domain.VerificationLevel `json:"-"`
	Parts           []DossierPart            `json:"parts"`
	CreatedDate     string                   `json:"-"`
}

type DossierPart struct {
	Name         string `json:"name"`
	SKU          string `json:"sku"`
	Manufacturer string `json:"manufacturer,omitempty"`
}

type DossierReading struct {
	RecordedDate, CreatedDate, Source string
	OdometerKm                        int64
	Archived                          bool
	Verification                      domain.VerificationLevel
}

type DossierWarranty struct {
	Title, EndDate string
	EndKm          *int64
}

type DossierTireSet struct {
	Season       domain.TireSeason
	Model, Size  string
	PurchaseDate *string
	Installed    bool
}

// Technical labels can repeat the VIN or plate, sometimes with spaces or
// hyphens. Redact those occurrences as well as explicitly labelled prices.
func redactCarIdentifiers(vin, plate string) func(string) string {
	return RedactCarText(vin, plate, true, true)
}

// RedactCarText masks the car's VIN/plate, contact details, and/or explicitly
// labelled ruble amounts, matching the workshop export redaction rules.
func RedactCarText(vin, plate string, identifiers, amounts bool) func(string) string {
	patterns := make([]string, 0, 8)
	if identifiers || amounts {
		patterns = append(patterns,
			`[\p{L}\p{N}._%+\-]+@[\p{L}\p{N}.\-]+\.[\p{L}]{2,}`,
			`\+?7[\s().\-]*\d{3}[\s().\-]*\d{3}[\s().\-]*\d{2}[\s().\-]*\d{2}`,
			`8[\s().\-]*\d{3}[\s().\-]*\d{3}[\s().\-]*\d{2}[\s().\-]*\d{2}`,
			`\+?\d{10,15}`,
		)
	}
	if amounts {
		patterns = append(patterns, domain.RublesPattern+`[\s\p{Zs}]*(?:₽|руб(?:лей|ля|ль|\.)?|р\.)`)
	}
	if identifiers {
		for _, id := range []string{vin, plate} {
			var letters []string
			for _, r := range id {
				if unicode.IsLetter(r) || unicode.IsDigit(r) {
					letter := string(r)
					// Russian plates are often retyped with Latin letters.
					for _, pair := range []string{"AА", "BВ", "EЕ", "KК", "MМ", "HН", "OО", "PР", "CС", "TТ", "YУ", "XХ"} {
						if strings.ContainsRune(pair, unicode.ToUpper(r)) {
							letter = "[" + pair + "]"
							break
						}
					}
					letters = append(letters, letter)
				}
			}
			if len(letters) > 0 {
				patterns = append(patterns, strings.Join(letters, `[^\p{L}\p{N}]*`))
			}
		}
	}
	if len(patterns) == 0 {
		return func(s string) string { return s }
	}
	re := regexp.MustCompile("(?i)" + strings.Join(patterns, "|"))
	// Keep the result within the original field's length limit for transfers.
	return func(s string) string { return re.ReplaceAllString(s, "…") }
}

// Event dates are calendar dates in the garage's timezone, while server
// timestamps are UTC. Missing timestamps and future-dated entries cannot
// establish when the owner started keeping a real-time history.
func chronology(createdAt, eventDate, today string) (createdDate string, archived bool) {
	if stamp, err := time.Parse(time.RFC3339Nano, createdAt); err == nil {
		createdDate = stamp.Local().Format(time.DateOnly)
	} else if domain.ValidateDate("", createdAt) == nil {
		createdDate = createdAt
	} else {
		return "", true
	}
	return createdDate, createdDate > today || eventDate > createdDate ||
		eventDate < domain.AddCalendarDays(createdDate, -30)
}

func (d *Dossier) observe(createdDate string, archived bool) {
	if archived {
		return
	}
	d.LiveCount++
	if d.LiveSince == "" || createdDate < d.LiveSince {
		d.LiveSince = createdDate
	}
	d.LiveUntil = max(d.LiveUntil, createdDate)
}

func (s *SharingRepo) Dossier(ctx context.Context, token, today string) (Dossier, error) {
	showAmounts := len(token) == len(pricedDossierPrefix)+43 && strings.HasPrefix(token, pricedDossierPrefix)
	if len(token) != 43 && !showAmounts {
		return Dossier{}, ErrNotFound
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Dossier{}, err
	}
	defer tx.Rollback()

	var carID domain.CarID
	cutoff := time.Now().UTC().Add(-30 * 24 * time.Hour).Format(time.RFC3339Nano)
	err = tx.QueryRowContext(ctx, `
		SELECT c.id FROM dossier_shares ds JOIN cars c ON c.id = ds.car_id
		WHERE ds.token = ? AND c.archived_at IS NULL AND ds.created_at > ?`, linkDigest(token), cutoff).Scan(&carID)
	if errors.Is(err, sql.ErrNoRows) {
		return Dossier{}, ErrNotFound
	}
	if err != nil {
		return Dossier{}, err
	}
	d, err := loadDossier(ctx, tx, s.IsPostgres(), carID, today, showAmounts)
	if err != nil {
		return Dossier{}, err
	}
	return d, tx.Commit()
}

func (s *DossierRepo) PreviewDossier(ctx context.Context, today string, showAmounts bool) (Dossier, error) {
	if err := s.requireOwner(ctx); err != nil {
		return Dossier{}, err
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return Dossier{}, err
	}
	defer tx.Rollback()
	d, err := loadDossier(ctx, tx, s.account.IsPostgres(), s.scope.CarID, today, showAmounts)
	if err != nil {
		return Dossier{}, err
	}
	return d, tx.Commit()
}

func loadDossier(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, today string, showAmounts bool) (Dossier, error) {
	var d Dossier
	var vin, plate string
	err := tx.QueryRowContext(ctx, `
		SELECT name, spec, vin, plate, odometer_km FROM cars WHERE id = ? AND archived_at IS NULL`, carID).
		Scan(&d.Name, &d.Spec, &vin, &plate, &d.OdometerKm)
	if errors.Is(err, sql.ErrNoRows) {
		return Dossier{}, ErrNotFound
	}
	if err != nil {
		return Dossier{}, err
	}
	if len(vin) == 17 {
		d.MaskedVIN = vin[:3] + "••••••••••" + vin[13:]
	}
	redact := redactCarIdentifiers(vin, plate)
	d.Name, d.Spec = redact(d.Name), redact(d.Spec)

	works, _, err := queryServiceBookWorks(ctx, tx, pg, carID, today, false, showAmounts)
	if err != nil {
		return Dossier{}, err
	}
	for _, work := range works {
		work.Title = redact(work.Title)
		work.PublishedAmount = work.AmountKopecks
		work.DossierWork.Verification = work.verification
		for i, p := range work.Parts {
			work.Parts[i] = DossierPart{Name: redact(p.Name), SKU: redact(p.SKU)}
		}
		d.observe(work.CreatedDate, work.Archived)
		if work.Evidence == "attachment" {
			d.AttachmentCount++
		}
		d.Works = append(d.Works, work.DossierWork)
	}
	if err = tx.QueryRowContext(ctx, technicalReceiptCount(pg), carID).Scan(&d.ReceiptCount); err != nil {
		return Dossier{}, err
	}
	readings, err := queryServiceBookReadings(ctx, tx, carID, today)
	if err != nil {
		return Dossier{}, err
	}
	for _, r := range readings {
		d.observe(r.createdDate, r.Archived)
		d.Readings = append(d.Readings, DossierReading{
			RecordedDate: r.RecordedDate, CreatedDate: r.createdDate, Source: r.provenance(), OdometerKm: r.OdometerKm, Archived: r.Archived,
			Verification: r.verification,
		})
	}
	if err = d.activeWarranties(ctx, tx, pg, carID, today, redact); err != nil {
		return Dossier{}, err
	}
	if err = d.tireSets(ctx, tx, carID, redact); err != nil {
		return Dossier{}, err
	}
	entries := make([]domain.VerificationEntry, 0, len(d.Works)+len(d.Readings))
	for _, work := range d.Works {
		entries = append(entries, domain.VerificationEntry{Level: work.Verification, Archived: work.Archived})
	}
	for _, reading := range d.Readings {
		entries = append(entries, domain.VerificationEntry{Level: reading.Verification, Archived: reading.Archived})
	}
	d.TransparencyIndex = domain.ComputeTransparencyIndex(entries)
	return d, nil
}

// One order can cover multiple works or be split into several expenses.
// Count each source batch once, including a service QR without a separate log.
func technicalReceiptCount(pg bool) string {
	return `
	WITH receipts AS (
	    SELECT ids.value AS expense_id, 'web:' || b.request_key AS source
	    FROM receipt_expense_batches b JOIN ` + sqlJSONEachInts(pg, "b.expense_ids", "ids") + ` ON TRUE WHERE b.car_id = ?1
	), intake AS (
	    SELECT b.expense_id, b.id, b.attachment_id FROM telegram_intake_batches b WHERE b.car_id = ?1
	    UNION ALL
	    SELECT ids.value, b.id, b.attachment_id FROM telegram_intake_batches b
	    JOIN ` + sqlJSONEachInts(pg, "b.additional_expense_ids", "ids") + ` ON TRUE WHERE b.car_id = ?1
	)
	SELECT COUNT(DISTINCT COALESCE(r.source, 'tg:' || i.id, 'qr:' || e.id))
	FROM expenses e
	LEFT JOIN receipts r ON r.expense_id = e.id
	LEFT JOIN intake i ON i.expense_id = e.id
	WHERE e.car_id = ?1 AND e.category = 'service'
	  AND (e.source = 'qr' OR r.source IS NOT NULL OR (e.source = 'photo' AND i.attachment_id IS NOT NULL))
	  AND NOT EXISTS (SELECT 1 FROM service_logs sl WHERE sl.car_id = ?1 AND sl.expense_id = e.id
	                  AND (sl.kind = 'document' OR sl.idempotency_scope = 'pilot'))`

}

func (d *Dossier) activeWarranties(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, today string, redact func(string) string) error {
	rows, err := tx.QueryContext(ctx, `
        SELECT w.title, w.start_date, w.months, w.start_km, w.distance_km
        FROM warranties w
        LEFT JOIN expenses e ON e.car_id = w.car_id AND e.id = w.expense_id
        LEFT JOIN service_logs sl ON sl.car_id = w.car_id AND sl.id = w.service_log_id
        WHERE w.car_id = ?1 AND w.start_date <= ?2
            AND (e.category = 'service' OR (`+technicalServiceLog(pg)+`))
        ORDER BY w.start_date DESC, w.id`, carID, today)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var w domain.Warranty
		if err := rows.Scan(&w.Title, &w.StartDate, &w.Months, &w.StartKm, &w.DistanceKm); err != nil {
			return err
		}
		w.Evaluate(domain.Car{OdometerKm: d.OdometerKm}, today, domain.MileageForecast{})
		if !w.Expired {
			d.Warranties = append(d.Warranties, DossierWarranty{Title: redact(w.Title), EndDate: w.EndDate, EndKm: w.EndKm})
		}
	}
	return rows.Err()
}

func (d *Dossier) tireSets(ctx context.Context, tx *sql.Tx, carID domain.CarID, redact func(string) string) error {
	rows, err := tx.QueryContext(ctx, `
        SELECT season, model, size, purchase_date, season IS NOT DISTINCT FROM (
            SELECT season FROM tire_changeovers WHERE car_id = ?1
            ORDER BY date DESC, odometer_km DESC LIMIT 1)
        FROM tire_sets WHERE car_id = ?1 ORDER BY season`, carID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var set DossierTireSet
		if err := rows.Scan(&set.Season, &set.Model, &set.Size, &set.PurchaseDate, &set.Installed); err != nil {
			return err
		}
		// Each new car starts with two empty placeholder rows.
		if set.Model != "" || set.Size != "" || set.PurchaseDate != nil || set.Installed {
			set.Model, set.Size = redact(set.Model), redact(set.Size)
			d.TireSets = append(d.TireSets, set)
		}
	}
	return rows.Err()
}
