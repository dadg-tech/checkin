package store

import (
	"context"
	"database/sql"
	"errors"
	"math/big"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var ErrTripConflict = errors.New("trip state changed")

func sameTripAssignment(a, b *int64) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func (s *carCore) validateTripAssignment(ctx context.Context, tx *sql.Tx, id *int64, activeOnly bool) error {
	if id == nil || *id == 0 {
		return nil
	}
	if *id > 0 {
		var found bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM trips WHERE car_id = ? AND id = ? AND (NOT ? OR finished_at IS NULL)
		)`, s.scope.CarID, *id, activeOnly).Scan(&found); err != nil {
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
	Name             string          `json:"name"`
	OdometerKm       int64           `json:"odometerKm"`
	BudgetKopecks    *domain.Kopecks `json:"budgetKopecks"`
	UTCOffsetMinutes *int            `json:"utcOffsetMinutes"`
}

type Trip struct {
	ID               int64                    `json:"id"`
	Name             string                   `json:"name"`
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
	SELECT t.id, t.name, t.budget_kopecks, t.started_at, t.finished_at,
		t.start_odometer_km, t.end_odometer_km, COALESCE(t.end_odometer_km, c.odometer_km),
		t.start_expense_seq, COALESCE(t.end_expense_seq, ` + expenseSequence(pg) + `)` + authorByID + `t.created_by_user_id)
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

func scanTrip(row scanner) (tripRow, error) {
	var r tripRow
	err := row.Scan(&r.trip.ID, &r.trip.Name, &r.trip.BudgetKopecks, &r.startedAt, &r.finishedAt,
		&r.trip.StartOdometerKm, &r.trip.EndOdometerKm, &r.km, &r.after, &r.through, &r.author)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	return r, err
}

func (s *carCore) tripExpenseRows(ctx context.Context, tx *sql.Tx, row tripRow, now time.Time, columns, order string) (Trip, *sql.Rows, error) {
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
	row, err := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+" AND t.id = ?", s.scope.CarID, id))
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

func (s *carCore) readTrip(ctx context.Context, tx *sql.Tx, row tripRow, now time.Time) (Trip, error) {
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
	rows, err := queryItems(ctx, tx, scanTrip, query+" ORDER BY t.id DESC", s.scope.CarID)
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

func (s *carCore) commitTrip(ctx context.Context, tx *sql.Tx, id int64, now time.Time) (Trip, error) {
	row, err := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+" AND t.id = ?", s.scope.CarID, id))
	if err != nil {
		return Trip{}, err
	}
	trip, err := s.readTrip(ctx, tx, row, now)
	if err != nil {
		return Trip{}, err
	}
	return trip, tx.Commit()
}

func (s *carCore) recordTripOdometer(ctx context.Context, tx *sql.Tx, km int64, now time.Time) error {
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

func (s *CarRepo) StartTrip(ctx context.Context, input StartTripInput, key string) (Trip, bool, error) {
	if strings.TrimSpace(key) == "" {
		return Trip{}, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return Trip{}, false, err
	}
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || strings.ContainsRune(input.Name, 0) {
		return Trip{}, false, &domain.ValidationError{Field: "name", Message: "Укажите название поездки."}
	}
	if err := domain.ValidateLength("name", input.Name, 80); err != nil {
		return Trip{}, false, err
	}
	if b := input.BudgetKopecks; b != nil && (*b < 1 || *b > 10_000_000_000) {
		return Trip{}, false, &domain.ValidationError{Field: "budgetKopecks", Message: "Укажите бюджет от 1 копейки до 100 000 000 ₽."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Trip{}, false, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return Trip{}, false, err
	}
	now, err := tripTime(input.OdometerKm, input.UTCOffsetMinutes)
	if err != nil {
		return Trip{}, false, err
	}

	var id int64
	var matches bool
	err = tx.QueryRowContext(ctx, `
		SELECT id, name = ? AND start_odometer_km = ? AND budget_kopecks IS NOT DISTINCT FROM ? AND created_by_user_id IS NOT DISTINCT FROM ?
		FROM trips WHERE car_id = ? AND request_key = ?`,
		input.Name, input.OdometerKm, input.BudgetKopecks, actorArg(ctx), s.scope.CarID, key).Scan(&id, &matches)
	if err == nil {
		if err = s.requireAuthor(ctx, tx, "trips", id); err != nil {
			return Trip{}, false, err
		}
		if !matches {
			return Trip{}, false, ErrIdempotencyConflict
		}
		trip, err := s.commitTrip(ctx, tx, id, now)
		return trip, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return Trip{}, false, err
	}

	err = tx.QueryRowContext(ctx, `
		INSERT INTO trips (car_id, name, budget_kopecks, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
		VALUES (?, ?, ?, ?, ?, `+expenseSequence(s.isPG())+`, ?, ?)
		ON CONFLICT (car_id) WHERE finished_at IS NULL DO NOTHING RETURNING id`,
		s.scope.CarID, input.Name, input.BudgetKopecks, now.Format(time.RFC3339Nano), input.OdometerKm, actorArg(ctx), key).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return Trip{}, false, ErrTripConflict
	}
	if err != nil {
		return Trip{}, false, err
	}
	if err = s.recordTripOdometer(ctx, tx, input.OdometerKm, now); err != nil {
		return Trip{}, false, err
	}
	trip, err := s.commitTrip(ctx, tx, id, now)
	return trip, err == nil, err
}

func (s *CarRepo) FinishTrip(ctx context.Context, id, km int64, offsetMinutes *int) (Trip, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Trip{}, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return Trip{}, err
	}
	if err = s.requireAuthor(ctx, tx, "trips", id); err != nil {
		return Trip{}, err
	}
	var start int64
	var end *int64
	err = tx.QueryRowContext(ctx, `
		SELECT start_odometer_km, end_odometer_km FROM trips
		WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&start, &end)
	if errors.Is(err, sql.ErrNoRows) {
		return Trip{}, ErrNotFound
	}
	if err != nil {
		return Trip{}, err
	}
	now, err := tripTime(km, offsetMinutes)
	if err != nil {
		return Trip{}, err
	}
	if end != nil {
		if km != *end {
			return Trip{}, ErrTripConflict
		}
		return s.commitTrip(ctx, tx, id, now)
	}
	if km < start {
		return Trip{}, odometerDecrease()
	}
	if err = s.recordTripOdometer(ctx, tx, km, now); err != nil {
		return Trip{}, err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE trips SET finished_at = ?, end_odometer_km = ?, end_expense_seq = `+expenseSequence(s.isPG())+`
		WHERE car_id = ? AND id = ?`, now.Format(time.RFC3339Nano), km, s.scope.CarID, id)
	if err != nil {
		return Trip{}, err
	}
	return s.commitTrip(ctx, tx, id, now)
}
