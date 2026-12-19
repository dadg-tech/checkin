package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *API) registerClub(mux *http.ServeMux) {
	register(mux, prefix+"/cars/{carId}/bmw-club",
		route{"GET", moduleRoute(a.features.BMW && a.features.Club, a.withCarScope(a.clubReport))},
		route{"PUT", moduleRoute(a.features.BMW && a.features.Club, a.withCarScope(a.joinClub))},
		route{"DELETE", a.clubWithdrawal((*store.CarStore).LeaveBMWClub)})
	register(mux, prefix+"/cars/{carId}/bmw-club/issue-mileage",
		route{"PUT", moduleRoute(a.features.BMW && a.features.Club, a.withCarScope(a.shareIssueMileage))},
		route{"DELETE", a.clubWithdrawal((*store.CarStore).WithdrawClubIssueMileage)})
}

func (a *API) clubReport(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	report, err := scope.repo.BMWClub(r.Context(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, report)
}

func (a *API) joinClub(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	var input store.BMWClubConsent
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).repo.JoinBMWClub(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) shareIssueMileage(w http.ResponseWriter, r *http.Request) {
	var input store.BMWClubMileageConsent
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).repo.ShareClubIssueMileage(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// CarScope checks ownership, including for archived cars. Withdrawing
// consent cannot require a paid subscription or allow a family editor.
func (a *API) clubWithdrawal(withdraw func(*store.CarStore, context.Context) error) http.HandlerFunc {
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
		if err = withdraw(a.store.ForCar(scope), ctx); err != nil {
			handleError(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}
