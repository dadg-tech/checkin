package store

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"time"

	"checkin/server/internal/domain"
)

type fuelFill struct {
	id                    int64
	date                  string
	amount                domain.Kopecks
	km, ml                sql.NullInt64
	full, missed, unknown bool
}

type fuelInterval struct {
	startKm sql.NullInt64
	ml      float64
}

func (i *fuelInterval) add(fill fuelFill) (value *float64, point bool) {
	if fill.unknown {
		*i = fuelInterval{}
		return nil, false
	}
	broken := fill.missed || !fill.ml.Valid
	if broken {
		*i = fuelInterval{}
	}
	if !fill.full {
		if i.startKm.Valid {
			i.ml += float64(fill.ml.Int64)
		}
		return nil, broken
	}
	if i.startKm.Valid && fill.km.Valid && fill.km.Int64 > i.startKm.Int64 {
		rate := math.Round((i.ml+float64(fill.ml.Int64))/float64(fill.km.Int64-i.startKm.Int64)) / 10
		value = &rate
	}
	*i = fuelInterval{startKm: fill.km}
	return value, true
}

const ambiguousFuelFill = `e.tank_status = 'unknown' OR e.date_precision = 'month' OR EXISTS (
	SELECT 1 FROM expenses m
	WHERE m.car_id = e.car_id AND m.category = 'fuel' AND m.refund_of_expense_id IS NULL
	  AND NOT (m.energy_wh IS NOT NULL AND m.liters_ml IS NULL)
	  AND m.entry_date = substr(e.entry_date, 1, 7) || '-01' AND m.date_precision = 'month'
	  AND (m.odometer_km IS NULL OR e.odometer_km IS NULL OR m.odometer_km >= e.odometer_km)
)`

const fuelFills = `SELECT id, entry_date, amount_kopecks, odometer_km, liters_ml, is_full_tank,
	` + ambiguousFuelFill + `, missed_previous
	FROM expenses e WHERE car_id = ? AND category = 'fuel' AND refund_of_expense_id IS NULL
	AND NOT (e.energy_wh IS NOT NULL AND e.liters_ml IS NULL)`

func scanFuelFills(rows *sql.Rows, visit func(fuelFill, *float64, bool)) error {
	defer rows.Close()
	var interval fuelInterval
	for rows.Next() {
		var fill fuelFill
		if err := rows.Scan(&fill.id, &fill.date, &fill.amount, &fill.km, &fill.ml, &fill.full, &fill.unknown, &fill.missed); err != nil {
			return err
		}
		rate, point := interval.add(fill)
		visit(fill, rate, point)
	}
	return rows.Err()
}

func latestFuelConsumption(ctx context.Context, db rowsQuerier, carID domain.CarID) (*float64, error) {
	rows, err := db.QueryContext(ctx, `WITH anchors AS (
		SELECT entry_date, id FROM expenses WHERE car_id = ? AND category = 'fuel' AND is_full_tank = 1 AND tank_status = 'full' AND refund_of_expense_id IS NULL
		AND NOT (energy_wh IS NOT NULL AND liters_ml IS NULL)
		ORDER BY entry_date DESC, id DESC LIMIT 2
	) `+fuelFills+`
		AND (entry_date, id) >= (SELECT entry_date, id FROM anchors ORDER BY entry_date, id LIMIT 1)
		ORDER BY entry_date, id`, carID, carID)
	if err != nil {
		return nil, err
	}
	var latest *float64
	err = scanFuelFills(rows, func(_ fuelFill, rate *float64, point bool) {
		if point {
			latest = rate
		}
	})
	return latest, err
}

func baseline90dFuelConsumption(ctx context.Context, db carQuerier, carID domain.CarID, latest *float64) (*float64, error) {
	var latestDate sql.NullString
	err := db.QueryRowContext(ctx, `SELECT MAX(entry_date)
        FROM expenses WHERE car_id = ? AND category = 'fuel' AND refund_of_expense_id IS NULL
        AND NOT (energy_wh IS NOT NULL AND liters_ml IS NULL)`, carID).Scan(&latestDate)
	if err != nil || !latestDate.Valid || len(latestDate.String) < 10 {
		return nil, err
	}
	cutoff := domain.AddCalendarDays(latestDate.String[:10], -90)
	rows, err := db.QueryContext(ctx, fuelFills+`
        AND entry_date >= COALESCE((
            SELECT entry_date FROM expenses WHERE car_id = ? AND category = 'fuel'
                AND is_full_tank = 1 AND tank_status = 'full' AND refund_of_expense_id IS NULL AND entry_date < ?
                AND NOT (energy_wh IS NOT NULL AND liters_ml IS NULL)
            ORDER BY entry_date DESC, id DESC LIMIT 1
        ), ?)
        ORDER BY entry_date, id`, carID, carID, cutoff, cutoff)
	if err != nil {
		return nil, err
	}
	var rates []float64
	err = scanFuelFills(rows, func(fill fuelFill, rate *float64, _ bool) {
		if fill.date >= cutoff && rate != nil && *rate > 0 {
			rates = append(rates, *rate)
		}
	})
	if err != nil || len(rates) == 0 {
		return nil, err
	}
	if latest != nil && *latest > 0 && len(rates) > 1 {
		rates = rates[:len(rates)-1]
	}
	var totalTenths float64
	for _, rate := range rates {
		totalTenths += math.Round(rate * 10)
	}
	return new(math.Round(totalTenths/float64(len(rates))) / 10), nil
}

func (s *ExpenseRepo) FuelHistory(ctx context.Context, from, to string) (domain.FuelHistory, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.FuelHistory{}, err
	}
	defer tx.Rollback()
	return s.fuelHistory(ctx, tx, from, to)
}

func FuelHistoryRange(month time.Time) (string, string) {
	from := month.AddDate(0, 1-domain.MonthlyExpenseMonths, 0).Format("2006-01-02")
	return max(from, "0001-01-01"), month.Format("2006-01") + "-31"
}

func (s *ExpenseRepo) fuelHistory(ctx context.Context, tx *sql.Tx, from, to string) (domain.FuelHistory, error) {
	history := domain.FuelHistory{Prices: []domain.FuelPricePoint{}, Consumption: []domain.FuelConsumptionPoint{}}
	rows, err := tx.QueryContext(ctx, fuelFills+`
		AND entry_date <= ? AND entry_date >= COALESCE((
			SELECT entry_date FROM expenses WHERE car_id = ? AND category = 'fuel' AND is_full_tank = 1 AND tank_status = 'full' AND refund_of_expense_id IS NULL AND entry_date < ?
			AND NOT (energy_wh IS NOT NULL AND liters_ml IS NULL)
			ORDER BY entry_date DESC, id DESC LIMIT 1
		), ?)
		ORDER BY entry_date, id`, s.scope.CarID, to, s.scope.CarID, from, from)
	if err != nil {
		return history, err
	}
	var progress fuelProgress
	err = scanFuelFills(rows, func(fill fuelFill, rate *float64, point bool) {
		var startDate string
		if rate != nil {
			startDate = progress.full.date
		}
		progress.add(fill, rate)
		if fill.date < from {
			return
		}
		if fill.ml.Valid {
			history.Prices = append(history.Prices, domain.FuelPricePoint{
				ExpenseID: fill.id, Date: fill.date, PricePerLiterKopecks: domain.PricePerLiter(&fill.amount, &fill.ml.Int64),
			})
		}
		if point {
			history.Consumption = append(history.Consumption, domain.FuelConsumptionPoint{
				ExpenseID: fill.id, Date: fill.date, StartDate: startDate, LitersPer100Km: rate,
			})
		}
	})
	if err != nil {
		return history, err
	}
	candidate, guidance := progress.suggestion()
	history.Guidance = guidance
	if candidate.fill.id == 0 || candidate.fill.date < from || !s.scope.WritesAllowed {
		return history, nil
	}
	if err := s.requirePaymentAuthor(ctx, tx, candidate.fill.id); err != nil {
		if errors.Is(err, ErrRecordForbidden) {
			return history, nil
		}
		return history, err
	}
	// A bank-created expense is identified by its bank operation link. A later
	// link to a manual payment is different and can have a reconciliation to warn about.
	row, err := scanOne[reconciledExpenseRow](ctx, tx, `SELECT `+expenseSelectCols(s.isPG())+`,
		EXISTS (SELECT 1 FROM bank_months m JOIN bank_imports i ON i.car_id = m.car_id AND i.id = m.batch_id
		        WHERE m.car_id = e.car_id AND m.month = substr(e.entry_date, 1, 7) AND i.undone = 0) AS reconciled
		FROM expenses e WHERE e.car_id = ? AND e.id = ? AND e.category = 'fuel'
		AND NOT EXISTS (SELECT 1 FROM bank_operations b
		                WHERE b.car_id = e.car_id AND b.expense_id = e.id AND b.created_expense = 1)
		AND NOT EXISTS (SELECT 1 FROM expenses other WHERE other.car_id = e.car_id AND other.category = 'fuel'
		                AND other.entry_date = e.entry_date AND other.amount_kopecks = e.amount_kopecks AND other.id <> e.id)`,
		s.scope.CarID, candidate.fill.id)
	if errors.Is(err, ErrNotFound) {
		return history, nil
	}
	if err == nil {
		expense, convertErr := row.toDomain()
		if convertErr != nil {
			return history, convertErr
		}
		history.Completion = &domain.FuelCompletion{
			Expense: expense, Liters: domain.Liters(expense.LitersML), Missing: candidate.missing,
			AfterKm: candidate.afterKm, BeforeKm: candidate.beforeKm, Reconciled: row.Reconciled,
		}
	}
	return history, err
}

type reconciledExpenseRow struct {
	expenseRow
	Reconciled bool `db:"reconciled"`
}

func (r reconciledExpenseRow) toDomain() (domain.Expense, error) {
	return r.expenseRow.toDomain()
}
