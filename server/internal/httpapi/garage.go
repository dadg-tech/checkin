package httpapi

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"time"

	"checkin/server/internal/app/garage"
	"checkin/server/internal/domain"
)

type carRequestKey struct{}

type carRequestScope struct {
	domain.CarScope
	vehicle             carVehicleRepo
	family              familyCarRepo
	garage              garageCarRepo
	finance             financeCarRepo
	maintenanceSchedule maintenanceScheduleRepo
	workOrders          workOrderRepo
	partsWarranty       partsWarrantyRepo
	issuesInspections   issuesInspectionsRepo
	policiesIncidents   policiesIncidentsRepo
	tires               tiresRepo
	templatesReminders  templatesRemindersRepo
	aiCar               aiCarRepo
	wrapped             wrappedCarRepo
	sharing             sharingCarRepo
	integrations        integrationsCarRepo
	mobileRecords       mobileRecordsRepo
	savedPlaces         savedPlacesRepo
}

func newCarRequestScope(scope domain.CarScope, repo carRepositories) carRequestScope {
	return carRequestScope{
		CarScope:            scope,
		vehicle:             repo,
		family:              repo,
		garage:              repo,
		finance:             repo,
		maintenanceSchedule: repo,
		workOrders:          repo,
		partsWarranty:       repo,
		issuesInspections:   repo,
		policiesIncidents:   repo,
		tires:               repo,
		templatesReminders:  repo,
		aiCar:               repo,
		wrapped:             repo,
		sharing:             repo,
		integrations:        repo,
		mobileRecords:       repo,
		savedPlaces:         repo,
	}
}

func carRequest(r *http.Request) carRequestScope {
	return r.Context().Value(carRequestKey{}).(carRequestScope)
}

func carURL(carID domain.CarID) string {
	return prefix + "/cars/" + strconv.FormatInt(int64(carID), 10)
}

func carUploadPath(scope domain.CarScope, name string) string {
	return filepath.ToSlash(filepath.Join(fmt.Sprintf("users/%d/cars/%d", scope.UserID, scope.CarID), name))
}

func (a *garageAPI) cars(w http.ResponseWriter, r *http.Request) {
	cars, err := a.store.Cars(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Cars []domain.CarOption `json:"cars"`
	}{cars})
}

func (a *garageAPI) createCar(w http.ResponseWriter, r *http.Request) {
	var input domain.CarSetup
	if !decodeJSON(w, r, &input) {
		return
	}
	car, err := a.store.CreateCarWithDetails(r.Context(), a.auth.UserID(r.Context()), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Location", carURL(car.ID))
	sendJSON(w, http.StatusCreated, struct {
		Car domain.CarOption `json:"car"`
	}{car})
}

func (a *garageAPI) onboarding(w http.ResponseWriter, r *http.Request) {
	var input domain.OnboardingInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).garage.FinishOnboarding(r.Context(), input, domain.Today(), domain.MaxClientToday()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) recordOnboardingEvent(w http.ResponseWriter, r *http.Request) {
	var input domain.OnboardingEventInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.store.RecordOnboardingEvent(r.Context(), a.auth.UserID(r.Context()), input, time.Now()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) saveInterfaceTour(w http.ResponseWriter, r *http.Request) {
	var input domain.InterfaceTourInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.store.SetInterfaceTourVersion(r.Context(), a.auth.UserID(r.Context()), input.Version); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) archiveCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := garage.SetArchived(r.Context(), a.store, scope.UserID, scope.CarID, true); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) unarchiveCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := garage.SetArchived(r.Context(), a.store, scope.UserID, scope.CarID, false); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) deleteCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	err := garage.DeleteCar(r.Context(), scope.CarScope, a.store.DeleteCar, a.media.applyCarDeletion)
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
