package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"sort"
	"time"

	"checkin/server/internal/domain"
)

type BenchmarkConsent struct {
	Consent    bool   `json:"consent"`
	Make       string `json:"make"`
	Model      string `json:"model"`
	Generation string `json:"generation"`
	YearBand   string `json:"yearBand"`
	Engine     string `json:"engine"`
	FuelType   string `json:"fuelType"`
}

type BenchmarkRepair struct {
	MileageBand string             `json:"mileageBand"`
	Zone        domain.ServiceZone `json:"zone"`
	Owners      int                `json:"owners"`
}

type BenchmarkReport struct {
	OptedIn                     bool              `json:"optedIn"`
	CohortKey                   string            `json:"cohortKey,omitempty"`
	From                        string            `json:"from,omitempty"`
	To                          string            `json:"to,omitempty"`
	Currency                    string            `json:"currency,omitempty"`
	InsufficientSample          bool              `json:"insufficientSample"`
	UniqueOwners                int               `json:"uniqueOwners"`
	MedianFuelConsumptionTenths *int64            `json:"medianFuelConsumptionTenths"`
	MedianCostPerKmMinor        *int64            `json:"medianCostPerKmMinor"`
	Repairs                     []BenchmarkRepair `json:"repairs,omitempty"`
}

func (s *ClubRepo) JoinBenchmarks(ctx context.Context, consent BenchmarkConsent) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	if !consent.Consent {
		return &domain.ValidationError{Field: "consent", Message: "Подтвердите участие в анонимных бенчмарках."}
	}
	cohort, err := domain.NormalizeBenchmarkCohort(consent.Make, consent.Model, consent.Generation, consent.YearBand, consent.Engine, consent.FuelType)
	if err != nil {
		return err
	}
	result, err := s.DB.ExecContext(ctx, `
		INSERT INTO benchmark_consents(car_id, make, model, generation, year_band, engine, fuel_type, cohort_key, consented_at)
		SELECT id, ?, ?, ?, ?, ?, ?, ?, ? FROM cars WHERE id = ? AND user_id = ? AND archived_at IS NULL
		ON CONFLICT(car_id) DO UPDATE SET make = excluded.make, model = excluded.model,
			generation = excluded.generation, year_band = excluded.year_band,
			engine = excluded.engine, fuel_type = excluded.fuel_type, cohort_key = excluded.cohort_key,
			consented_at = CASE WHEN benchmark_consents.cohort_key = excluded.cohort_key
				THEN benchmark_consents.consented_at ELSE excluded.consented_at END`,
		cohort.Make, cohort.Model, cohort.Generation, cohort.YearBand, cohort.Engine, cohort.FuelType,
		cohort.Key, domain.Timestamp(), s.scope.CarID, s.scope.UserID)
	return checkDeleted(result, err)
}

func (s *ClubRepo) LeaveBenchmarks(ctx context.Context) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	_, err := s.DB.ExecContext(ctx, `DELETE FROM benchmark_consents WHERE car_id = ? AND
		EXISTS(SELECT 1 FROM cars WHERE id = ? AND user_id = ?)`,
		s.scope.CarID, s.scope.CarID, s.scope.UserID)
	return err
}

// One owner contributes one active car (the oldest enrolled car ID) to a cohort.
const benchmarkCohort = `WITH cohort AS (
	SELECT min(c.id) AS car_id
	FROM benchmark_consents b JOIN cars c ON c.id = b.car_id
	WHERE b.cohort_key = ?1 AND c.archived_at IS NULL GROUP BY c.user_id
) `

func medianInt64(values []int64) int64 {
	sort.Slice(values, func(i, j int) bool { return values[i] < values[j] })
	n := len(values)
	if n%2 == 1 {
		return values[n/2]
	}
	return (values[n/2-1] + values[n/2] + 1) / 2
}

func benchmarkMileageBand(km int64) string {
	switch {
	case km < 30_000:
		return "0-30000"
	case km < 60_000:
		return "30000-60000"
	case km < 100_000:
		return "60000-100000"
	case km < 150_000:
		return "100000-150000"
	default:
		return "150000+"
	}
}

func (s *ClubRepo) Benchmarks(ctx context.Context, now time.Time) (BenchmarkReport, error) {
	if err := s.requireOwner(ctx); err != nil {
		return BenchmarkReport{}, err
	}
	type fuelAgg struct {
		interval fuelInterval
		count    int
		sum      int64
	}
	opts := &sql.TxOptions{ReadOnly: true}
	if s.isPG() {
		opts.Isolation = sql.LevelRepeatableRead
	}
	tx, err := s.summaryDB().BeginTx(ctx, opts)
	if err != nil {
		return BenchmarkReport{}, err
	}
	defer tx.Rollback()
	report := BenchmarkReport{InsufficientSample: true, UniqueOwners: 0}
	err = tx.QueryRowContext(ctx, `
		SELECT b.cohort_key FROM benchmark_consents b JOIN cars c ON c.id = b.car_id
		WHERE c.id = ? AND c.user_id = ? AND c.archived_at IS NULL`, s.scope.CarID, s.scope.UserID).Scan(&report.CohortKey)
	if errors.Is(err, sql.ErrNoRows) {
		return report, nil
	}
	if err != nil {
		return BenchmarkReport{}, err
	}
	report.OptedIn = true
	end := time.Date(now.Year(), now.Month(), 1, 0, 0, 0, 0, time.UTC)
	report.From = end.AddDate(-1, 0, 0).Format(time.DateOnly)
	report.To = end.AddDate(0, 0, -1).Format(time.DateOnly)
	var owners int
	if err = tx.QueryRowContext(ctx, benchmarkCohort+"SELECT count(*) FROM cohort", report.CohortKey).Scan(&owners); err != nil {
		return BenchmarkReport{}, err
	}
	if owners < clubMinOwners {
		return report, nil
	}
	report.InsufficientSample = false
	report.UniqueOwners = ownerBand(owners)
	report.Currency = "RUB"

	fuelRows, err := tx.QueryContext(ctx, benchmarkCohort+`
		SELECT e.car_id, e.entry_date, e.amount_kopecks, e.odometer_km, e.liters_ml,
			e.is_full_tank, e.missed_previous, `+ambiguousFuelFill+`, e.refund_of_expense_id IS NOT NULL
		FROM cohort c JOIN expenses e ON e.car_id = c.car_id
		WHERE e.category = 'fuel' AND e.entry_date BETWEEN ?2 AND ?3
		ORDER BY e.car_id, e.entry_date, e.id`, report.CohortKey, report.From, report.To)
	if err != nil {
		return BenchmarkReport{}, err
	}
	var fuelValues []int64
	var current int64
	var agg fuelAgg
	finishFuel := func() {
		if agg.count > 0 {
			fuelValues = append(fuelValues, (agg.sum+int64(agg.count/2))/int64(agg.count))
		}
	}
	for fuelRows.Next() {
		var id int64
		var fill fuelFill
		var refund bool
		if err = fuelRows.Scan(&id, &fill.date, &fill.amount, &fill.km, &fill.ml, &fill.full,
			&fill.missed, &fill.unknown, &refund); err != nil {
			fuelRows.Close()
			return BenchmarkReport{}, err
		}
		if current != id {
			finishFuel()
			current = id
			agg = fuelAgg{}
		}
		if refund {
			continue
		}
		if rate, _ := agg.interval.add(fill); rate != nil && *rate > 0 && *rate <= 100 {
			agg.sum += int64(math.Round(*rate * 10))
			agg.count++
		}
	}
	if err = fuelRows.Err(); err != nil {
		fuelRows.Close()
		return BenchmarkReport{}, err
	}
	fuelRows.Close()
	finishFuel()
	if len(fuelValues) >= clubMinOwners {
		v := medianInt64(fuelValues)
		report.MedianFuelConsumptionTenths = &v
	}

	type kmSpan struct {
		min int64
		max int64
	}
	spans := map[int64]kmSpan{}
	readingRows, err := tx.QueryContext(ctx, benchmarkCohort+`
		SELECT o.car_id, MIN(o.odometer_km), MAX(o.odometer_km)
		FROM cohort c JOIN odometer_readings o ON o.car_id = c.car_id
		WHERE o.recorded_date BETWEEN ?2 AND ?3 GROUP BY o.car_id`, report.CohortKey, report.From, report.To)
	if err != nil {
		return BenchmarkReport{}, err
	}
	for readingRows.Next() {
		var id, minKm, maxKm int64
		if err = readingRows.Scan(&id, &minKm, &maxKm); err != nil {
			readingRows.Close()
			return BenchmarkReport{}, err
		}
		spans[id] = kmSpan{min: minKm, max: maxKm}
	}
	if err = readingRows.Err(); err != nil {
		readingRows.Close()
		return BenchmarkReport{}, err
	}
	readingRows.Close()

	costRows, err := tx.QueryContext(ctx, benchmarkCohort+`
		SELECT e.car_id, e.amount_kopecks, e.odometer_km, e.refund_of_expense_id IS NOT NULL
		FROM cohort c JOIN expenses e ON e.car_id = c.car_id
		WHERE e.entry_date BETWEEN ?2 AND ?3 AND e.ledger_currency = 'RUB'
		ORDER BY e.car_id, e.entry_date, e.id`, report.CohortKey, report.From, report.To)
	if err != nil {
		return BenchmarkReport{}, err
	}
	type costAgg struct {
		total    int64
		span     kmSpan
		hasKm    bool
		hasOwner bool
	}
	var costValues []int64
	var cost costAgg
	var costCurrent int64
	const capMinor = 10_000_000_000_000
	finishCost := func(id int64) {
		if !cost.hasOwner {
			return
		}
		span, has := cost.span, cost.hasKm
		if reading, ok := spans[id]; ok {
			if !has {
				span = reading
				has = true
			} else {
				span.min = min(span.min, reading.min)
				span.max = max(span.max, reading.max)
			}
		}
		if has && span.max > span.min && cost.total >= 0 {
			distance := span.max - span.min
			costValues = append(costValues, (cost.total+distance/2)/distance)
		}
	}
	for costRows.Next() {
		var id, amount int64
		var km sql.NullInt64
		var refund bool
		if err = costRows.Scan(&id, &amount, &km, &refund); err != nil {
			costRows.Close()
			return BenchmarkReport{}, err
		}
		if !cost.hasOwner || costCurrent != id {
			if cost.hasOwner {
				finishCost(costCurrent)
			}
			costCurrent = id
			cost = costAgg{hasOwner: true}
		}
		if km.Valid && km.Int64 > 0 {
			if !cost.hasKm {
				cost.span = kmSpan{min: km.Int64, max: km.Int64}
				cost.hasKm = true
			} else {
				cost.span.min = min(cost.span.min, km.Int64)
				cost.span.max = max(cost.span.max, km.Int64)
			}
		}
		if refund {
			cost.total = max(-capMinor, cost.total-min(amount, capMinor))
		} else {
			cost.total = min(cost.total+min(amount, capMinor), capMinor)
		}
	}
	if err = costRows.Err(); err != nil {
		costRows.Close()
		return BenchmarkReport{}, err
	}
	costRows.Close()
	if cost.hasOwner {
		finishCost(costCurrent)
	}
	if len(costValues) >= clubMinOwners {
		v := medianInt64(costValues)
		report.MedianCostPerKmMinor = &v
	}

	repairRows, err := tx.QueryContext(ctx, benchmarkCohort+`
		SELECT l.car_id, l.odometer_km, l.service_zones
		FROM cohort c JOIN service_logs l ON l.car_id = c.car_id
		WHERE l.kind = 'repair' AND l.done_date BETWEEN ?2 AND ?3
		  AND l.odometer_km IS NOT NULL AND l.odometer_km > 0`, report.CohortKey, report.From, report.To)
	if err != nil {
		return BenchmarkReport{}, err
	}
	validZones := make(map[string]bool, len(domain.AllServiceZones))
	for _, zone := range domain.AllServiceZones {
		validZones[string(zone)] = true
	}
	ownersByRepair := map[string]map[int64]bool{}
	for repairRows.Next() {
		var id, km int64
		var raw string
		if err = repairRows.Scan(&id, &km, &raw); err != nil {
			repairRows.Close()
			return BenchmarkReport{}, err
		}
		var zones []string
		if json.Unmarshal([]byte(raw), &zones) != nil {
			continue
		}
		band := benchmarkMileageBand(km)
		for _, zone := range zones {
			if !validZones[zone] {
				continue
			}
			key := band + "|" + zone
			if ownersByRepair[key] == nil {
				ownersByRepair[key] = map[int64]bool{}
			}
			ownersByRepair[key][id] = true
		}
	}
	if err = repairRows.Err(); err != nil {
		repairRows.Close()
		return BenchmarkReport{}, err
	}
	repairRows.Close()
	type repairCount struct {
		band, zone string
		count      int
	}
	var counts []repairCount
	for key, set := range ownersByRepair {
		if len(set) < clubMinOwners {
			continue
		}
		var band, zone string
		for i := range key {
			if key[i] == '|' {
				band, zone = key[:i], key[i+1:]
				break
			}
		}
		counts = append(counts, repairCount{band: band, zone: zone, count: len(set)})
	}
	sort.Slice(counts, func(i, j int) bool {
		if counts[i].count != counts[j].count {
			return counts[i].count > counts[j].count
		}
		if counts[i].band != counts[j].band {
			return counts[i].band < counts[j].band
		}
		return counts[i].zone < counts[j].zone
	})
	if len(counts) > 10 {
		counts = counts[:10]
	}
	for _, item := range counts {
		report.Repairs = append(report.Repairs, BenchmarkRepair{
			MileageBand: item.band, Zone: domain.ServiceZone(item.zone), Owners: ownerBand(item.count),
		})
	}
	return report, nil
}
