package store

import (
	"context"
	"database/sql"
	"slices"

	"checkin/server/internal/domain"
)

type ClubPrice struct {
	Operation     string    `json:"operation"`
	City          string    `json:"city"`
	WithMaterials bool      `json:"withMaterials"`
	Owners        int       `json:"owners"`
	Labor         ClubRange `json:"labor"`
	Materials     ClubRange `json:"materials"`
	Total         ClubRange `json:"total"`
}

type ClubRange struct {
	LowKopecks    int64 `json:"lowKopecks"`
	MedianKopecks int64 `json:"medianKopecks"`
	HighKopecks   int64 `json:"highKopecks"`
}

type priceObservation struct {
	city             string
	labor, materials int64
}

// Interpolate at 25%, 50%, 75% of the sorted sample. Only the rounded
// distribution leaves the server, never a quote, a job title or a source ID.
func clubPriceRange(values []int64) ClubRange {
	slices.Sort(values)
	quartile := func(k int) int64 {
		pos := (len(values) - 1) * k
		low, remainder := pos/4, int64(pos%4)
		weighted := values[low]*(4-remainder) + values[low+1]*remainder
		const step = 10_000 // 100 roubles
		return (weighted + step*2) / (step * 4) * step
	}
	return ClubRange{quartile(1), quartile(2), quartile(3)}
}

func (r *BMWClubReport) addPrices(operation string, withMaterials bool, sample []priceObservation) {
	if len(sample) < clubMinOwners {
		return
	}
	add := func(city string, values []priceObservation) {
		labor, materials, total := make([]int64, len(values)), make([]int64, len(values)), make([]int64, len(values))
		for i, v := range values {
			labor[i], materials[i], total[i] = v.labor, v.materials, v.labor+v.materials
		}
		r.Prices = append(r.Prices, ClubPrice{
			Operation: operation, City: city, WithMaterials: withMaterials, Owners: ownerBand(len(values)),
			Labor: clubPriceRange(labor), Materials: clubPriceRange(materials), Total: clubPriceRange(total),
		})
	}
	add("", sample)
	if r.City == "" {
		return
	}
	counts := make(map[string]int)
	var local []priceObservation
	for _, v := range sample {
		counts[v.city]++
		if v.city == r.City {
			local = append(local, v)
		}
	}
	// A viewer must not be able to isolate a group below the privacy threshold by
	// subtracting every publishable city from the variant-wide sample.
	hidden := 0
	for city, count := range counts {
		if city == "" || count < clubMinOwners {
			hidden += count
		}
	}
	if len(local) >= clubMinOwners && (hidden == 0 || hidden >= clubMinOwners) {
		add(r.City, local)
	}
}

func (r *BMWClubReport) prices(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, clubCohort+`
		SELECT p.operation, c.car_id, b.city, p.labor_kopecks, p.materials_kopecks
		FROM cohort c JOIN bmw_club_consent b ON b.car_id = c.car_id
		JOIN work_order_prices p ON p.shared_car_id = c.car_id
		JOIN service_log_payments link ON link.car_id = p.car_id AND link.service_log_id = p.service_log_id
		JOIN work_orders o ON o.car_id = link.car_id AND o.expense_id = link.expense_id
		JOIN expenses e ON e.car_id = o.car_id AND e.id = o.expense_id
		JOIN service_logs sl ON sl.car_id = link.car_id AND sl.id = link.service_log_id
		WHERE e.category = 'service' AND e.entry_date BETWEEN ?2 AND ?3
			AND sl.done_date = e.entry_date AND sl.amount_kopecks = p.labor_kopecks + p.materials_kopecks
			AND sl.amount_kopecks <= e.amount_kopecks AND e.amount_kopecks <= ?4
		ORDER BY p.operation, c.car_id, sl.done_date DESC, sl.id DESC`,
		clubCohortPattern(r.Variant), r.From, r.To, domain.MaxExpectedAmountKopecks)
	if err != nil {
		return err
	}
	defer rows.Close()

	// The cohort already chooses one car per owner. Use only its latest
	// confirmed price for each operation, then separate labor-only visits.
	var lastOperation string
	var lastCar domain.CarID
	var laborOnly, withMaterials []priceObservation
	flush := func() {
		r.addPrices(lastOperation, false, laborOnly)
		r.addPrices(lastOperation, true, withMaterials)
		laborOnly, withMaterials = nil, nil
	}
	for rows.Next() {
		var operation string
		var car domain.CarID
		var v priceObservation
		if err := rows.Scan(&operation, &car, &v.city, &v.labor, &v.materials); err != nil {
			return err
		}
		if domain.OperationTitle(operation) == "" || (operation == lastOperation && car == lastCar) {
			continue
		}
		if operation != lastOperation {
			flush()
		}
		lastOperation, lastCar = operation, car
		if v.materials > 0 {
			withMaterials = append(withMaterials, v)
		} else {
			laborOnly = append(laborOnly, v)
		}
	}
	if err = rows.Err(); err != nil {
		return err
	}
	flush()
	return nil
}
