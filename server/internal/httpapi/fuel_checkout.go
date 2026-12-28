package httpapi

import (
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/pilot"
)

func (a *integrationsAPI) fuelCheckoutGuard(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if a.fuelCheckout == nil {
			sendError(w, http.StatusServiceUnavailable, "fuel_checkout_disabled", "Оплата топлива через партнёра отключена.", "")
			return
		}
		next(w, r)
	}
}

func (a *integrationsAPI) fuelCheckoutInit(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	var input pilot.FuelCheckoutInit
	if !decodeJSON(w, r, &input) {
		return
	}
	order, created, err := carRequest(r).integrations.Pilot(a.partners).InitFuelCheckout(r.Context(), a.fuelCheckout, input, key, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), order)
}

func (a *integrationsAPI) fuelCheckoutOrders(w http.ResponseWriter, r *http.Request) {
	orders, err := carRequest(r).integrations.Pilot(a.partners).FuelCheckoutOrders(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[pilot.FuelCheckoutOrder]{orders})
}

func (a *integrationsAPI) fuelCheckoutReconcile(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input struct {
		Status       string `json:"status"`
		SettledMinor int64  `json:"settledMinor"`
		VolumeML     int64  `json:"volumeMl"`
		OFDFiscalKey string `json:"ofdFiscalKey"`
	}
	if r.ContentLength != 0 {
		if !decodeJSON(w, r, &input) {
			return
		}
	}
	var observation *pilot.FuelCheckoutObservation
	if strings.TrimSpace(input.Status) != "" {
		observation = &pilot.FuelCheckoutObservation{
			Status:       input.Status,
			SettledMinor: input.SettledMinor,
			VolumeML:     input.VolumeML,
			OFDFiscalKey: input.OFDFiscalKey,
		}
	}
	order, err := carRequest(r).integrations.Pilot(a.partners).ReconcileFuelCheckout(r.Context(), a.fuelCheckout, id, observation, time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, order)
}
