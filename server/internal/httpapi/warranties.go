package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *API) warranties(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.Warranties(r.Context(), domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Warranty]{items})
}

func (a *API) saveWarranty(w http.ResponseWriter, r *http.Request) {
	var input domain.WarrantyInput
	if !decodeJSON(w, r, &input, "startKm", "distanceKm") {
		return
	}
	if err := carRequest(r).repo.SaveWarranty(r.Context(), r.PathValue("id"), input, domain.MaxClientToday()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) deleteWarranty(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).repo.DeleteWarranty(r.Context(), r.PathValue("id")); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
