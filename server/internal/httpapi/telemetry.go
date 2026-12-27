package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *garageAPI) ingestCarTelemetry(w http.ResponseWriter, r *http.Request) {
	var event domain.TelemetryEvent
	if decodeJSON(w, r, &event) {
		saveTelemetry(w, r, event)
	}
}

func (a *garageAPI) ingestTelemetry(w http.ResponseWriter, r *http.Request) {
	var input struct {
		domain.TelemetryEvent
		CarID domain.CarID `json:"carId"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.CarID <= 0 {
		handleError(w, r, &domain.ValidationError{Field: "carId", Message: "Укажите машину."})
		return
	}
	a.withAuthorizedCar(w, r, input.CarID, store.PermRecord, func(w http.ResponseWriter, r *http.Request) {
		saveTelemetry(w, r, input.TelemetryEvent)
	})
}

func saveTelemetry(w http.ResponseWriter, r *http.Request, event domain.TelemetryEvent) {
	stored, created, err := carRequest(r).garage.IngestTelemetry(r.Context(), event)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), stored)
}

func (a *garageAPI) latestTelemetry(w http.ResponseWriter, r *http.Request) {
	event, err := a.store.LatestTelemetry(r.Context(), carRequest(r).CarScope, r.URL.Query().Get("source") == string(domain.TelemetryHomeAssistant))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, event)
}
