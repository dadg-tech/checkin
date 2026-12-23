package store

import (
	"context"
	"database/sql"
	"math/big"
	"time"

	"checkin/server/internal/domain"
)

// Accrue only payments which can be attributed to a single job. Shared
// orders stay on the cash basis even if one of their jobs is later removed.
func paidWork(pg bool) string {
	return `WITH paid_work AS (
	SELECT p.expense_id, sl.kind, sl.maintenance_item_id, sl.odometer_km
	FROM (
		SELECT expense_id, MIN(log_id) AS log_id FROM (` + allServicePaymentsSQL(pg) + `) AS payments
		GROUP BY expense_id HAVING COUNT(*) = 1 AND MAX(CASE WHEN shared THEN 1 ELSE 0 END) = 0
	) p
	JOIN service_logs sl ON sl.car_id = ?1 AND sl.id = p.log_id
)`
}

type ownershipRefund struct {
	date   string
	amount int64
}

type ownershipOriginal struct {
	id       int64
	paid     string
	amount   int64
	category domain.Category
	kind     domain.ServiceLogKind
	months   int64
	km       int64
	paidKm   int64
}

func ownershipAccrues(category domain.Category, kind domain.ServiceLogKind) bool {
	return category == domain.Insurance || kind == domain.LogDocument || kind == domain.LogService
}

func ownershipLayer(cost *domain.OwnershipCost, category domain.Category, kind domain.ServiceLogKind) *big.Int {
	switch {
	case category == domain.Insurance || kind == domain.LogDocument:
		return cost.InsuranceKopecks
	case kind == domain.LogService:
		return cost.ServiceKopecks
	case category == domain.Fuel || category == domain.Wash:
		return cost.FuelWashKopecks
	case category == domain.Parking:
		return cost.ParkingKopecks
	case category == domain.TireExpense:
		return cost.TiresKopecks
	default:
		return cost.OtherKopecks
	}
}

// Accrue from the payment once, even when the service log and the expense
// both contain a price. Use the editable expense, never a deleted receipt.
func queryOwnershipCost(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, dates summaryDates, days int64, distance *int64) (*domain.OwnershipCost, error) {
	cost := &domain.OwnershipCost{
		From: dates.first, Through: dates.last, Days: days, DistanceKm: distance,
		FuelWashKopecks: new(big.Int), ParkingKopecks: new(big.Int), OtherKopecks: new(big.Int), ServiceKopecks: new(big.Int),
		InsuranceKopecks: new(big.Int), TiresKopecks: new(big.Int),
	}
	before := domain.AddCalendarDays(dates.first, -1)
	// A lower reading cannot undo wear already charged to an earlier period.
	var startKm, endKm int64
	err := tx.QueryRowContext(ctx, `
		SELECT COALESCE(MAX(odometer_km) FILTER (WHERE recorded_date < ?), 0), COALESCE(MAX(odometer_km), 0)
		FROM odometer_readings WHERE car_id = ? AND recorded_date <= ?`, dates.first, carID, dates.last).
		Scan(&startKm, &endKm)
	if err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, paidWork(pg)+`
		-- Seek to this period and include earlier accruals without scanning all
		-- historical cash expenses. UNION counts a linked insurance bill once.
		, candidates(id) AS (
			SELECT id FROM expenses WHERE car_id = ?1 AND entry_date BETWEEN ?3 AND ?2
			UNION
			SELECT id FROM expenses WHERE car_id = ?1 AND category = 'insurance' AND entry_date < ?3
			UNION
			SELECT expense_id FROM paid_work WHERE kind IN ('service', 'document')
		)
		SELECT e.id, e.entry_date, e.amount_kopecks, e.category, COALESCE(sl.kind, ''),
			COALESCE(m.interval_months, 0), COALESCE(m.interval_km, 0), COALESCE(sl.odometer_km, e.odometer_km, 0)
		FROM candidates c JOIN expenses e ON e.id = c.id
		LEFT JOIN paid_work sl ON sl.expense_id = e.id
		LEFT JOIN maintenance_items m ON m.car_id = e.car_id AND m.id = sl.maintenance_item_id
		LEFT JOIN tire_sets t ON t.car_id = e.car_id AND t.purchase_expense_id = e.id
		WHERE e.car_id = ?1 AND e.entry_date <= ?2 AND t.purchase_expense_id IS NULL
			AND e.refund_of_expense_id IS NULL
		ORDER BY e.entry_date, e.id`,
		carID, dates.last, dates.first)
	if err != nil {
		return nil, err
	}
	var originals []ownershipOriginal
	for rows.Next() {
		var item ownershipOriginal
		if err := rows.Scan(&item.id, &item.paid, &item.amount, &item.category, &item.kind,
			&item.months, &item.km, &item.paidKm); err != nil {
			rows.Close()
			return nil, err
		}
		originals = append(originals, item)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	// A refund belongs to the original expense's layer and accrual basis.
	// Accruing originals collect refunds by boundary date; cash originals
	// book the refund in its own period.
	refunds := make(map[int64][]ownershipRefund)
	refundRows, err := tx.QueryContext(ctx, paidWork(pg)+`
		SELECT r.refund_of_expense_id, r.entry_date, r.amount_kopecks,
			o.category, COALESCE(sl.kind, ''),
			EXISTS (SELECT 1 FROM tire_sets t WHERE t.car_id = o.car_id AND t.purchase_expense_id = o.id)
		FROM expenses r
		JOIN expenses o ON o.car_id = r.car_id AND o.id = r.refund_of_expense_id
		LEFT JOIN paid_work sl ON sl.expense_id = o.id
		WHERE r.car_id = ?1 AND r.refund_of_expense_id IS NOT NULL AND r.entry_date <= ?2
		ORDER BY r.entry_date, r.id`, carID, dates.last)
	if err != nil {
		return nil, err
	}
	for refundRows.Next() {
		var originalID, amount int64
		var date string
		var category domain.Category
		var kind domain.ServiceLogKind
		var linkedTire bool
		if err := refundRows.Scan(&originalID, &date, &amount, &category, &kind, &linkedTire); err != nil {
			refundRows.Close()
			return nil, err
		}
		if linkedTire {
			continue
		}
		if ownershipAccrues(category, kind) {
			refunds[originalID] = append(refunds[originalID], ownershipRefund{date: date, amount: amount})
		} else if date >= dates.first {
			layer := ownershipLayer(cost, category, kind)
			layer.Sub(layer, big.NewInt(amount))
		}
	}
	if err := refundRows.Err(); err != nil {
		refundRows.Close()
		return nil, err
	}
	refundRows.Close()

	for _, item := range originals {
		if !ownershipAccrues(item.category, item.kind) {
			layer := ownershipLayer(cost, item.category, item.kind)
			layer.Add(layer, big.NewInt(item.amount))
			continue
		}
		layer, km := ownershipLayer(cost, item.category, item.kind), item.km
		if item.category == domain.Insurance || item.kind == domain.LogDocument {
			km = 0
		}
		months := item.months
		if months == 0 && (km == 0 || item.paidKm == 0) {
			months = 12
		}
		itemRefunds := refunds[item.id]
		amountAt := func(day string) int64 {
			value := item.amount
			for _, refund := range itemRefunds {
				if refund.date <= day {
					value -= refund.amount
				}
			}
			return value
		}
		// A job due by either date or mileage consumes its price at
		// whichever rate is faster. Never accrue more than the receipt.
		accrued := func(day string, reading, amount int64) *big.Int {
			if day < item.paid {
				return new(big.Int)
			}
			value := new(big.Int)
			if months > 0 {
				end := domain.AddCalendarMonths(item.paid, months)
				value = accruedShare(amount, dateDelta(item.paid, day)+1, dateDelta(item.paid, end))
			}
			if km > 0 && item.paidKm > 0 {
				if wear := accruedShare(amount, reading-item.paidKm, km); wear.Cmp(value) > 0 {
					value = wear
				}
			}
			return value
		}
		through := accrued(dates.last, endKm, amountAt(dates.last))
		layer.Add(layer, through.Sub(through, accrued(before, startKm, amountAt(before))))
	}
	return cost, addTireWear(ctx, tx, pg, carID, cost)
}

func dateDelta(from, to string) int64 {
	first, _ := time.Parse(time.DateOnly, from)
	last, _ := time.Parse(time.DateOnly, to)
	return (last.Unix() - first.Unix()) / 86400
}

// Subtract rounded cumulative shares at the two boundaries. Adjacent periods
// then add up to the full purchase price, including the last kopeck.
func accruedShare(amount, used, lifespan int64) *big.Int {
	used = min(max(used, 0), lifespan)
	return domain.CostPerUnit(new(big.Int).Mul(big.NewInt(amount), big.NewInt(used)), lifespan)
}

func addTireWear(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, cost *domain.OwnershipCost) error {
	before := domain.AddCalendarDays(cost.From, -1)
	// Each installation lasts until the next changeover (either season), or
	// the last known reading. Clip each stretch at both reporting boundaries.
	rows, err := tx.QueryContext(ctx, `
		WITH stretches AS (
			SELECT season, date, odometer_km AS km,
				LEAD(date) OVER w AS next_date, LEAD(odometer_km) OVER w AS next_km
			FROM tire_changeovers WHERE car_id = ?1
			WINDOW w AS (ORDER BY date, odometer_km)
		), usage AS (
			SELECT season, date, km,
				CASE WHEN next_date < ?2 THEN next_km ELSE (
					SELECT MAX(odometer_km) FROM odometer_readings
					WHERE car_id = ?1 AND recorded_date >= stretches.date AND recorded_date < ?2
				) END AS before_km,
				CASE WHEN next_date <= ?3 THEN next_km ELSE (
					SELECT MAX(odometer_km) FROM odometer_readings
					WHERE car_id = ?1 AND recorded_date BETWEEN stretches.date AND ?3
				) END AS end_km, next_km
			FROM stretches WHERE date <= ?3
		)
		SELECT e.amount_kopecks, t.lifespan_km,
			COALESCE(SUM(`+sqlWearDistance(pg, "s.before_km")+`), 0),
			COALESCE(SUM(`+sqlWearDistance(pg, "s.end_km")+`), 0),
			COALESCE((SELECT SUM(r.amount_kopecks) FROM expenses r
				WHERE r.car_id = t.car_id AND r.refund_of_expense_id = e.id AND r.entry_date <= ?3), 0),
			COALESCE((SELECT SUM(r.amount_kopecks) FROM expenses r
				WHERE r.car_id = t.car_id AND r.refund_of_expense_id = e.id AND r.entry_date <= ?4), 0)
		FROM tire_sets t
		JOIN expenses e ON e.car_id = t.car_id AND e.id = t.purchase_expense_id
		LEFT JOIN usage s ON s.season = t.season AND s.date >= t.purchase_date
		WHERE t.car_id = ?1 AND t.purchase_date <= ?3 GROUP BY t.car_id, t.season, t.lifespan_km, e.id, e.amount_kopecks`,
		carID, cost.From, cost.Through, before)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var amount, lifespan, beforeKm, throughKm, refundThrough, refundBefore int64
		if err := rows.Scan(&amount, &lifespan, &beforeKm, &throughKm, &refundThrough, &refundBefore); err != nil {
			return err
		}
		cost.TireSets++
		if throughKm == 0 {
			cost.TireMileageMissing = true
		}
		total := accruedShare(amount-refundThrough, throughKm, lifespan)
		cost.TiresKopecks.Add(cost.TiresKopecks, total.Sub(total, accruedShare(amount-refundBefore, beforeKm, lifespan)))
	}
	return rows.Err()
}
