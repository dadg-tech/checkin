package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *API) carCheatSheet(w http.ResponseWriter, r *http.Request) {
	sheet, err := carRequest(r).repo.CarCheatSheet(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, sheet)
}

func (a *API) updateCarCheatSheet(w http.ResponseWriter, r *http.Request) {
	var input domain.CarCheatSheet
	if !decodeJSON(w, r, &input) {
		return
	}
	saved, err := carRequest(r).repo.SaveCarCheatSheet(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, saved)
}
