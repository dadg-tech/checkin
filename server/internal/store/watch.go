package store

import (
	"bytes"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrWatchPendingConflict = errors.New("another watch submission is still open")
	ErrTokenUnauthorized    = errors.New("automation token is no longer active")
)

type WatchPending struct {
	IdempotencyKey string `json:"idempotencyKey"`
	Summary        string `json:"summary"`
	Saved          bool   `json:"saved"`
}

type WatchReceipt struct {
	ID      int64
	Created bool
}

func (s *AutomationRepo) WatchCarName(ctx context.Context, tokenID int64, now time.Time) (string, error) {
	if tokenID <= 0 || (s.scope.ActorID != 0 && s.scope.ActorID != s.scope.UserID) {
		return "", ErrTokenUnauthorized
	}
	var name string
	err := s.DB.QueryRowContext(ctx, `
		SELECT c.name
		FROM automation_tokens AS t
		JOIN cars AS c ON c.id = t.car_id AND c.user_id = t.user_id
		JOIN users AS u ON u.id = t.user_id
		WHERE t.id = ? AND t.user_id = ? AND t.car_id = ? AND t.scope = ?
		  AND t.expires_at > ? AND c.archived_at IS NULL AND u.telegram_id > 0`,
		tokenID, s.scope.UserID, s.scope.CarID, domain.AutomationWatch, now.Unix()).Scan(&name)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrTokenUnauthorized
	}
	return name, err
}

func (s *AutomationRepo) PendingWatchEntry(ctx context.Context, tokenID int64, now time.Time) (*WatchPending, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()

	if _, _, err := verifyWatchTokenTx(ctx, tx, tokenID, s.scope, now); err != nil {
		return nil, err
	}
	var item WatchPending
	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT idempotency_key, summary, status
		FROM watch_submissions
		WHERE token_id = ? AND user_id = ? AND car_id = ? AND open = 1`,
		tokenID, s.scope.UserID, s.scope.CarID).Scan(&item.IdempotencyKey, &item.Summary, &status)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	item.Saved = status == "saved"
	return &item, nil
}

func (s *AutomationRepo) PrepareWatchEntry(ctx context.Context, tokenID int64, key string, payload domain.WatchPayload, now time.Time) (WatchPending, error) {
	canonical, err := payload.CanonicalJSON()
	if err != nil {
		return WatchPending{}, err
	}
	payloadHash := sha256.Sum256([]byte(canonical))

	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return WatchPending{}, err
	}
	defer tx.Rollback()

	carName, odometer, err := verifyWatchTokenTx(ctx, tx, tokenID, s.scope, now)
	if err != nil {
		return WatchPending{}, err
	}
	summary := watchSummaryWithCar(carName, payload.Summary())

	var existingStatus, existingSummary string
	var existingHash []byte
	err = tx.QueryRowContext(ctx, `
		SELECT status, payload_hash, summary
		FROM watch_submissions
		WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
		tokenID, s.scope.UserID, s.scope.CarID, key).Scan(&existingStatus, &existingHash, &existingSummary)
	if err == nil {
		if existingStatus == "cancelled" || !bytes.Equal(existingHash, payloadHash[:]) {
			return WatchPending{}, ErrIdempotencyConflict
		}
		if existingSummary == "" {
			existingSummary = summary
		}
		return WatchPending{
			IdempotencyKey: key,
			Summary:        existingSummary,
			Saved:          existingStatus == "saved",
		}, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return WatchPending{}, err
	}

	var hasOpen bool
	if err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (SELECT 1 FROM watch_submissions WHERE token_id = ? AND open = 1)`,
		tokenID).Scan(&hasOpen); err != nil {
		return WatchPending{}, err
	}
	if hasOpen {
		return WatchPending{}, ErrWatchPendingConflict
	}

	if (payload.Kind == domain.WatchFuel || payload.Kind == domain.WatchOdometer) &&
		payload.OdometerKm != nil && *payload.OdometerKm < odometer {
		return WatchPending{}, odometerDecrease()
	}

	ts := now.UTC().Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO watch_submissions (
			token_id, user_id, car_id, idempotency_key, status, open, kind, payload_hash, payload_json, summary, created_at, updated_at
		) VALUES (?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?, ?)`,
		tokenID, s.scope.UserID, s.scope.CarID, key, payload.Kind, payloadHash[:], canonical, summary, ts, ts); err != nil {
		return WatchPending{}, err
	}
	if err := tx.Commit(); err != nil {
		return WatchPending{}, err
	}
	return WatchPending{
		IdempotencyKey: key,
		Summary:        summary,
		Saved:          false,
	}, nil
}

func (s *AutomationRepo) ConfirmWatchEntry(ctx context.Context, tokenID int64, key string, now time.Time) (WatchReceipt, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return WatchReceipt{}, err
	}
	defer tx.Rollback()

	_, odometer, err := verifyWatchTokenTx(ctx, tx, tokenID, s.scope, now)
	if err != nil {
		return WatchReceipt{}, err
	}

	var status, payloadJSON string
	var storedRecordID sql.NullInt64
	err = tx.QueryRowContext(ctx, `
		SELECT status, payload_json, record_id
		FROM watch_submissions
		WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
		tokenID, s.scope.UserID, s.scope.CarID, key).Scan(&status, &payloadJSON, &storedRecordID)
	if errors.Is(err, sql.ErrNoRows) || status == "cancelled" {
		return WatchReceipt{}, ErrNotFound
	}
	if err != nil {
		return WatchReceipt{}, err
	}
	if status == "saved" && storedRecordID.Valid {
		return WatchReceipt{ID: storedRecordID.Int64, Created: false}, nil
	}

	var payload domain.WatchPayload
	if err := json.Unmarshal([]byte(payloadJSON), &payload); err != nil {
		return WatchReceipt{}, err
	}

	recordKey := watchRecordKey(tokenID, key)
	var recordID int64
	var created bool

	switch payload.Kind {
	case domain.WatchExpense:
		expense := domain.Expense{
			Date:       payload.Date,
			Category:   payload.Category,
			Amount:     payload.Amount,
			IsFullTank: true,
			Source:     domain.Voice,
		}
		saved, wasCreated, err := s.createExpenseWithTemplate(ctx, tx, expense, recordKey, nil)
		if err != nil {
			return WatchReceipt{}, err
		}
		recordID, created = saved.ID, wasCreated

	case domain.WatchFuel:
		if payload.OdometerKm == nil {
			return WatchReceipt{}, &domain.ValidationError{Field: "odometerKm", Message: "Укажите пробег."}
		}
		if *payload.OdometerKm < odometer {
			return WatchReceipt{}, odometerDecrease()
		}
		expense := domain.Expense{
			Date:       payload.Date,
			Category:   domain.Fuel,
			Amount:     payload.Amount,
			LitersML:   payload.LitersML,
			OdometerKm: payload.OdometerKm,
			IsFullTank: payload.IsFullTank,
			Source:     domain.Voice,
		}
		saved, wasCreated, err := s.createExpenseWithTemplate(ctx, tx, expense, recordKey, nil)
		if err != nil {
			return WatchReceipt{}, err
		}
		recordID, created = saved.ID, wasCreated

	case domain.WatchOdometer:
		if payload.OdometerKm == nil {
			return WatchReceipt{}, &domain.ValidationError{Field: "odometerKm", Message: "Укажите пробег."}
		}
		if *payload.OdometerKm < odometer {
			return WatchReceipt{}, odometerDecrease()
		}
		reading, wasCreated, err := insertManualReading(ctx, tx, s.scope.CarID, *payload.OdometerKm, payload.Date, recordKey)
		if err != nil {
			return WatchReceipt{}, err
		}
		recordID, created = reading.ID, wasCreated

	case domain.WatchSymptom:
		var currentKm *int64
		if err := tx.QueryRowContext(ctx, "SELECT NULLIF(odometer_km, 0) FROM cars WHERE id = ?", s.scope.CarID).Scan(&currentKm); err != nil {
			return WatchReceipt{}, err
		}
		entry := domain.Symptom{
			Date:       payload.Date,
			OdometerKm: currentKm,
			Note:       payload.Note,
		}
		saved, wasCreated, err := s.insertSymptom(ctx, tx, entry, recordKey)
		if err != nil {
			return WatchReceipt{}, err
		}
		recordID, created = saved.ID, wasCreated

	default:
		return WatchReceipt{}, &domain.ValidationError{Field: "kind", Message: "Укажите допустимый тип записи."}
	}

	ts := now.UTC().Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx, `
		UPDATE watch_submissions
		SET status = 'saved', payload_json = '', record_id = ?, updated_at = ?
		WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
		recordID, ts, tokenID, s.scope.UserID, s.scope.CarID, key); err != nil {
		return WatchReceipt{}, err
	}
	if err := tx.Commit(); err != nil {
		return WatchReceipt{}, err
	}
	return WatchReceipt{ID: recordID, Created: created}, nil
}

func (s *AutomationRepo) CloseWatchEntry(ctx context.Context, tokenID int64, key string, now time.Time) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if _, _, err := verifyWatchTokenTx(ctx, tx, tokenID, s.scope, now); err != nil {
		return err
	}

	var status string
	err = tx.QueryRowContext(ctx, `
		SELECT status FROM watch_submissions
		WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
		tokenID, s.scope.UserID, s.scope.CarID, key).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) || status == "cancelled" {
		return nil
	}
	if err != nil {
		return err
	}

	ts := now.UTC().Format(time.RFC3339Nano)
	if status == "pending" {
		if _, err := tx.ExecContext(ctx, `
			UPDATE watch_submissions
			SET status = 'cancelled', open = 0, payload_hash = ?, payload_json = '', summary = '', updated_at = ?
			WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
			[]byte{}, ts, tokenID, s.scope.UserID, s.scope.CarID, key); err != nil {
			return err
		}
	} else {
		if _, err := tx.ExecContext(ctx, `
			UPDATE watch_submissions
			SET open = 0, payload_json = '', summary = '', updated_at = ?
			WHERE token_id = ? AND user_id = ? AND car_id = ? AND idempotency_key = ?`,
			ts, tokenID, s.scope.UserID, s.scope.CarID, key); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func verifyWatchTokenTx(ctx context.Context, tx *sql.Tx, tokenID int64, scope domain.CarScope, now time.Time) (string, int64, error) {
	if tokenID <= 0 || (scope.ActorID != 0 && scope.ActorID != scope.UserID) {
		return "", 0, ErrTokenUnauthorized
	}
	var carName string
	var odometer int64
	err := tx.QueryRowContext(ctx, `
		SELECT c.name, c.odometer_km
		FROM automation_tokens AS t
		JOIN cars AS c ON c.id = t.car_id AND c.user_id = t.user_id
		JOIN users AS u ON u.id = t.user_id
		WHERE t.id = ? AND t.user_id = ? AND t.car_id = ? AND t.scope = ?
		  AND t.expires_at > ? AND c.archived_at IS NULL AND u.telegram_id > 0`,
		tokenID, scope.UserID, scope.CarID, domain.AutomationWatch, now.Unix()).Scan(&carName, &odometer)
	if errors.Is(err, sql.ErrNoRows) {
		return "", 0, ErrTokenUnauthorized
	}
	return carName, odometer, err
}

func watchSummaryWithCar(carName, summary string) string {
	carName = strings.TrimSpace(carName)
	if carName == "" {
		return summary
	}
	return carName + " · " + summary
}

func watchRecordKey(tokenID int64, key string) string {
	sum := sha256.Sum256([]byte(key))
	return fmt.Sprintf("watch:%d:%x", tokenID, sum)
}
