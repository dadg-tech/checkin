// Package mileage coordinates manual odometer updates.
package mileage

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
)

type ReadingStore interface {
	CreateReadingIdempotent(context.Context, int64, string, string, [32]byte) (domain.Reading, bool, error)
	Car(context.Context) (domain.Car, error)
}

type Result struct {
	Reading domain.Reading
	Car     domain.Car
	Created bool
}

// Record uses the original request digest even when the effective date
// defaults to today. A retry after midnight must still find its receipt.
func Record(ctx context.Context, repo ReadingStore, km int64, recordedDate *string, key string, digest [32]byte) (Result, error) {
	date := domain.Today()
	if recordedDate != nil {
		date = *recordedDate
	}
	if err := domain.ValidateReading(km, date); err != nil {
		return Result{}, err
	}
	if date > domain.MaxClientToday() {
		return Result{}, &domain.ValidationError{Field: "recordedDate", Message: "Дата не может быть в будущем."}
	}
	reading, created, err := repo.CreateReadingIdempotent(ctx, km, date, key, digest)
	if err != nil {
		return Result{}, err
	}
	car, err := repo.Car(ctx)
	if err != nil {
		return Result{}, err
	}
	return Result{Reading: reading, Car: car, Created: created}, nil
}

var ErrReplayMismatch = errors.New("reading differs from stored receipt")

type KeyedWriter interface {
	CreateReadingWithKey(context.Context, int64, string, string) (domain.Reading, bool, error)
}

// RecordWithKey checks the stored payload for channels without request digests.
func RecordWithKey(ctx context.Context, repo KeyedWriter, km int64, date, key string) (domain.Reading, bool, error) {
	reading, created, err := repo.CreateReadingWithKey(ctx, km, date, key)
	if err != nil {
		return domain.Reading{}, false, err
	}
	if !created && (reading.RecordedDate != date || reading.OdometerKm != km) {
		return domain.Reading{}, false, ErrReplayMismatch
	}
	return reading, created, nil
}
