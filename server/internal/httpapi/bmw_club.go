package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// clubWithdrawalRepo is the narrow port used to withdraw BMW club consent.
type clubWithdrawalRepo interface {
	LeaveBMWClub(ctx context.Context) error
	WithdrawClubIssueMileage(ctx context.Context) error
}

func (a *integrationsAPI) registerClub(mux *http.ServeMux) {
	register(mux, prefix+"/cars/{carId}/bmw-club",
		route{"GET", moduleRoute(a.features.BMW && a.features.Club, a.withCarPerm(store.PermRead, a.clubReport))},
		route{"PUT", moduleRoute(a.features.BMW && a.features.Club, a.withCarPerm(store.PermManage, a.joinClub))},
		route{"DELETE", a.clubWithdrawal(clubWithdrawalRepo.LeaveBMWClub)})
	register(mux, prefix+"/cars/{carId}/bmw-club/issue-mileage",
		route{"PUT", moduleRoute(a.features.BMW && a.features.Club, a.withCarPerm(store.PermManage, a.shareIssueMileage))},
		route{"DELETE", a.clubWithdrawal(clubWithdrawalRepo.WithdrawClubIssueMileage)})
}

func (a *integrationsAPI) clubReport(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	report, err := scope.integrations.BMWClub(r.Context(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, report)
}

func (a *integrationsAPI) joinClub(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	var input store.BMWClubConsent
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).integrations.JoinBMWClub(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *integrationsAPI) shareIssueMileage(w http.ResponseWriter, r *http.Request) {
	var input store.BMWClubMileageConsent
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).integrations.ShareClubIssueMileage(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// CarScope checks ownership, including for archived cars. Withdrawing
// consent cannot require a paid subscription or allow a family editor.
func (a *integrationsAPI) clubWithdrawal(withdraw func(clubWithdrawalRepo, context.Context) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("carId"), 10, 64)
		if err != nil || id <= 0 {
			handleError(w, r, store.ErrNotFound)
			return
		}
		ctx := r.Context()
		scope, err := a.store.CarScope(ctx, a.auth.UserID(ctx), domain.CarID(id))
		if err != nil {
			handleError(w, r, err)
			return
		}
		if err = withdraw(a.forCar(scope), ctx); err != nil {
			handleError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
