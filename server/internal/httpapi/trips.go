package httpapi

import (
	"net/http"

	"checkin/server/internal/store"
)

func (a *garageAPI) trips(w http.ResponseWriter, r *http.Request) {
	active := r.URL.Query().Get("active")
	if active != "" && active != "1" {
		sendError(w, http.StatusBadRequest, "validation_error", "Для текущей поездки укажите active=1.", "active")
		return
	}
	items, err := carRequest(r).garage.Trips(r.Context(), active == "1")
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.Trip]{items})
}

func (a *garageAPI) tripExpenses(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	items, err := carRequest(r).garage.TripExpenses(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, expenseListJSON(items))
}

func (a *garageAPI) startTrip(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input store.StartTripInput
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	trip, created, err := carRequest(r).garage.StartTrip(r.Context(), input, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), trip)
}

func (a *garageAPI) finishTrip(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		OdometerKm       int64 `json:"odometerKm"`
		UTCOffsetMinutes *int  `json:"utcOffsetMinutes"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	trip, err := carRequest(r).garage.FinishTrip(r.Context(), id, input.OdometerKm, input.UTCOffsetMinutes)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, trip)
}

func (a *garageAPI) tripSplit(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input *store.TripSplitInput
	if r.Method == http.MethodPut {
		input = &store.TripSplitInput{}
		if !decodeJSON(w, r, input) {
			return
		}
	}
	report, err := carRequest(r).garage.TripSplit(r.Context(), id, input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, report)
}
