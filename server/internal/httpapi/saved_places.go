package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

const maxSavedPlacesBodyBytes = 4 << 20

func (a *garageAPI) savedPlaces(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	response, err := carRequest(r).savedPlaces.SavedPlaces(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) savedPlaceHistory(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	history, err := carRequest(r).savedPlaces.SavedPlaceHistory(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Expenses    []expenseResponse   `json:"expenses"`
		ServiceLogs []domain.ServiceLog `json:"serviceLogs"`
	}{expenseListJSON(history.Expenses).Items, history.ServiceLogs})
}

func (a *garageAPI) saveSavedPlaces(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Places     *[]domain.SavedPlace `json:"places"`
		BasePlaces *[]domain.SavedPlace `json:"basePlaces"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, maxSavedPlacesBodyBytes), &input) {
		return
	}
	if input.Places == nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Передайте список сохранённых мест.", "places")
		return
	}
	base := []domain.SavedPlace(nil)
	if input.BasePlaces != nil {
		base = *input.BasePlaces
	}
	response, err := carRequest(r).savedPlaces.SaveSavedPlaces(r.Context(), *input.Places, base, input.BasePlaces != nil)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}
