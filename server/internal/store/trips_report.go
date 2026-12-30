package store

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"time"

	"github.com/georgysavva/scany/v2/sqlscan"

	"checkin/server/internal/domain"
)

type TripReport struct {
	Purpose           domain.TripPurpose `json:"purpose,omitempty"`
	From              string             `json:"from,omitempty"`
	To                string             `json:"to,omitempty"`
	TripCount         int                `json:"tripCount"`
	TotalKm           int64              `json:"totalKm"`
	EnergyKwh         float64            `json:"energyKwh"`
	FuelCostKopecks   *big.Int           `json:"fuelCostKopecks"`
	EnergyCostKopecks *big.Int           `json:"energyCostKopecks"`
	TotalCostKopecks  *big.Int           `json:"totalCostKopecks"`
}

type tripReportExpenseRow struct {
	Category             string         `db:"category"`
	Amount               int64          `db:"amount_kopecks"`
	EnergyWh             sql.NullInt64  `db:"energy_wh"`
	ChargingType         sql.NullString `db:"charging_type"`
	Refund               bool           `db:"refund"`
	OriginalEnergyWh     sql.NullInt64  `db:"original_energy_wh"`
	OriginalChargingType sql.NullString `db:"original_charging_type"`
}

// TripReport totals distance and reimbursement costs for trips matching the
// purpose and started-date window. Refunds net against their category.
func (s *CarRepo) TripReport(ctx context.Context, purpose domain.TripPurpose, from, to string) (TripReport, error) {
	if purpose != "" && !purpose.Valid() {
		return TripReport{}, &domain.ValidationError{Field: "purpose", Message: "Укажите назначение поездки: personal или business."}
	}
	if from != "" {
		if err := domain.ValidateDate("from", from); err != nil {
			return TripReport{}, err
		}
	}
	if to != "" {
		if err := domain.ValidateDate("to", to); err != nil {
			return TripReport{}, err
		}
	}
	if from != "" && to != "" && from > to {
		return TripReport{}, &domain.ValidationError{Field: "from", Message: "Дата начала диапазона не может быть позже даты окончания."}
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return TripReport{}, err
	}
	defer tx.Rollback()
	query := tripSelect(s.isPG())
	args := []any{s.scope.CarID}
	if purpose != "" {
		query += " AND t.purpose = ?"
		args = append(args, string(purpose))
	}
	if from != "" {
		query += " AND substr(t.started_at, 1, 10) >= ?"
		args = append(args, from)
	}
	if to != "" {
		query += " AND substr(t.started_at, 1, 10) <= ?"
		args = append(args, to)
	}
	rows, err := scanTrips(ctx, tx, query+" ORDER BY t.id", args...)
	if err != nil {
		return TripReport{}, err
	}
	report := TripReport{
		Purpose: purpose, From: from, To: to,
		FuelCostKopecks: new(big.Int), EnergyCostKopecks: new(big.Int), TotalCostKopecks: new(big.Int),
	}
	now := time.Now()
	var energyWh int64
	for _, row := range rows {
		trip, err := s.readTrip(ctx, tx, row, now)
		if err != nil {
			return TripReport{}, err
		}
		report.TripCount++
		report.TotalKm += trip.DistanceKm

		_, expRows, err := s.tripExpenseRows(ctx, tx, row, now,
			`CASE WHEN e.refund_of_expense_id IS NULL THEN e.category
				ELSE COALESCE((SELECT o.category FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id), e.category) END AS category,
			e.amount_kopecks AS amount_kopecks, e.energy_wh AS energy_wh, e.charging_type AS charging_type,
			e.refund_of_expense_id IS NOT NULL AS refund,
			(SELECT o.energy_wh FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id) AS original_energy_wh,
			(SELECT o.charging_type FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id) AS original_charging_type`, "e.id")
		if err != nil {
			return TripReport{}, err
		}
		expScanner := sqlscan.NewRowScanner(expRows)
		for expRows.Next() {
			var item tripReportExpenseRow
			if err = expScanner.Scan(&item); err != nil {
				expRows.Close()
				return TripReport{}, err
			}
			signed := item.Amount
			if item.Refund {
				signed = -signed
			}
			electric := item.EnergyWh.Valid || item.ChargingType.Valid
			if item.Refund {
				// Monetary refunds follow the linked original expense's
				// category and EV classification.
				electric = item.OriginalEnergyWh.Valid || item.OriginalChargingType.Valid
			}
			if electric {
				report.EnergyCostKopecks.Add(report.EnergyCostKopecks, big.NewInt(signed))
				if item.EnergyWh.Valid {
					if item.Refund {
						energyWh -= item.EnergyWh.Int64
					} else {
						energyWh += item.EnergyWh.Int64
					}
				}
			} else if domain.Category(item.Category) == domain.Fuel {
				report.FuelCostKopecks.Add(report.FuelCostKopecks, big.NewInt(signed))
			}
		}
		if err = expRows.Err(); err != nil {
			expRows.Close()
			return TripReport{}, err
		}
		expRows.Close()
	}
	report.EnergyKwh = float64(energyWh) / 1000
	report.TotalCostKopecks.Add(report.FuelCostKopecks, report.EnergyCostKopecks)
	return report, nil
}

type EVSummary struct {
	Powertrain         domain.Powertrain `json:"powertrain"`
	BatteryCapacityKwh *float64          `json:"batteryCapacityKwh"`
	domain.EVStats
}

// EVSummary aggregates charging energy, consumption, tariff costs and battery
// health from the journal, bounded optionally by expense entry date.
func (s *CarRepo) EVSummary(ctx context.Context, from, to string) (EVSummary, error) {
	if from != "" {
		if err := domain.ValidateDate("from", from); err != nil {
			return EVSummary{}, err
		}
	}
	if to != "" {
		if err := domain.ValidateDate("to", to); err != nil {
			return EVSummary{}, err
		}
	}
	if from != "" && to != "" && from > to {
		return EVSummary{}, &domain.ValidationError{Field: "from", Message: "Дата начала диапазона не может быть позже даты окончания."}
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return EVSummary{}, err
	}
	defer tx.Rollback()
	summary := EVSummary{}
	err = tx.QueryRowContext(ctx, `SELECT powertrain, battery_capacity_kwh FROM cars WHERE id = ?`, s.scope.CarID).
		Scan(&summary.Powertrain, &summary.BatteryCapacityKwh)
	if errors.Is(err, sql.ErrNoRows) {
		return EVSummary{}, ErrNotFound
	}
	if err != nil {
		return EVSummary{}, err
	}
	query := `SELECT e.entry_date AS entry_date, e.category AS category, e.amount_kopecks AS amount_kopecks,
		e.energy_wh AS energy_wh, e.charging_type AS charging_type, e.battery_soh_pct AS battery_soh_pct,
		e.odometer_km AS odometer_km,
		e.refund_of_expense_id IS NOT NULL AS refund,
		o.entry_date AS original_entry_date, o.category AS original_category,
		o.energy_wh AS original_energy_wh, o.charging_type AS original_charging_type
		FROM expenses e LEFT JOIN expenses o ON o.car_id = e.car_id AND o.id = e.refund_of_expense_id
		WHERE e.car_id = ?`
	args := []any{s.scope.CarID}
	if from != "" {
		query += " AND e.entry_date >= ?"
		args = append(args, from)
	}
	if to != "" {
		query += " AND e.entry_date <= ?"
		args = append(args, to)
	}
	query += " ORDER BY e.entry_date, e.id"
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return EVSummary{}, err
	}
	defer rows.Close()
	entries := make([]domain.EVStatsEntry, 0)
	entryScanner := sqlscan.NewRowScanner(rows)
	for rows.Next() {
		var row evStatsEntryRow
		if err = entryScanner.Scan(&row); err != nil {
			return EVSummary{}, err
		}
		entries = append(entries, row.toDomain())
	}
	if err = rows.Err(); err != nil {
		return EVSummary{}, err
	}
	summary.EVStats = domain.CalculateEVStats(entries)
	return summary, nil
}

type evStatsEntryRow struct {
	Date                 string          `db:"entry_date"`
	Category             string          `db:"category"`
	AmountKopecks        int64           `db:"amount_kopecks"`
	EnergyWh             sql.NullInt64   `db:"energy_wh"`
	ChargingType         sql.NullString  `db:"charging_type"`
	BatterySoHPct        sql.NullFloat64 `db:"battery_soh_pct"`
	OdometerKm           sql.NullInt64   `db:"odometer_km"`
	Refund               bool            `db:"refund"`
	OriginalDate         sql.NullString  `db:"original_entry_date"`
	OriginalCategory     sql.NullString  `db:"original_category"`
	OriginalEnergyWh     sql.NullInt64   `db:"original_energy_wh"`
	OriginalChargingType sql.NullString  `db:"original_charging_type"`
}

func (r evStatsEntryRow) toDomain() domain.EVStatsEntry {
	entry := domain.EVStatsEntry{
		Date:          r.Date,
		Category:      domain.Category(r.Category),
		AmountKopecks: domain.Kopecks(r.AmountKopecks),
		Refund:        r.Refund,
	}
	if r.EnergyWh.Valid {
		value := r.EnergyWh.Int64
		entry.EnergyWh = &value
	}
	if r.ChargingType.Valid && r.ChargingType.String != "" {
		value := domain.ChargingType(r.ChargingType.String)
		entry.ChargingType = &value
	}
	if r.BatterySoHPct.Valid {
		value := r.BatterySoHPct.Float64
		entry.BatterySoHPct = &value
	}
	if r.OdometerKm.Valid {
		value := r.OdometerKm.Int64
		entry.OdometerKm = &value
	}
	if r.Refund {
		if r.OriginalDate.Valid {
			entry.OriginalDate = r.OriginalDate.String
		}
		if r.OriginalCategory.Valid {
			value := domain.Category(r.OriginalCategory.String)
			entry.OriginalCategory = &value
		}
		if r.OriginalEnergyWh.Valid {
			value := r.OriginalEnergyWh.Int64
			entry.OriginalEnergyWh = &value
		}
		if r.OriginalChargingType.Valid && r.OriginalChargingType.String != "" {
			value := domain.ChargingType(r.OriginalChargingType.String)
			entry.OriginalChargingType = &value
		}
	}
	return entry
}
