package store

import (
	"bytes"
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

const (
	IdempotencyExpenseCreate  = "expense.create"
	IdempotencyParkingExpense = "parking.expense"
	IdempotencySymptomCreate  = "symptom.create"
	IdempotencyOdometerCreate = "odometer.create"
	IdempotencyTripAutoStart  = "trip.auto_start"
	IdempotencyTripAutoFinish = "trip.auto_finish"
)

type idempotencyReceipt struct {
	RecordID int64
	Created  bool
}

// lookupIdempotencyReceipt returns the original record for a repeated key.
// Reusing a key with a different canonical request is always a conflict.
func (s *carCore) lookupIdempotencyReceipt(ctx context.Context, tx *sql.Tx, operation, key string, requestHash [32]byte) (idempotencyReceipt, bool, error) {
	var storedHash []byte
	var receipt idempotencyReceipt
	var created int
	err := tx.QueryRowContext(ctx, `
		SELECT request_hash, record_id, created FROM idempotency_receipts
		WHERE car_id = ? AND operation = ? AND idempotency_key = ?`,
		s.scope.CarID, operation, key).Scan(&storedHash, &receipt.RecordID, &created)
	if errors.Is(err, sql.ErrNoRows) {
		return idempotencyReceipt{}, false, nil
	}
	if err != nil {
		return idempotencyReceipt{}, false, err
	}
	if !bytes.Equal(storedHash, requestHash[:]) {
		return idempotencyReceipt{}, false, ErrIdempotencyConflict
	}
	receipt.Created = created == 1
	return receipt, true, nil
}

// saveIdempotencyReceipt records the receipt in the same transaction as the
// record. ON CONFLICT DO NOTHING plus a re-check keeps concurrent connections
// from overwriting an existing receipt.
func (s *carCore) saveIdempotencyReceipt(ctx context.Context, tx *sql.Tx, operation, key string, requestHash [32]byte, recordID int64, created bool) error {
	createdFlag := 0
	if created {
		createdFlag = 1
	}
	result, err := tx.ExecContext(ctx, `
		INSERT INTO idempotency_receipts (car_id, operation, idempotency_key, request_hash, record_id, created, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (car_id, operation, idempotency_key) DO NOTHING`,
		s.scope.CarID, operation, key, requestHash[:], recordID, createdFlag, domain.Timestamp())
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 1 {
		return nil
	}
	var storedHash []byte
	err = tx.QueryRowContext(ctx, `
		SELECT request_hash FROM idempotency_receipts
		WHERE car_id = ? AND operation = ? AND idempotency_key = ?`,
		s.scope.CarID, operation, key).Scan(&storedHash)
	if err != nil {
		return err
	}
	if !bytes.Equal(storedHash, requestHash[:]) {
		return ErrIdempotencyConflict
	}
	return nil
}
