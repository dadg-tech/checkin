package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

type CarHistory struct {
	Year           string
	AvailableYears []string
	Expenses       []domain.Expense
	ServiceLogs    []domain.ServiceLog
	Readings       []domain.Reading
	Issues         []domain.CarIssue
	Inspections    []domain.Inspection
	Changeovers    []domain.TireChangeover
}

const historyYears = `
	SELECT substr(entry_date, 1, 4) AS year FROM expenses WHERE car_id = ?1
	UNION SELECT substr(done_date, 1, 4) FROM service_logs WHERE car_id = ?1
	UNION SELECT substr(recorded_date, 1, 4) FROM odometer_readings WHERE car_id = ?1
	UNION SELECT substr(reported_date, 1, 4) FROM car_issues WHERE car_id = ?1
	UNION SELECT substr(inspection_date, 1, 4) FROM inspections WHERE car_id = ?1
	UNION SELECT substr(date, 1, 4) FROM tire_changeovers WHERE car_id = ?1
	ORDER BY year DESC`

// Keep the year picker, payments, works and their readings on the same snapshot.
func (s *CarStore) History(ctx context.Context, year string) (CarHistory, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return CarHistory{}, err
	}
	defer tx.Rollback()

	carID := s.scope.CarID
	years, err := queryItems(ctx, tx, func(row scanner) (string, error) {
		var y string
		err := row.Scan(&y)
		return y, err
	}, historyYears, carID)
	if err != nil {
		return CarHistory{}, err
	}
	if year == "" {
		year = domain.Today()[:4]
		if len(years) > 0 {
			year = years[0]
		}
	}
	h := CarHistory{Year: year, AvailableYears: years}
	first, last := year+"-01-01", year+"-12-31"
	h.Expenses, err = queryItems(ctx, tx, func(row scanner) (domain.Expense, error) {
		return scanExpenseWithCount(row)
	}, `SELECT `+expenseSelectCols(s.isPG())+` FROM expenses e
		WHERE e.car_id = ? AND e.entry_date BETWEEN ? AND ?
		ORDER BY e.entry_date DESC, e.id DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}

	// Older Telegram visits can link several works to one payment via the batch.
	h.ServiceLogs, err = queryItems(ctx, tx, func(row scanner) (domain.ServiceLog, error) {
		var paymentID *int64
		log, err := scanServiceLogWithCount(row, &paymentID)
		if log.ExpenseID == nil {
			log.ExpenseID = paymentID
		}
		return log, err
	}, `WITH payments AS (`+mapPaymentsSQL(s.isPG())+`)
		SELECT `+logSelectCols(s.isPG())+`, p.expense_id FROM service_logs sl
		LEFT JOIN payments p ON p.log_id = sl.id
		WHERE sl.car_id = ?1 AND sl.done_date BETWEEN ?2 AND ?3
		ORDER BY sl.done_date DESC, sl.id DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}
	h.Readings, err = queryItems(ctx, tx, scanReading, `
		SELECT `+readingColumns+` FROM odometer_readings
		WHERE car_id = ? AND recorded_date BETWEEN ? AND ?
		ORDER BY recorded_date DESC, odometer_km DESC, id DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}
	h.Issues, err = queryItems(ctx, tx, scanIssue, `
		SELECT `+issueColumns+` FROM car_issues
		WHERE car_id = ? AND reported_date BETWEEN ? AND ?
		ORDER BY reported_date DESC, id DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}
	h.Inspections, err = queryItems(ctx, tx, func(row scanner) (domain.Inspection, error) {
		item, _, err := scanInspection(row)
		return item, err
	}, `SELECT `+inspectionColumns+` FROM inspections
		WHERE car_id = ? AND inspection_date BETWEEN ? AND ?
		ORDER BY inspection_date DESC, id DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}
	h.Changeovers, err = queryItems(ctx, tx, scanChangeover, `
		SELECT id, season, date, odometer_km FROM tire_changeovers
		WHERE car_id = ? AND date BETWEEN ? AND ?
		ORDER BY date DESC, odometer_km DESC`, carID, first, last)
	if err != nil {
		return CarHistory{}, err
	}
	return h, tx.Commit()
}
