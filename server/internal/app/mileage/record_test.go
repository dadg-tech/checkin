package mileage

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

type readings struct {
	digest [32]byte
	date   string
}

func (r *readings) CreateReadingIdempotent(_ context.Context, km int64, date, key string, digest [32]byte) (domain.Reading, bool, error) {
	r.date, r.digest = date, digest
	return domain.Reading{ID: 4, OdometerKm: km, RecordedDate: "2020-01-01"}, false, nil
}

func (r *readings) Car(context.Context) (domain.Car, error) { return domain.Car{ID: 6}, nil }

func (r *readings) CreateReadingWithKey(context.Context, int64, string, string) (domain.Reading, bool, error) {
	return domain.Reading{ID: 4, OdometerKm: 10, RecordedDate: "2020-01-01"}, false, nil
}

func TestReplayUsesSubmittedDigestAndCurrentCar(t *testing.T) {
	repo := &readings{}
	digest := [32]byte{7}
	result, err := Record(t.Context(), repo, 10, nil, "key", digest)
	if err != nil || result.Created || result.Car.ID != 6 || result.Reading.RecordedDate != "2020-01-01" || repo.date != domain.Today() || repo.digest != digest {
		t.Fatalf("result %+v, repo %+v, error %v", result, repo, err)
	}
	if _, _, err := RecordWithKey(t.Context(), repo, 11, "2020-01-01", "key"); !errors.Is(err, ErrReplayMismatch) {
		t.Fatalf("changed mileage error %v", err)
	}
	if _, _, err := RecordWithKey(t.Context(), repo, 10, "2020-01-02", "key"); !errors.Is(err, ErrReplayMismatch) {
		t.Fatalf("changed date error %v", err)
	}
}
