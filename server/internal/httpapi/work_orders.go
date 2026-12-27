package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *maintenanceAPI) estimates(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).maintenance.Estimates(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.AgreedEstimate]{items})
}

func (a *maintenanceAPI) saveEstimate(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input struct {
		store.SaveEstimateInput
		AIMetricID int64 `json:"aiMetricId"`
	}
	if !ok || !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 128<<10), &input) {
		return
	}
	item, created, err := carRequest(r).maintenance.SaveEstimate(r.Context(), input.SaveEstimateInput, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created {
		a.ai.Confirm(r.Context(), input.AIMetricID, aiScope(r))
	}
	sendJSON(w, creationStatus(created), item)
}

func (a *maintenanceAPI) commitWorkOrder(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input struct {
		store.WorkOrderInput
		AIMetricID int64 `json:"aiMetricId"`
	}
	// Allow the original document text alongside the reviewed works and parts.
	if !ok || !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 512<<10), &input, "odometerKm", "estimateId") {
		return
	}
	result, created, err := carRequest(r).maintenance.CommitWorkOrder(r.Context(), input.WorkOrderInput, key, domain.MaxClientToday())
	if errors.Is(err, store.ErrServicePaymentsChanged) {
		sendError(w, http.StatusConflict, "service_payments_changed", "Платежи за этот день изменились. Проверьте совпадения ещё раз.", "newPayment")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created {
		a.ai.Confirm(r.Context(), input.AIMetricID, aiScope(r))
	}
	sendJSON(w, creationStatus(created), result)
}

func (a *maintenanceAPI) workOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := expenseID(w, r)
	if !ok {
		return
	}
	record, err := carRequest(r).maintenance.WorkOrder(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, record)
}
