package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/pilot"
	"checkin/server/internal/store"
)

func (a *integrationsAPI) pilotBoard(w http.ResponseWriter, r *http.Request) {
	requests, err := carRequest(r).integrations.Pilot(a.partners).Requests(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	ready, err := a.store.AvailablePartners(r.Context(), a.partners)
	if err != nil {
		handleError(w, r, err)
		return
	}
	board := pilot.Board{Partners: ready, Requests: requests}
	if a.washDay != nil {
		board.WashDay = a.washDay()
	}
	sendJSON(w, http.StatusOK, board)
}

func (a *integrationsAPI) createPilot(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	var d pilot.Draft
	if !decodeJSON(w, r, &d) {
		return
	}
	result, created, err := carRequest(r).integrations.Pilot(a.partners).Create(r.Context(), d, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), result)
}

func (a *integrationsAPI) pilotAction(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	action := r.PathValue("action")
	var choice pilot.Option
	var confirmation pilot.Confirm
	repo := carRequest(r).integrations
	switch action {
	case "book":
		if !decodeJSON(w, r, &choice) {
			return
		}
	case "agree":
		var input struct {
			Revision *pilot.Revision `json:"revision"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		confirmation.Revision = input.Revision
	case "confirm", "reject":
		if !decodeJSON(w, r, &confirmation, "odometerKm") {
			return
		}
	case "cancel":
		if !decodeJSON(w, r, &struct{}{}) {
			return
		}
	default:
		handleError(w, r, store.ErrNotFound)
		return
	}
	result, err := repo.Pilot(a.partners).Action(r.Context(), id, action, choice, confirmation)
	if errors.Is(err, store.ErrServicePaymentsChanged) {
		sendError(w, http.StatusConflict, "service_payments_changed", "Платежи за этот день изменились. Проверьте совпадения ещё раз.", "payments")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, 200, result)
}
