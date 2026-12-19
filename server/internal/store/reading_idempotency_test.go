package store

import (
	"errors"
	"testing"
)

func TestCreateReadingIdempotent(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	hash := [32]byte{7, 8, 9}
	reading, created, err := car.CreateReadingIdempotent(t.Context(), 85000, "2026-12-10", "key", hash)
	if err != nil || !created {
		t.Fatalf("create reading: created=%t err=%v", created, err)
	}
	replay, created, err := car.CreateReadingIdempotent(t.Context(), 85000, "2026-12-10", "key", hash)
	if err != nil || created || replay.ID != reading.ID {
		t.Fatalf("replay reading: %+v created=%t err=%v", replay, created, err)
	}
	if _, _, err := car.CreateReadingIdempotent(t.Context(), 85000, "2026-12-10", "key", [32]byte{1}); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed reading payload: %v", err)
	}
}
