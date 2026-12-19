package httpapi

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type carRequestKey struct{}

type carRequestScope struct {
	domain.CarScope
	repo *store.CarStore
}

func (a *API) withCarScope(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("carId"), 10, 64)
		if err != nil || id <= 0 {
			handleError(w, r, store.ErrNotFound)
			return
		}
		a.withAuthorizedCar(w, r, domain.CarID(id), carPerm(r), next)
	}
}

func (a *API) withAuthorizedCar(w http.ResponseWriter, r *http.Request, carID domain.CarID, perm store.CarPerm, next http.HandlerFunc) {
	actorID := a.auth.UserID(r.Context())
	if perm != store.PermRead {
		if gate := a.auth.Gate(); gate != nil {
			readScope, err := a.store.AuthorizeCar(r.Context(), actorID, carID, store.PermRead)
			if err != nil {
				handleError(w, r, err)
				return
			}
			if readScope.UserID != readScope.ActorID {
				if err := gate.EnsureFresh(r.Context(), readScope.UserID); err != nil {
					handleError(w, r, err)
					return
				}
			}
		}
	}
	scope, err := a.store.AuthorizeCar(r.Context(), actorID, carID, perm)
	if err != nil {
		handleError(w, r, err)
		return
	}
	ctx := store.WithActor(r.Context(), scope.ActorID)
	ctx = context.WithValue(ctx, carRequestKey{}, carRequestScope{scope, a.store.ForCar(scope)})
	next(w, r.WithContext(ctx))
}

func carPerm(r *http.Request) store.CarPerm {
	if r.Method == http.MethodGet || r.Method == http.MethodHead ||
		(r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/analytics/events")) {
		return store.PermRead
	}
	rest := strings.TrimPrefix(r.URL.Path, prefix+"/cars/")
	_, rest, ok := strings.Cut(rest, "/")
	if !ok {
		return store.PermManage
	}
	rest = "/" + rest
	// Owners can still revoke external access after their subscription ends.
	// The handlers also check ownership, as PermRead includes family editors.
	if r.Method == http.MethodDelete && (rest == "/service-book/share" || rest == "/service-book/transfer" || rest == "/sto-link" ||
		rest == "/inbound-email" ||
		strings.HasPrefix(rest, "/family/members/") || strings.HasPrefix(rest, "/automation-tokens/")) {
		return store.PermRead
	}
	if isRecordPath(r.Method, rest) {
		return store.PermRecord
	}
	return store.PermManage
}

func isRecordPath(method, rest string) bool {
	switch {
	case rest == "/templates" || strings.HasPrefix(rest, "/templates/"):
		return true
	case rest == "/parking" || strings.HasPrefix(rest, "/parking/"):
		return true
	case strings.HasPrefix(rest, "/recall-checks/") && (method == http.MethodPut || method == http.MethodDelete):
		return true
	case method == http.MethodPut && strings.HasPrefix(rest, "/trips/") && strings.HasSuffix(rest, "/split"):
		return true
	case (rest == "/odometer" || rest == "/telemetry") && method == http.MethodPost:
		return true
	case (rest == "/trips" || strings.HasPrefix(rest, "/trips/") && strings.HasSuffix(rest, "/finish")) && method == http.MethodPost:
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

func (a *API) cars(w http.ResponseWriter, r *http.Request) {
	cars, err := a.store.Cars(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Cars []domain.CarOption `json:"cars"`
	}{cars})
}

func (a *API) createCar(w http.ResponseWriter, r *http.Request) {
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

func (a *API) onboarding(w http.ResponseWriter, r *http.Request) {
	var input domain.OnboardingInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).repo.FinishOnboarding(r.Context(), input, domain.Today(), domain.MaxClientToday()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) recordOnboardingEvent(w http.ResponseWriter, r *http.Request) {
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

func (a *API) saveInterfaceTour(w http.ResponseWriter, r *http.Request) {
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

func (a *API) archiveCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := a.store.ArchiveCar(r.Context(), scope.UserID, scope.CarID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) unarchiveCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := a.store.UnarchiveCar(r.Context(), scope.UserID, scope.CarID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) deleteCar(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	a.photoMu.Lock()
	defer a.photoMu.Unlock()
	paths, err := a.store.DeleteCar(r.Context(), scope.UserID, scope.CarID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	for _, name := range paths {
		a.previews.forget(name)
	}
	a.removeUploadFiles(carRequest(r).CarScope, paths)
	w.WriteHeader(http.StatusNoContent)
}
