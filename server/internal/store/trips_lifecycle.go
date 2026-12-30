package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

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
	if row, activeErr := scanTrip(ctx, tx, tripSelect(s.isPG())+` AND t.finished_at IS NULL ORDER BY t.id DESC LIMIT 1`, s.scope.CarID); activeErr == nil {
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
		row, activeErr := scanTrip(ctx, tx, tripSelect(s.isPG())+` AND t.finished_at IS NULL ORDER BY t.id DESC LIMIT 1`, s.scope.CarID)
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

func (s *CarRepo) finishTripStateTx(ctx context.Context, tx *sql.Tx, id, km int64, offsetMinutes *int) (time.Time, error) {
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

func (s *CarRepo) finishTripTx(ctx context.Context, tx *sql.Tx, id, km int64, offsetMinutes *int) (Trip, error) {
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
		row, latestErr := scanTrip(ctx, tx, tripSelect(s.isPG())+` ORDER BY t.id DESC LIMIT 1`, s.scope.CarID)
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
	row, err := scanTrip(ctx, tx, tripSelect(s.isPG())+` AND t.id = ?`, s.scope.CarID, id)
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
