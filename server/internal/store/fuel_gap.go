package store

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

// Use the higher middle observation for short or even samples. One unusually
// short interval (e.g. a partial fill on a trip) shouldn't trigger an alert.
func typicalFuelValue[T ~int64](samples []T) T {
	if len(samples) == 0 {
		return 0
	}
	slices.Sort(samples)
	return samples[len(samples)/2]
}

func fuelDays(from, to string) int64 {
	first, _ := time.Parse(time.DateOnly, from)
	last, _ := time.Parse(time.DateOnly, to)
	return (last.Unix() - first.Unix()) / 86400
}

// Inspect up to six recent intervals. A same-day manual or photo reading
// can also anchor a quick fill for which mileage wasn't entered.
func fuelGap(ctx context.Context, tx *sql.Tx, carID domain.CarID, r *MissedFuelReminder) (bool, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT id, entry_date, amount_kopecks, liters_ml, is_full_tank, tank_status = 'unknown', missed_previous, updated_at,
		       COALESCE(odometer_km, (SELECT MAX(odometer_km) FROM odometer_readings
		         WHERE car_id = e.car_id AND recorded_date = e.entry_date))
		FROM expenses e WHERE car_id = ? AND category = 'fuel' AND refund_of_expense_id IS NULL
		ORDER BY entry_date DESC, id DESC LIMIT 7`, carID)
	if err != nil {
		return false, err
	}
	defer rows.Close()
	var last, newer fuelFill
	var distances, days, volumes, fullVolumes []int64
	var amounts []domain.Kopecks
	for rows.Next() {
		var fill fuelFill
		var updated string
		if err := rows.Scan(&fill.id, &fill.date, &fill.amount, &fill.ml, &fill.full, &fill.unknown, &fill.missed, &updated, &fill.km); err != nil {
			return false, err
		}
		if last.id == 0 {
			last = fill
			r.lastFuelID, r.lastUpdated, r.LastDate = last.id, updated, last.date
		} else if !newer.missed {
			if fill.date < newer.date {
				days = append(days, fuelDays(fill.date, newer.date))
			}
			if newer.km.Valid && fill.km.Valid && newer.km.Int64 > fill.km.Int64 {
				distances = append(distances, newer.km.Int64-fill.km.Int64)
			}
		}
		if fill.ml.Valid {
			volumes = append(volumes, fill.ml.Int64)
			if fill.full {
				fullVolumes = append(fullVolumes, fill.ml.Int64)
			}
		}
		amounts = append(amounts, fill.amount)
		newer = fill
	}
	if err := rows.Err(); err != nil || len(amounts) < 2 || last.date > r.Date {
		return false, err
	}
	car, err := queryCar(ctx, tx, carID)
	if err != nil {
		return false, err
	}

	// With no tank capacity in the profile, estimate range from the typical
	// full fill and measured consumption, or use repeated mileage intervals.
	if last.km.Valid && car.OdometerUpdatedAt != nil && *car.OdometerUpdatedAt <= r.Date && *car.OdometerUpdatedAt >= last.date {
		delta := car.OdometerKm - last.km.Int64
		rangeKm := 0.0
		if rate := car.FuelStats.AvgLitersPer100Km; rate != nil && *rate > 0 && len(fullVolumes) > 0 {
			rangeKm = float64(typicalFuelValue(fullVolumes)) / (10 * *rate)
		} else if len(distances) >= 2 {
			rangeKm = float64(typicalFuelValue(distances))
		}
		if rangeKm > 0 && float64(delta) > 1.2*rangeKm {
			r.DistanceKm = delta
		}
	}
	if r.DistanceKm == 0 && (len(days) < 2 || 5*fuelDays(last.date, r.Date) <= 6*typicalFuelValue(days)) {
		return false, nil
	}

	r.Amount = typicalFuelValue(amounts)
	if price := car.FuelStats.LastPricePerLiterKopecks; price != nil && len(volumes) > 0 {
		total := new(big.Int).Mul(price, big.NewInt(typicalFuelValue(volumes)))
		if cost := domain.CostPerUnit(total, 1000); cost.IsInt64() && cost.Sign() > 0 {
			r.Amount = domain.Kopecks(cost.Int64())
		}
	} else {
		var amount domain.Kopecks
		err := tx.QueryRowContext(ctx, `
			SELECT amount_kopecks FROM expense_templates
			WHERE car_id = ? AND category = 'fuel' AND amount_kopecks IS NOT NULL
			ORDER BY use_count DESC, COALESCE(last_used_at, created_at) DESC, id LIMIT 1`, carID).Scan(&amount)
		if err == nil {
			r.Amount = amount
		} else if !errors.Is(err, sql.ErrNoRows) {
			return false, err
		}
	}
	return true, nil
}
