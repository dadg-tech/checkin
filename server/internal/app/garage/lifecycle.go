// Package garage coordinates changes to an owner's cars.
package garage

import (
	"context"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

var ErrCarLimit = errors.New("active car limit reached")

// CheckActivation requires the owner snapshot locked by the create or restore transaction.
func CheckActivation(owner domain.User) error {
	if !owner.AllowsCarCount(owner.ActiveCarCount + 1) {
		return ErrCarLimit
	}
	return nil
}

func PrepareCar(input domain.CarSetup) (domain.CarSetup, error) {
	if err := input.Normalize(); err != nil {
		return domain.CarSetup{}, err
	}
	return input, input.Validate()
}

type CarWriter func(context.Context, domain.UserID, domain.CarSetup) (domain.CarOption, error)

func CreateCar(ctx context.Context, owner domain.UserID, input domain.CarSetup, write CarWriter) (domain.CarOption, error) {
	car, err := PrepareCar(input)
	if err != nil {
		return domain.CarOption{}, err
	}
	return write(ctx, owner, car)
}

type ArchiveStore interface {
	ArchiveCar(context.Context, domain.UserID, domain.CarID) error
	UnarchiveCar(context.Context, domain.UserID, domain.CarID) error
}

// SetArchived uses the authorized owner. The writer checks quotas and revokes
// inbound email in the same transaction as the corresponding state change.
func SetArchived(ctx context.Context, repo ArchiveStore, owner domain.UserID, id domain.CarID, archived bool) error {
	if archived {
		return repo.ArchiveCar(ctx, owner, id)
	}
	return repo.UnarchiveCar(ctx, owner, id)
}

type DeleteWriter func(context.Context, domain.UserID, domain.CarID) ([]string, error)
type RemoveUploads func(domain.CarScope, func() ([]string, error)) error

// DeleteCar keeps the database deletion inside the media lock. Paths are
// available for cleanup only after the writer commits.
func DeleteCar(ctx context.Context, scope domain.CarScope, write DeleteWriter, cleanup RemoveUploads) error {
	return cleanup(scope, func() ([]string, error) {
		return write(ctx, scope.UserID, scope.CarID)
	})
}

type ProfilePatch struct {
	Name, Spec, Plate    *string
	PhotoFocalY          *int64
	PhotoStyle           *domain.PhotoStyle
	CoverCatalogID       *string // nil preserves the cover, empty clears it
	StudioLights         *[]domain.StudioLight
	Powertrain           *domain.Powertrain
	BatteryCapacityKwh   *float64 // nil preserves unless ClearBatteryCapacity
	ClearBatteryCapacity bool
}

type ProfileWriter interface {
	UpdateCarWithLights(context.Context, *string, *[]domain.StudioLight, func(*domain.Car) error) (domain.Car, error)
}

func UpdateCar(ctx context.Context, repo ProfileWriter, patch ProfilePatch) (domain.Car, error) {
	if patch.CoverCatalogID != nil {
		patch.CoverCatalogID = new(strings.TrimSpace(*patch.CoverCatalogID))
	}
	return repo.UpdateCarWithLights(ctx, patch.CoverCatalogID, patch.StudioLights, func(car *domain.Car) error {
		if patch.Name != nil {
			car.Name = strings.TrimSpace(*patch.Name)
		}
		if patch.Spec != nil {
			car.Spec = *patch.Spec
		}
		if patch.Plate != nil {
			car.Plate = *patch.Plate
		}
		if patch.PhotoFocalY != nil {
			car.PhotoFocalY = *patch.PhotoFocalY
		}
		if patch.PhotoStyle != nil {
			car.PhotoStyle = *patch.PhotoStyle
		}
		if patch.Powertrain != nil {
			powertrain, err := domain.NormalizePowertrain(*patch.Powertrain)
			if err != nil {
				return err
			}
			car.Powertrain = powertrain
		}
		if patch.ClearBatteryCapacity {
			car.BatteryCapacityKwh = nil
		}
		if patch.BatteryCapacityKwh != nil {
			car.BatteryCapacityKwh = patch.BatteryCapacityKwh
		}
		return domain.ValidateCar(*car)
	})
}
