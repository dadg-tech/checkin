package garage

import (
	"context"
	"errors"
	"slices"
	"strconv"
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

func TestApplyProfilePatchHTTP(t *testing.T) {
	car := domain.Car{Name: "Old", Spec: "Sport", Plate: "AB", VIN: "WBADE632XV1234567", PhotoStyle: domain.Cover}
	if err := ApplyProfilePatch(&car, ProfilePatch{Name: new(" Mini "), Spec: new(""), Plate: new(" AB ")}); err != nil {
		t.Fatal(err)
	}
	if err := domain.ValidateCar(car); err != nil {
		t.Fatal(err)
	}
	if car.Name != "Mini" || car.Spec != "" || car.Plate != " AB " || car.VIN != "WBADE632XV1234567" {
		t.Fatalf("car %+v", car)
	}
}

func TestApplyProfilePatchRequiresNonEmpty(t *testing.T) {
	for _, field := range []string{"name", "spec", "plate", "vin"} {
		t.Run(field, func(t *testing.T) {
			patch := ProfilePatch{RequireNonEmpty: true}
			fields := map[string]**string{"name": &patch.Name, "spec": &patch.Spec, "plate": &patch.Plate, "vin": &patch.VIN}
			*fields[field] = new("  ")
			err := ApplyProfilePatch(&domain.Car{}, patch)
			var invalid *domain.ValidationError
			if !errors.As(err, &invalid) || invalid.Field != field || invalid.Message != "Укажите непустое значение." {
				t.Fatalf("error %v", err)
			}
		})
	}
}

func TestPrepareMCPCarPatchAndMergePassportItems(t *testing.T) {
	patch, items, err := PrepareMCPCarPatch(ProfilePatch{Spec: new(" Touring "), VIN: new(" wbade632xv1234567 ")},
		[]domain.CarPassportItem{{Key: " engine ", Value: " 2.0 "}, {Key: " Color ", Value: " blue "}})
	if err != nil {
		t.Fatal(err)
	}
	if patch.Name != nil || patch.Plate != nil || *patch.Spec != "Touring" || *patch.VIN != "WBADE632XV1234567" {
		t.Fatalf("normalized patch %+v", patch)
	}
	car := domain.Car{Name: "BMW", Plate: "AB", PhotoStyle: domain.Cover}
	if err := ApplyProfilePatch(&car, patch); err != nil {
		t.Fatal(err)
	}
	if car.Name != "BMW" || car.Plate != "AB" || car.Spec != "Touring" || car.VIN != "WBADE632XV1234567" {
		t.Fatalf("car %+v", car)
	}

	passport := domain.CarPassport{Items: []domain.CarPassportItem{{Key: "Engine", Value: "1.6"}, {Key: "Year", Value: "2020"}}}
	if err := MergePassportItems(&passport, items); err != nil {
		t.Fatal(err)
	}
	want := []domain.CarPassportItem{{Key: "Engine", Value: "2.0"}, {Key: "Year", Value: "2020"}, {Key: "Color", Value: "blue"}}
	if !slices.Equal(passport.Items, want) {
		t.Fatalf("items %+v, want %+v", passport.Items, want)
	}
}

func TestMergePassportItemsValidatesCombinedSize(t *testing.T) {
	passport := domain.CarPassport{}
	for i := range 12 {
		passport.Items = append(passport.Items, domain.CarPassportItem{Key: strconv.Itoa(i), Value: "value"})
	}
	err := MergePassportItems(&passport, []domain.CarPassportItem{{Key: "extra", Value: "value"}})
	var invalid *domain.ValidationError
	if !errors.As(err, &invalid) || invalid.Field != "items" {
		t.Fatalf("error %v", err)
	}
}
