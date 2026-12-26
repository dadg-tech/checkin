package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *maintenanceAPI) tires(w http.ResponseWriter, r *http.Request) {
	tires, err := carRequest(r).maintenance.Tires(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, tires)
}

func (a *maintenanceAPI) updateTireSet(w http.ResponseWriter, r *http.Request) {
	season := domain.TireSeason(r.PathValue("season"))
	if !season.Valid() {
		sendError(w, http.StatusNotFound, "not_found", "Комплект шин не найден.", "season")
		return
	}
	var details domain.TireSetDetails
	if !decodeJSON(w, r, &details, "purchaseDate", "purchaseExpenseId", "lifespanKm") {
		return
	}
	if err := details.Validate(); err != nil {
		handleError(w, r, err)
		return
	}
	if err := carRequest(r).maintenance.UpdateTireSet(r.Context(), season, details); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) saveTireChangeover(w http.ResponseWriter, r *http.Request) {
	var id int64
	if r.Method == http.MethodPut {
		var ok bool
		id, ok = recordID(w, r)
		if !ok {
			return
		}
	}
	var change domain.TireChangeoverInput
	if !decodeJSON(w, r, &change) {
		return
	}
	if err := change.Validate(); err != nil {
		handleError(w, r, err)
		return
	}
	if err := carRequest(r).maintenance.SaveTireChangeover(r.Context(), id, change); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
