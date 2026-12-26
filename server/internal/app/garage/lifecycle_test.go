package garage

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestCreateCarNormalizesBeforeWriting(t *testing.T) {
	writes := 0
	write := func(_ context.Context, owner domain.UserID, car domain.CarSetup) (domain.CarOption, error) {
		writes++
		if owner != 12 || car.Name != "Mini" || car.Plate == nil || *car.Plate != "AB" {
			t.Fatalf("owner %d, car %+v", owner, car)
		}
		return domain.CarOption{ID: 31}, nil
	}
	input := domain.CarSetup{CarProfileInput: domain.CarProfileInput{Name: " Mini "}, Plate: new(" AB ")}
	car, err := CreateCar(t.Context(), 12, input, write)
	if err != nil || car.ID != 31 {
		t.Fatalf("car %+v, error %v", car, err)
	}
	input.Name = " "
	if _, err := CreateCar(t.Context(), 12, input, write); err == nil || writes != 1 {
		t.Fatalf("writes %d, error %v", writes, err)
	}
}

func TestDeleteCarRunsUnderMediaLock(t *testing.T) {
	scope := domain.CarScope{UserID: 3, CarID: 5}
	locked := false
	failure := errors.New("commit failed")
	write := func(_ context.Context, owner domain.UserID, id domain.CarID) ([]string, error) {
		if !locked || owner != 3 || id != 5 {
			t.Fatal("deletion outside locked owner scope")
		}
		return nil, failure
	}
	cleanup := func(got domain.CarScope, remove func() ([]string, error)) error {
		if got != scope {
			t.Fatalf("scope %+v", got)
		}
		locked = true
		_, err := remove()
		locked = false
		return err
	}
	if err := DeleteCar(t.Context(), scope, write, cleanup); !errors.Is(err, failure) {
		t.Fatalf("error %v", err)
	}
}
