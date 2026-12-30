package store

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"time"

	"checkin/server/internal/domain"
)

var ErrTripConflict = errors.New("trip state changed")

func sameTripAssignment(a, b *int64) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func validateTripAssignment(ctx context.Context, tx *sql.Tx, carID domain.CarID, id *int64, activeOnly bool) error {
	if id == nil || *id == 0 {
		return nil
	}
	if *id > 0 {
		var found bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM trips WHERE car_id = ? AND id = ? AND (NOT ? OR finished_at IS NULL)
		)`, carID, *id, activeOnly).Scan(&found); err != nil {
			return err
		}
		if found {
			return nil
		}
	}
	message := "Выберите поездку этого автомобиля или укажите 0."
	if activeOnly {
		message = "Выберите активную поездку этого автомобиля или укажите 0."
	}
	return &domain.ValidationError{Field: "tripId", Message: message}
}

type StartTripInput struct {
	Name             string             `json:"name"`
	OdometerKm       int64              `json:"odometerKm"`
	BudgetKopecks    *domain.Kopecks    `json:"budgetKopecks"`
	UTCOffsetMinutes *int               `json:"utcOffsetMinutes"`
	Purpose          domain.TripPurpose `json:"purpose"`
	Source           domain.TripSource  `json:"source"`
}

type TripUpdateInput struct {
	Purpose *domain.TripPurpose `json:"purpose"`
	Source  *domain.TripSource  `json:"source"`
}

type Trip struct {
	ID               int64                    `json:"id"`
	Name             string                   `json:"name"`
	Purpose          domain.TripPurpose       `json:"purpose"`
	Source           domain.TripSource        `json:"source"`
	BudgetKopecks    *domain.Kopecks          `json:"budgetKopecks"`
	StartDate        string                   `json:"startDate"`
	EndDate          *string                  `json:"endDate"`
	StartOdometerKm  int64                    `json:"startOdometerKm"`
	EndOdometerKm    *int64                   `json:"endOdometerKm"`
	DistanceKm       int64                    `json:"distanceKm"`
	CostPerKmKopecks *big.Int                 `json:"costPerKmKopecks"`
	TotalKopecks     *big.Int                 `json:"totalKopecks"`
	EntryCount       int64                    `json:"entryCount"`
	FuelCount        int64                    `json:"fuelCount"`
	TotalLiters      float64                  `json:"totalLiters"`
	ByCategory       []domain.CategorySummary `json:"byCategory"`
	CreatedBy        *domain.RecordAuthor     `json:"createdBy,omitempty"`
}

// Crossing an expense ID boundary distinguishes two trips on the same day.
// The AUTOINCREMENT sequence survives deletions and is read in the very same
// transaction as the start/finish, covering all writers including the bot.
func expenseSequence(pg bool) string {
	if pg {
		return `COALESCE(pg_sequence_last_value(pg_get_serial_sequence('expenses', 'id')::regclass), 0)`
	}
	return `(SELECT COALESCE(MAX(seq), 0) FROM sqlite_sequence WHERE name = 'expenses')`
}

func tripSelect(pg bool) string {
	return `
	SELECT t.id AS id, t.name AS name, t.purpose AS purpose, t.source AS source,
		t.budget_kopecks AS budget_kopecks, t.started_at AS started_at, t.finished_at AS finished_at,
		t.start_odometer_km AS start_odometer_km, t.end_odometer_km AS end_odometer_km,
		COALESCE(t.end_odometer_km, c.odometer_km) AS km,
		t.start_expense_seq AS after_seq, COALESCE(t.end_expense_seq, ` + expenseSequence(pg) + `) AS through_seq` + authorByID + `t.created_by_user_id) AS author
	FROM trips t JOIN cars c ON c.id = t.car_id WHERE t.car_id = ?`

}

func tripTime(km int64, offsetMinutes *int) (time.Time, error) {
	now := time.Now()
	if offsetMinutes != nil {
		if *offsetMinutes < -720 || *offsetMinutes > 840 {
			return time.Time{}, &domain.ValidationError{Field: "utcOffsetMinutes", Message: "Укажите смещение от UTC в минутах от −720 до 840."}
		}
		now = now.In(time.FixedZone("", *offsetMinutes*60))
	}
	return now, domain.ValidateReading(km, now.Format(time.DateOnly))
}

// The app dates expenses on the device, the bot on the server. Include
// both calendar days at each boundary without extending the ID window.
func (trip *Trip) expenseDates(startedAt string, finishedAt *string, now time.Time) (summaryDates, error) {
	start, err := time.Parse(time.RFC3339, startedAt)
	if err != nil {
		return summaryDates{}, err
	}
	trip.StartDate = start.Format(time.DateOnly)
	_, offset := start.Zone()
	departure := time.FixedZone("", offset)
	end := now.In(departure)
	if finishedAt != nil {
		end, err = time.Parse(time.RFC3339, *finishedAt)
		if err != nil {
			return summaryDates{}, err
		}
		// Crossing the date line can put the destination one day behind.
		day := max(trip.StartDate, end.Format(time.DateOnly))
		trip.EndDate = &day
	}
	// Keep days already visible en route when the destination is west
	// of departure, including purchases dated at the destination.
	return summaryDates{
		first: min(trip.StartDate, start.Local().Format(time.DateOnly), end.Format(time.DateOnly)),
		last:  max(trip.StartDate, end.Format(time.DateOnly), end.Local().Format(time.DateOnly), end.In(departure).Format(time.DateOnly)),
	}, nil
}

type tripRow struct {
	trip               Trip
	author             sql.NullString
	startedAt          string
	finishedAt         *string
	km, after, through int64
}

type tripScanRow struct {
	ID              int64           `db:"id"`
	Name            string          `db:"name"`
	Purpose         string          `db:"purpose"`
	Source          string          `db:"source"`
	BudgetKopecks   *domain.Kopecks `db:"budget_kopecks"`
	StartedAt       string          `db:"started_at"`
	FinishedAt      *string         `db:"finished_at"`
	StartOdometerKm int64           `db:"start_odometer_km"`
	EndOdometerKm   *int64          `db:"end_odometer_km"`
	Km              int64           `db:"km"`
	AfterSeq        int64           `db:"after_seq"`
	ThroughSeq      int64           `db:"through_seq"`
	Author          sql.NullString  `db:"author"`
}

func (r tripScanRow) toDomain() tripRow {
	return tripRow{
		trip: Trip{
			ID:              r.ID,
			Name:            r.Name,
			Purpose:         domain.TripPurpose(r.Purpose),
			Source:          domain.TripSource(r.Source),
			BudgetKopecks:   r.BudgetKopecks,
			StartOdometerKm: r.StartOdometerKm,
			EndOdometerKm:   r.EndOdometerKm,
		},
		author:     r.Author,
		startedAt:  r.StartedAt,
		finishedAt: r.FinishedAt,
		km:         r.Km,
		after:      r.AfterSeq,
		through:    r.ThroughSeq,
	}
}

func scanTrip(ctx context.Context, q sqlQuerier, query string, args ...any) (tripRow, error) {
	row, err := scanOne[tripScanRow](ctx, q, query, args...)
	if err != nil {
		return tripRow{}, err
	}
	return row.toDomain(), nil
}

func scanTrips(ctx context.Context, q sqlQuerier, query string, args ...any) ([]tripRow, error) {
	rows, err := scanAll[tripScanRow](ctx, q, query, args...)
	if err != nil {
		return nil, err
	}
	items := make([]tripRow, 0, len(rows))
	for i := range rows {
		items = append(items, rows[i].toDomain())
	}
	return items, nil
}

func (s *CarRepo) tripExpenseRows(ctx context.Context, tx *sql.Tx, row tripRow, now time.Time, columns, order string) (Trip, *sql.Rows, error) {
	trip := row.trip
	trip.CreatedBy = decodeAuthor(row.author)
	trip.DistanceKm = max(0, row.km-trip.StartOdometerKm)
	dates, err := trip.expenseDates(row.startedAt, row.finishedAt, now)
	if err != nil {
		return Trip{}, nil, err
	}
	// A refund without its own assignment follows the original payment,
	// including refunds posted after the trip ends.
	rows, err := tx.QueryContext(ctx, `
		WITH trip_entries AS (
			SELECT id FROM expenses WHERE car_id = ?1 AND trip_id = ?2
			UNION ALL
			SELECT id FROM expenses WHERE car_id = ?1 AND trip_id IS NULL AND refund_of_expense_id IS NULL
				AND id > ?3 AND id <= ?4 AND entry_date BETWEEN ?5 AND ?6
		)
		SELECT `+columns+` FROM expenses e WHERE e.car_id = ?1 AND e.id IN (
			SELECT id FROM trip_entries
			UNION ALL
			SELECT r.id FROM trip_entries p JOIN expenses r ON r.car_id = ?1 AND r.refund_of_expense_id = p.id
			WHERE r.trip_id IS NULL
		)
		ORDER BY `+order, s.scope.CarID, trip.ID, row.after, row.through, dates.first, dates.last)
	return trip, rows, err
}

func (s *CarRepo) TripExpenses(ctx context.Context, id int64) ([]domain.Expense, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	row, err := scanTrip(ctx, tx, tripSelect(s.isPG())+" AND t.id = ?", s.scope.CarID, id)
	if err != nil {
		return nil, err
	}
	_, rows, err := s.tripExpenseRows(ctx, tx, row, time.Now(), expenseSelectCols(s.isPG()), "e.entry_date DESC, e.id DESC")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanExpenseList(rows)
}

func (s *CarRepo) readTrip(ctx context.Context, tx *sql.Tx, row tripRow, now time.Time) (Trip, error) {
	// Recompute after journal edits, including edits to finished trips.
	trip, rows, err := s.tripExpenseRows(ctx, tx, row, now, "category, amount_kopecks, liters_ml, 0 AS future, refund_of_expense_id IS NOT NULL", "e.id")
	if err != nil {
		return Trip{}, err
	}
	defer rows.Close()
	summary, err := summarizeExpenses(rows, 0)
	if err != nil {
		return Trip{}, err
	}
	trip.TotalKopecks, trip.EntryCount = summary.TotalKopecks, summary.EntryCount
	trip.FuelCount, trip.TotalLiters = summary.FuelCount, summary.TotalLiters
	trip.ByCategory = summary.ByCategory
	trip.CostPerKmKopecks = domain.CostPerUnit(trip.TotalKopecks, trip.DistanceKm)
	return trip, nil
}

func (s *CarRepo) Trips(ctx context.Context, activeOnly bool) ([]Trip, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	query := tripSelect(s.isPG())
	if activeOnly {
		query += " AND t.finished_at IS NULL"
	}
	rows, err := scanTrips(ctx, tx, query+" ORDER BY t.id DESC", s.scope.CarID)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	items := make([]Trip, 0)
	for _, row := range rows {
		trip, err := s.readTrip(ctx, tx, row, now)
		if err != nil {
			return nil, err
		}
		items = append(items, trip)
	}
	return items, nil
}

func (s *CarRepo) commitTrip(ctx context.Context, tx *sql.Tx, id int64, now time.Time) (Trip, error) {
	trip, err := s.tripForWrite(ctx, tx, id, now)
	if err != nil {
		return Trip{}, err
	}
	return trip, tx.Commit()
}

func (s *CarRepo) tripForWrite(ctx context.Context, tx *sql.Tx, id int64, now time.Time) (Trip, error) {
	row, err := scanTrip(ctx, tx, tripSelect(s.isPG())+" AND t.id = ?", s.scope.CarID, id)
	if err != nil {
		return Trip{}, err
	}
	trip, err := s.readTrip(ctx, tx, row, now)
	if err != nil {
		return Trip{}, err
	}
	return trip, nil
}

func (s *CarRepo) recordTripOdometer(ctx context.Context, tx *sql.Tx, km int64, now time.Time) error {
	var current int64
	var lastDate string
	if err := tx.QueryRowContext(ctx, "SELECT odometer_km, COALESCE(odometer_updated_at, '') FROM cars WHERE id = ?", s.scope.CarID).Scan(&current, &lastDate); err != nil {
		return err
	}
	if km < current {
		return odometerDecrease()
	}
	if km == current {
		return nil
	}
	// Westbound travel can move the device date behind the latest reading.
	_, _, err := insertManualReading(ctx, tx, s.scope.CarID, km, max(lastDate, now.Format(time.DateOnly)), "")
	return err
}
