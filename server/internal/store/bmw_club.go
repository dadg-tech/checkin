package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/domain"
)

const clubMinOwners = 10

// The client uses variantId from the BMW catalogue. Treat it as a
// self-declared cohort, never as a verified identity or fitment.
var clubVariant = regexp.MustCompile(`^[A-Z][A-Z0-9]{2,3}/[A-ZÉ0-9][A-ZÉ0-9 .-]{1,41}/([A-Z0-9.-]{2,15}|eDrive( [56])?)$`)

// Keep unknown engine placeholders in their original modification cohort.
func clubCohortKey(variant string) string {
	chassis, rest, _ := strings.Cut(variant, "/")
	_, engine, _ := strings.Cut(rest, "/")
	switch engine {
	case "", "UNKNOWN", "UNK", "NA", "N-A", "N.A.", "NONE", "-", "--":
		return variant
	}
	return chassis + "/" + engine
}

func clubCohortPattern(variant string) string {
	key := clubCohortKey(variant)
	if key == variant {
		return key
	}
	return strings.Replace(key, "/", "/%/", 1)
}

var clubCities = []string{
	"Волгоград", "Воронеж", "Екатеринбург", "Казань", "Краснодар", "Красноярск", "Москва",
	"Нижний Новгород", "Новосибирск", "Омск", "Пермь", "Ростов-на-Дону", "Самара",
	"Санкт-Петербург", "Уфа", "Челябинск",
}

type BMWClubConsent struct {
	Consent bool   `json:"consent"`
	Variant string `json:"variant"`
	City    string `json:"city"`
}

type BMWClubReport struct {
	Variant string   `json:"variant"`
	City    string   `json:"city"`
	Cities  []string `json:"cities"`
	From    string   `json:"from"`
	To      string   `json:"to"`

	ShareIssueMileage bool              `json:"shareIssueMileage,omitempty"`
	IssueForecast     []clubMileageBand `json:"issueForecast,omitempty"`

	Monthly *clubMean   `json:"monthlyKopecks,omitempty"`
	Annual  *clubMean   `json:"annualKopecks,omitempty"`
	Service *clubMean   `json:"serviceKopecks,omitempty"`
	Local   *clubMean   `json:"cityServiceKopecks,omitempty"`
	Fuel    *clubMean   `json:"fuelTenths,omitempty"`
	Repairs []clubZone  `json:"repairs,omitempty"`
	Issues  []clubZone  `json:"issues,omitempty"`
	Parts   []clubPart  `json:"parts,omitempty"`
	Prices  []ClubPrice `json:"prices,omitempty"`
}

type clubMean struct {
	Owners int   `json:"owners"`
	Value  int64 `json:"value"`
}

type clubZone struct {
	Zone   domain.ServiceZone `json:"zone"`
	Owners int                `json:"owners"`
}

type clubPart struct {
	Category       string      `json:"category"`
	InstallationKm *clubMean   `json:"installationKm,omitempty"`
	Brands         []clubBrand `json:"brands,omitempty"`
}

type clubBrand struct {
	Name   string `json:"name"`
	Owners int    `json:"owners"`
}

func (s *carCore) clubOwner(ctx context.Context) bool {
	return s.requireOwner(ctx) == nil
}

func (s *ClubRepo) JoinBMWClub(ctx context.Context, consent BMWClubConsent) error {
	if !s.clubOwner(ctx) {
		return ErrCarForbidden
	}
	if !consent.Consent {
		return &domain.ValidationError{Field: "consent", Message: "Подтвердите участие в статистике BMW Club."}
	}
	if !clubVariant.MatchString(consent.Variant) {
		return &domain.ValidationError{Field: "variant", Message: "Выберите модификацию BMW из справочника."}
	}
	if consent.City != "" && !slices.Contains(clubCities, consent.City) {
		return &domain.ValidationError{Field: "city", Message: "Выберите город из списка или оставьте поле пустым."}
	}
	result, err := s.DB.ExecContext(ctx, `
        INSERT INTO bmw_club_consent(car_id,variant,city,consented_at)
        SELECT id, ?, ?, ? FROM cars WHERE id=? AND user_id=? AND archived_at IS NULL
        ON CONFLICT(car_id) DO UPDATE SET variant=excluded.variant,city=excluded.city,
            consented_at=CASE WHEN bmw_club_consent.variant=excluded.variant AND bmw_club_consent.city=excluded.city
                THEN bmw_club_consent.consented_at ELSE excluded.consented_at END`,
		consent.Variant, consent.City, domain.Timestamp(), s.scope.CarID, s.scope.UserID)
	return checkDeleted(result, err)
}

func (s *ClubRepo) LeaveBMWClub(ctx context.Context) error {
	if !s.clubOwner(ctx) {
		return ErrCarForbidden
	}
	_, err := s.DB.ExecContext(ctx, `DELETE FROM bmw_club_consent WHERE car_id=? AND
        EXISTS(SELECT 1 FROM cars WHERE id=? AND user_id=?)`, s.scope.CarID, s.scope.CarID, s.scope.UserID)
	return err
}

// Evaluate the same fixed cohort for every metric. One owner contributes
// one active car (the oldest car ID among enrolled cars) regardless of garage size.
const clubCohort = `WITH cohort AS (
    SELECT min(c.id) AS car_id
    FROM bmw_club_consent b JOIN cars c ON c.id=b.car_id
    WHERE b.variant LIKE ?1 AND c.archived_at IS NULL GROUP BY c.user_id
) `

func (s *ClubRepo) BMWClub(ctx context.Context, now time.Time) (BMWClubReport, error) {
	if !s.clubOwner(ctx) {
		return BMWClubReport{}, ErrCarForbidden
	}
	end := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	report := BMWClubReport{Cities: clubCities, From: end.AddDate(-1, 0, 0).Format(time.DateOnly), To: end.AddDate(0, 0, -1).Format(time.DateOnly)}
	tx, err := s.summaryDB().BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return BMWClubReport{}, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `
        SELECT variant,city FROM bmw_club_consent b JOIN cars c ON c.id=b.car_id
        WHERE c.id=? AND c.user_id=? AND c.archived_at IS NULL`, s.scope.CarID, s.scope.UserID).Scan(&report.Variant, &report.City)
	if errors.Is(err, sql.ErrNoRows) {
		return report, nil
	}
	if err != nil {
		return BMWClubReport{}, err
	}
	var n int
	if err = tx.QueryRowContext(ctx, clubCohort+"SELECT count(*) FROM cohort", clubCohortPattern(report.Variant)).Scan(&n); err != nil {
		return BMWClubReport{}, err
	}
	pg := s.isPG()
	if err = report.forecast(ctx, tx, pg, s.scope.CarID, n); err != nil {
		return BMWClubReport{}, err
	}
	if n < clubMinOwners {
		return report, nil
	}
	if err = report.costs(ctx, tx); err != nil {
		return BMWClubReport{}, err
	}
	if err = report.zones(ctx, tx, pg); err != nil {
		return BMWClubReport{}, err
	}
	if err = report.parts(ctx, tx); err != nil {
		return BMWClubReport{}, err
	}
	if err = report.prices(ctx, tx); err != nil {
		return BMWClubReport{}, err
	}
	return report, nil
}

// Never expose an exact group size, nor a metric below the threshold.
func ownerBand(n int) int { return n / clubMinOwners * clubMinOwners }

type clubSample struct {
	count int
	sum   int64
}

func (s *clubSample) add(value int64) { s.count++; s.sum += value }
func (s clubSample) mean(step int64) *clubMean {
	if s.count < clubMinOwners {
		return nil
	}
	denom := step * int64(s.count)
	return &clubMean{Owners: ownerBand(s.count), Value: ((s.sum + denom/2) / denom) * step}
}

func (r *BMWClubReport) costs(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, clubCohort+`
        SELECT e.car_id,b.city,e.entry_date,e.category,e.amount_kopecks,
            e.odometer_km,e.liters_ml,e.is_full_tank,e.missed_previous,
            `+ambiguousFuelFill+`, e.refund_of_expense_id IS NOT NULL, e.ledger_currency
        FROM cohort c JOIN expenses e ON e.car_id=c.car_id JOIN bmw_club_consent b ON b.car_id=c.car_id
        WHERE e.entry_date BETWEEN ?2 AND ?3
        ORDER BY e.car_id,e.entry_date,e.id`, clubCohortPattern(r.Variant), r.From, r.To)
	if err != nil {
		return err
	}
	defer rows.Close()
	type ledger struct {
		id                             int64
		city, lastMonth, lastService   string
		total, months, service, visits int64
		interval                       fuelInterval
		fuel                           clubSample
	}
	var monthly, annual, service, fuel clubSample
	byCity := make(map[string]clubSample)
	var car ledger
	// Exclude extreme totals to avoid arithmetic overflow or a single
	// corrupted record dominating an entire group.
	const capKopecks = 10_000_000_000
	finish := func() {
		if car.months > 0 && car.total <= capKopecks {
			monthly.add(car.total / car.months)
			if car.months == 12 {
				annual.add(car.total)
			}
		}
		if car.visits > 0 && car.service <= capKopecks {
			amount := car.service / car.visits
			service.add(amount)
			city := byCity[car.city]
			city.add(amount)
			byCity[car.city] = city
		}
		if car.fuel.count > 0 {
			fuel.add((car.fuel.sum + int64(car.fuel.count/2)) / int64(car.fuel.count))
		}
	}
	for rows.Next() {
		var fill fuelFill
		var city, category, currency string
		var id int64
		var refund bool
		if err = rows.Scan(&id, &city, &fill.date, &category, &fill.amount, &fill.km, &fill.ml, &fill.full, &fill.missed, &fill.unknown, &refund, &currency); err != nil {
			return err
		}
		if car.id != id {
			finish()
			car = ledger{id: id, city: city}
		}
		if len(fill.date) < 7 {
			continue
		}
		if category == "fuel" && !refund {
			if rate, _ := car.interval.add(fill); rate != nil && *rate > 0 && *rate <= 100 {
				car.fuel.add(int64(math.Round(*rate * 10)))
			}
		}
		if currency != "RUB" {
			continue
		}
		if month := fill.date[:7]; month != car.lastMonth {
			car.lastMonth = month
			car.months++
		}
		amount := min(int64(fill.amount), capKopecks+1)
		if refund {
			car.total = max(0, car.total-amount)
			if category == "service" {
				car.service = max(0, car.service-amount)
			}
			continue
		}
		car.total = min(car.total+amount, capKopecks+1)
		if category == "service" {
			if car.lastService != fill.date {
				car.lastService = fill.date
				car.visits++
			}
			car.service = min(car.service+amount, capKopecks+1)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	finish()
	r.Monthly = monthly.mean(10_000)
	// Do not expose a comparison that isolates a small group of partial ledgers.
	if partial := monthly.count - annual.count; partial == 0 || partial >= clubMinOwners {
		r.Annual = annual.mean(10_000)
	}
	r.Service = service.mean(10_000)
	// Subtracting all publishable cities from the national figure must
	// not isolate a small remainder. Use the same rule for every viewer.
	hidden := 0
	for city, sample := range byCity {
		if city == "" || sample.count < clubMinOwners {
			hidden += sample.count
		}
	}
	if r.City != "" && (hidden == 0 || hidden >= clubMinOwners) {
		r.Local = byCity[r.City].mean(10_000)
	}
	r.Fuel = fuel.mean(1)
	return nil
}

func (r *BMWClubReport) zones(ctx context.Context, tx *sql.Tx, pg bool) error {
	rows, err := tx.QueryContext(ctx, clubCohort+`
        SELECT 'repair',z.value,count(DISTINCT c.car_id) AS n
        FROM cohort c JOIN service_logs l ON l.car_id=c.car_id JOIN `+sqlJSONEachTexts(pg, "l.service_zones", "z")+` ON TRUE
        WHERE l.kind='repair' AND l.done_date BETWEEN ?2 AND ?3 GROUP BY z.value HAVING count(DISTINCT c.car_id)>=?4
        UNION ALL
        SELECT 'issue',z.value,count(DISTINCT c.car_id) AS n
        FROM cohort c JOIN car_issues i ON i.car_id=c.car_id JOIN `+sqlJSONEachTexts(pg, "i.service_zones", "z")+` ON TRUE
        WHERE i.reported_date BETWEEN ?2 AND ?3 GROUP BY z.value HAVING count(DISTINCT c.car_id)>=?4
        ORDER BY 3 DESC,2`, clubCohortPattern(r.Variant), r.From, r.To, clubMinOwners)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var kind string
		var zone clubZone
		if err = rows.Scan(&kind, &zone.Zone, &zone.Owners); err != nil {
			return err
		}
		if domain.ValidateServiceZones([]domain.ServiceZone{zone.Zone}) != nil {
			continue
		}
		zone.Owners = ownerBand(zone.Owners)
		if kind == "repair" {
			r.Repairs = append(r.Repairs, zone)
		} else {
			r.Issues = append(r.Issues, zone)
		}
	}
	return rows.Err()
}

// Free-text part names and SKUs never leave the server. Only fixed categories and
// brands with independent support from enough owners may appear.
var clubCategories = []struct{ label, stem string }{
	{"Колодки", "колодк"}, {"Тормозные диски", "тормозн дис"}, {"Свечи", "свеч"},
	{"Амортизаторы", "амортизатор"}, {"Аккумуляторы", "аккумулятор"},
	{"Масляные фильтры", "маслян фильтр"}, {"Воздушные фильтры", "воздушн фильтр"},
	{"Салонные фильтры", "салон фильтр"},
}
var clubBrands = []string{"ATE", "BMW", "BOSCH", "BREMBO", "DENSO", "FEBI", "KAYABA", "KYB", "LEMFÖRDER", "MAHLE", "MANN", "NGK", "SACHS", "TEXTAR", "TRW", "VARTA", "ZIMMERMANN"}

func (r *BMWClubReport) parts(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, clubCohort+`
        SELECT p.name,COALESCE(NULLIF(p.manufacturer,''),p.name||' '||p.sku),l.odometer_km,c.car_id FROM cohort c
        JOIN installed_parts p ON p.car_id=c.car_id
        JOIN service_logs l ON l.car_id=p.car_id AND l.id=p.service_log_id
        WHERE l.done_date BETWEEN ?2 AND ?3 ORDER BY c.car_id,l.done_date DESC,l.id DESC`, clubCohortPattern(r.Variant), r.From, r.To)
	if err != nil {
		return err
	}
	defer rows.Close()
	samples := make([]clubSample, len(clubCategories))
	brands := make([]map[string]int, len(clubCategories))
	var previous int64
	var counted map[int]bool
	var named map[[2]int]bool
	for rows.Next() {
		var name, brandLabel string
		var km sql.NullInt64
		var id int64
		if err = rows.Scan(&name, &brandLabel, &km, &id); err != nil {
			return err
		}
		if previous != id {
			previous = id
			counted = make(map[int]bool)
			named = make(map[[2]int]bool)
		}
		lower := strings.ToLower(name)
		for i, category := range clubCategories {
			a, b, _ := strings.Cut(category.stem, " ")
			if !strings.Contains(lower, a) || !strings.Contains(lower, b) {
				continue
			}
			if km.Valid && km.Int64 > 0 && km.Int64 <= 9_999_999 && !counted[i] {
				samples[i].add(km.Int64)
				counted[i] = true
			}
			words := strings.FieldsFunc(strings.ToUpper(brandLabel), func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) })
			for j, brand := range clubBrands {
				k := [2]int{i, j}
				if !named[k] && slices.Contains(words, brand) {
					if brands[i] == nil {
						brands[i] = make(map[string]int)
					}
					brands[i][brand]++
					named[k] = true
				}
			}
			break
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	for i, category := range clubCategories {
		part := clubPart{Category: category.label, InstallationKm: samples[i].mean(1000)}
		for _, name := range clubBrands {
			if n := brands[i][name]; n >= clubMinOwners {
				part.Brands = append(part.Brands, clubBrand{name, ownerBand(n)})
			}
		}
		if part.InstallationKm != nil || len(part.Brands) > 0 {
			r.Parts = append(r.Parts, part)
		}
	}
	return nil
}
