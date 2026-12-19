package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *API) estimates(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.Estimates(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.AgreedEstimate]{items})
}

func (a *API) saveEstimate(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input struct {
		store.SaveEstimateInput
		AIMetricID int64 `json:"aiMetricId"`
	}
	if !ok || !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 128<<10), &input) {
		return
	}
	item, created, err := carRequest(r).repo.SaveEstimate(r.Context(), input.SaveEstimateInput, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created {
		a.ai.Confirm(r.Context(), input.AIMetricID, aiScope(r))
	}
	sendJSON(w, creationStatus(created), item)
}

func (a *API) commitWorkOrder(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input struct {
		store.WorkOrderInput
		AIMetricID int64 `json:"aiMetricId"`
	}
	// Allow the original document text alongside the reviewed works and parts.
	if !ok || !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 512<<10), &input, "odometerKm", "estimateId") {
		return
	}
	result, created, err := carRequest(r).repo.CommitWorkOrder(r.Context(), input.WorkOrderInput, key, domain.MaxClientToday())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created {
		a.ai.Confirm(r.Context(), input.AIMetricID, aiScope(r))
	}
	sendJSON(w, creationStatus(created), result)
}

func (a *API) workOrder(w http.ResponseWriter, r *http.Request) {
	id, ok := expenseID(w, r)
	if !ok {
		return
	}
	record, err := carRequest(r).repo.WorkOrder(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, record)
}
