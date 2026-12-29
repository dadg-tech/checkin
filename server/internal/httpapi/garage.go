package httpapi

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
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

func isRecordPath(method, rest string) bool {
	switch {
	case method == http.MethodPost && (rest == "/mobile-records/notes" || rest == "/mobile-records/events/read"):
		return true
	case method == http.MethodPut && rest == "/mobile-records/expiry/license":
		return true
	case rest == "/templates" || strings.HasPrefix(rest, "/templates/"):
		return true
	case rest == "/parking" || strings.HasPrefix(rest, "/parking/"):
		return true
	case strings.HasPrefix(rest, "/recall-checks/") && (method == http.MethodPut || method == http.MethodDelete):
		return true
	case method == http.MethodPut && strings.HasPrefix(rest, "/trips/") && strings.HasSuffix(rest, "/split"):
		return true
	case method == http.MethodPatch && strings.HasPrefix(rest, "/trips/"):
		return true
	case (rest == "/odometer" || rest == "/telemetry") && method == http.MethodPost:
		return true
	case (rest == "/trips" || rest == "/trips/auto-start" || rest == "/trips/auto-finish" ||
		strings.HasPrefix(rest, "/trips/") && strings.HasSuffix(rest, "/finish")) && method == http.MethodPost:
		return true
	case rest == "/expenses" && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/expenses/") && !strings.Contains(rest, "/csv/") && (method == http.MethodPatch || method == http.MethodDelete):
		return true
	case rest == "/maintenance" && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/maintenance/") && method != http.MethodGet:
		return true
	case rest == "/workshops" && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/workshops/") && (method == http.MethodPatch || method == http.MethodDelete):
		return true
	case rest == "/issues" && method == http.MethodPost:
		return true
	case rest == "/retrofit-projects" && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/retrofit-projects/") && (method == http.MethodPut || method == http.MethodDelete):
		return true
	case strings.HasPrefix(rest, "/issues/") && method != http.MethodGet:
		return true
	case rest == "/service-logs" && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/service-logs/") && method == http.MethodDelete:
		return true
	case (rest == "/estimates/recognize" || rest == "/estimates" || rest == "/work-orders") && method == http.MethodPost:
		return true
	case strings.HasPrefix(rest, "/receipts/") && method == http.MethodPost:
		return true
	case method == http.MethodPost && (rest == "/symptoms/draft-ai" || rest == "/symptoms/workshop-brief-ai" ||
		rest == "/bank-imports/categorize-ai" || rest == "/service-book/sale-listing-ai" ||
		rest == "/odometer/recognize-vision" || rest == "/estimates/recognize-vision" ||
		rest == "/analytics/repair-vs-sell-ai" || rest == "/parts-plan/compare-ai"):
		// The feature handlers check the actor's club tier and any owner requirement.
		return true
	case rest == "/voice/parse" && method == http.MethodPost:
		return true
	default:
		return false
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
