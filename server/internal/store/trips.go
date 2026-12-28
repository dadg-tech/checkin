package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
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
	SELECT t.id, t.name, t.purpose, t.source, t.budget_kopecks, t.started_at, t.finished_at,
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
	err := row.Scan(&r.trip.ID, &r.trip.Name, &r.trip.Purpose, &r.trip.Source, &r.trip.BudgetKopecks, &r.startedAt, &r.finishedAt,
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

func normalizeTripStart(input StartTripInput) (StartTripInput, error) {
	input.Name = strings.TrimSpace(input.Name)
	if input.Name == "" || strings.ContainsRune(input.Name, 0) {
		return StartTripInput{}, &domain.ValidationError{Field: "name", Message: "Укажите название поездки."}
	}
	if err := domain.ValidateLength("name", input.Name, 80); err != nil {
		return StartTripInput{}, err
	}
	if b := input.BudgetKopecks; b != nil && (*b < 1 || *b > 10_000_000_000) {
		return StartTripInput{}, &domain.ValidationError{Field: "budgetKopecks", Message: "Укажите бюджет от 1 копейки до 100 000 000 ₽."}
	}
	purpose, err := domain.NormalizeTripPurpose(input.Purpose)
	if err != nil {
		return StartTripInput{}, err
	}
	source, err := domain.NormalizeTripSource(input.Source)
	if err != nil {
		return StartTripInput{}, err
	}
	input.Purpose, input.Source = purpose, source
	return input, nil
}

func (s *CarRepo) StartTrip(ctx context.Context, input StartTripInput, key string) (Trip, bool, error) {
	if strings.TrimSpace(key) == "" {
		return Trip{}, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return Trip{}, false, err
	}
	input, err := normalizeTripStart(input)
	if err != nil {
		return Trip{}, false, err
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
	// Purpose and source are user-editable via PATCH, so idempotency compares
	// only the immutable fields captured when the trip was created.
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
		INSERT INTO trips (car_id, name, purpose, source, budget_kopecks, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
		VALUES (?, ?, ?, ?, ?, ?, ?, `+expenseSequence(s.isPG())+`, ?, ?)
		ON CONFLICT (car_id) WHERE finished_at IS NULL DO NOTHING RETURNING id`,
		s.scope.CarID, input.Name, input.Purpose, input.Source, input.BudgetKopecks, now.Format(time.RFC3339Nano), input.OdometerKm, actorArg(ctx), key).Scan(&id)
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

func tripAutoStartHash(input StartTripInput) [32]byte {
	offset, budget := "-", "-"
	if input.UTCOffsetMinutes != nil {
		offset = fmt.Sprintf("%d", *input.UTCOffsetMinutes)
	}
	if input.BudgetKopecks != nil {
		budget = fmt.Sprintf("%d", *input.BudgetKopecks)
	}
	return sha256.Sum256([]byte(fmt.Sprintf("start|%s|%s|%s|%d|%s|%s",
		input.Name, input.Purpose, input.Source, input.OdometerKm, budget, offset)))
}

func tripAutoFinishHash(km int64, offsetMinutes *int) [32]byte {
	offset := "-"
	if offsetMinutes != nil {
		offset = fmt.Sprintf("%d", *offsetMinutes)
	}
	return sha256.Sum256([]byte(fmt.Sprintf("finish|%d|%s", km, offset)))
}

// AutoStartTrip is idempotent for automation. A caller-supplied key is bound to
// the trip the first request returned, even after that trip is finished. Without
// a key, an active trip is returned as-is and otherwise a new auto-sourced trip
// starts from the supplied odometer or the car's current reading.
func (s *CarRepo) AutoStartTrip(ctx context.Context, input StartTripInput, key string) (Trip, bool, error) {
	key = strings.TrimSpace(key)
	if key != "" {
		if err := domain.ValidateIdempotencyKey(key); err != nil {
			return Trip{}, false, err
		}
	}
	input.Source = domain.TripSourceAuto
	if strings.TrimSpace(input.Name) == "" {
		input.Name = "Автопоездка"
	}
	input, err := normalizeTripStart(input)
	if err != nil {
		return Trip{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Trip{}, false, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return Trip{}, false, err
	}
	now := time.Now()
	var receiptHash [32]byte
	if key != "" {
		receiptHash = tripAutoStartHash(input)
		receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencyTripAutoStart, key, receiptHash)
		if err != nil {
			return Trip{}, false, err
		}
		if found {
			trip, err := s.commitTrip(ctx, tx, receipt.RecordID, now)
			return trip, false, err
		}
	}
	if row, activeErr := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+` AND t.finished_at IS NULL ORDER BY t.id DESC LIMIT 1`, s.scope.CarID)); activeErr == nil {
		if key != "" {
			if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyTripAutoStart, key, receiptHash, row.trip.ID, false); err != nil {
				return Trip{}, false, err
			}
		}
		trip, err := s.commitTrip(ctx, tx, row.trip.ID, now)
		return trip, false, err
	} else if !errors.Is(activeErr, ErrNotFound) {
		return Trip{}, false, activeErr
	}
	if input.OdometerKm == 0 {
		if err = tx.QueryRowContext(ctx, "SELECT odometer_km FROM cars WHERE id = ?", s.scope.CarID).Scan(&input.OdometerKm); err != nil {
			return Trip{}, false, err
		}
	}
	now, err = tripTime(input.OdometerKm, input.UTCOffsetMinutes)
	if err != nil {
		return Trip{}, false, err
	}
	requestKey := fmt.Sprintf("auto:%d", now.UnixNano())
	if key != "" {
		digest := sha256.Sum256([]byte(key))
		requestKey = fmt.Sprintf("auto-start:%x", digest[:])
	}
	var id int64
	err = tx.QueryRowContext(ctx, `
		INSERT INTO trips (car_id, name, purpose, source, budget_kopecks, started_at, start_odometer_km, start_expense_seq, created_by_user_id, request_key)
		VALUES (?, ?, ?, ?, ?, ?, ?, `+expenseSequence(s.isPG())+`, ?, ?)
		ON CONFLICT (car_id) WHERE finished_at IS NULL DO NOTHING RETURNING id`,
		s.scope.CarID, input.Name, input.Purpose, input.Source, input.BudgetKopecks, now.Format(time.RFC3339Nano), input.OdometerKm, actorArg(ctx), requestKey).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		row, activeErr := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+` AND t.finished_at IS NULL ORDER BY t.id DESC LIMIT 1`, s.scope.CarID))
		if activeErr != nil {
			return Trip{}, false, activeErr
		}
		if key != "" {
			if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyTripAutoStart, key, receiptHash, row.trip.ID, false); err != nil {
				return Trip{}, false, err
			}
		}
		trip, err := s.commitTrip(ctx, tx, row.trip.ID, now)
		return trip, false, err
	}
	if err != nil {
		return Trip{}, false, err
	}
	if err = s.recordTripOdometer(ctx, tx, input.OdometerKm, now); err != nil {
		return Trip{}, false, err
	}
	if key != "" {
		if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyTripAutoStart, key, receiptHash, id, true); err != nil {
			return Trip{}, false, err
		}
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
	return s.finishTripTx(ctx, tx, id, km, offsetMinutes)
}

func (s *carCore) finishTripStateTx(ctx context.Context, tx *sql.Tx, id, km int64, offsetMinutes *int) (time.Time, error) {
	var start int64
	var end *int64
	err := tx.QueryRowContext(ctx, `
		SELECT start_odometer_km, end_odometer_km FROM trips
		WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&start, &end)
	if errors.Is(err, sql.ErrNoRows) {
		return time.Time{}, ErrNotFound
	}
	if err != nil {
		return time.Time{}, err
	}
	now, err := tripTime(km, offsetMinutes)
	if err != nil {
		return time.Time{}, err
	}
	if end != nil {
		if km != *end {
			return time.Time{}, ErrTripConflict
		}
		return now, nil
	}
	if km < start {
		return time.Time{}, odometerDecrease()
	}
	if err = s.recordTripOdometer(ctx, tx, km, now); err != nil {
		return time.Time{}, err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE trips SET finished_at = ?, end_odometer_km = ?, end_expense_seq = `+expenseSequence(s.isPG())+`
		WHERE car_id = ? AND id = ?`, now.Format(time.RFC3339Nano), km, s.scope.CarID, id)
	if err != nil {
		return time.Time{}, err
	}
	return now, nil
}

func (s *carCore) finishTripTx(ctx context.Context, tx *sql.Tx, id, km int64, offsetMinutes *int) (Trip, error) {
	now, err := s.finishTripStateTx(ctx, tx, id, km, offsetMinutes)
	if err != nil {
		return Trip{}, err
	}
	return s.commitTrip(ctx, tx, id, now)
}

// AutoFinishTrip closes the active trip. A caller-supplied key binds all
// replays to the trip closed by the first request, even if a newer trip is
// active. Without a key, closing an already-finished state returns the latest
// closed trip.
func (s *CarRepo) AutoFinishTrip(ctx context.Context, km int64, offsetMinutes *int, key string) (Trip, error) {
	key = strings.TrimSpace(key)
	if key != "" {
		if err := domain.ValidateIdempotencyKey(key); err != nil {
			return Trip{}, err
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return Trip{}, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return Trip{}, err
	}
	now := time.Now()
	var receiptHash [32]byte
	if key != "" {
		receiptHash = tripAutoFinishHash(km, offsetMinutes)
		receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencyTripAutoFinish, key, receiptHash)
		if err != nil {
			return Trip{}, err
		}
		if found {
			return s.commitTrip(ctx, tx, receipt.RecordID, now)
		}
	}
	var activeID int64
	err = tx.QueryRowContext(ctx, `
		SELECT id FROM trips WHERE car_id = ? AND finished_at IS NULL ORDER BY id DESC LIMIT 1`, s.scope.CarID).Scan(&activeID)
	if errors.Is(err, sql.ErrNoRows) {
		if key != "" {
			return Trip{}, ErrNotFound
		}
		row, latestErr := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+` ORDER BY t.id DESC LIMIT 1`, s.scope.CarID))
		if latestErr != nil {
			return Trip{}, latestErr
		}
		if km > 0 && row.trip.EndOdometerKm != nil && *row.trip.EndOdometerKm != km {
			return Trip{}, ErrTripConflict
		}
		return s.readTrip(ctx, tx, row, now)
	}
	if err != nil {
		return Trip{}, err
	}
	if err = s.requireAuthor(ctx, tx, "trips", activeID); err != nil {
		return Trip{}, err
	}
	if km == 0 {
		if err = tx.QueryRowContext(ctx, "SELECT odometer_km FROM cars WHERE id = ?", s.scope.CarID).Scan(&km); err != nil {
			return Trip{}, err
		}
	}
	finishedAt, err := s.finishTripStateTx(ctx, tx, activeID, km, offsetMinutes)
	if err != nil {
		return Trip{}, err
	}
	if key != "" {
		if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyTripAutoFinish, key, receiptHash, activeID, true); err != nil {
			return Trip{}, err
		}
	}
	return s.commitTrip(ctx, tx, activeID, finishedAt)
}

func (s *CarRepo) UpdateTrip(ctx context.Context, id int64, input TripUpdateInput) (Trip, error) {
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
	row, err := scanTrip(tx.QueryRowContext(ctx, tripSelect(s.isPG())+` AND t.id = ?`, s.scope.CarID, id))
	if err != nil {
		return Trip{}, err
	}
	purpose, source := row.trip.Purpose, row.trip.Source
	if input.Purpose != nil {
		purpose, err = domain.NormalizeTripPurpose(*input.Purpose)
		if err != nil {
			return Trip{}, err
		}
	}
	if input.Source != nil {
		source, err = domain.NormalizeTripSource(*input.Source)
		if err != nil {
			return Trip{}, err
		}
	}
	if _, err = tx.ExecContext(ctx, `UPDATE trips SET purpose = ?, source = ? WHERE car_id = ? AND id = ?`,
		purpose, source, s.scope.CarID, id); err != nil {
		return Trip{}, err
	}
	return s.commitTrip(ctx, tx, id, time.Now())
}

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
	rows, err := queryItems(ctx, tx, scanTrip, query+" ORDER BY t.id", args...)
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
				ELSE COALESCE((SELECT o.category FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id), e.category) END,
			e.amount_kopecks, e.energy_wh, e.charging_type, e.refund_of_expense_id IS NOT NULL,
			(SELECT o.energy_wh FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id),
			(SELECT o.charging_type FROM expenses o WHERE o.car_id = e.car_id AND o.id = e.refund_of_expense_id)`, "e.id")
		if err != nil {
			return TripReport{}, err
		}
		for expRows.Next() {
			var category domain.Category
			var amount int64
			var wh *int64
			var charging *domain.ChargingType
			var refund bool
			var originalWh *int64
			var originalCharging *domain.ChargingType
			if err = expRows.Scan(&category, &amount, &wh, &charging, &refund, &originalWh, &originalCharging); err != nil {
				expRows.Close()
				return TripReport{}, err
			}
			signed := amount
			if refund {
				signed = -signed
			}
			electric := wh != nil || charging != nil
			if refund {
				// Monetary refunds follow the linked original expense's
				// category and EV classification.
				electric = originalWh != nil || originalCharging != nil
			}
			if electric {
				report.EnergyCostKopecks.Add(report.EnergyCostKopecks, big.NewInt(signed))
				if wh != nil {
					if refund {
						energyWh -= *wh
					} else {
						energyWh += *wh
					}
				}
			} else if category == domain.Fuel {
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
	query := `SELECT e.entry_date, e.category, e.amount_kopecks, e.energy_wh, e.charging_type, e.battery_soh_pct, e.odometer_km,
		e.refund_of_expense_id IS NOT NULL, o.entry_date, o.category, o.energy_wh, o.charging_type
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
	for rows.Next() {
		var entry domain.EVStatsEntry
		var energyWh, odometer, originalEnergyWh sql.NullInt64
		var chargingType, originalChargingType, originalCategory, originalDate sql.NullString
		var soh sql.NullFloat64
		if err = rows.Scan(&entry.Date, &entry.Category, &entry.AmountKopecks, &energyWh, &chargingType, &soh, &odometer,
			&entry.Refund, &originalDate, &originalCategory, &originalEnergyWh, &originalChargingType); err != nil {
			return EVSummary{}, err
		}
		if energyWh.Valid {
			value := energyWh.Int64
			entry.EnergyWh = &value
		}
		if chargingType.Valid && chargingType.String != "" {
			value := domain.ChargingType(chargingType.String)
			entry.ChargingType = &value
		}
		if soh.Valid {
			value := soh.Float64
			entry.BatterySoHPct = &value
		}
		if odometer.Valid {
			value := odometer.Int64
			entry.OdometerKm = &value
		}
		if entry.Refund {
			if originalDate.Valid {
				entry.OriginalDate = originalDate.String
			}
			if originalCategory.Valid {
				value := domain.Category(originalCategory.String)
				entry.OriginalCategory = &value
			}
			if originalEnergyWh.Valid {
				value := originalEnergyWh.Int64
				entry.OriginalEnergyWh = &value
			}
			if originalChargingType.Valid && originalChargingType.String != "" {
				value := domain.ChargingType(originalChargingType.String)
				entry.OriginalChargingType = &value
			}
		}
		entries = append(entries, entry)
	}
	if err = rows.Err(); err != nil {
		return EVSummary{}, err
	}
	summary.EVStats = domain.CalculateEVStats(entries)
	return summary, nil
}
