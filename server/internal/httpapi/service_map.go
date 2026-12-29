package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *maintenanceAPI) serviceMap(w http.ResponseWriter, r *http.Request) {
	data, err := carRequest(r).maintenanceSchedule.ServiceMap(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		UnavailablePaymentIDs []int64                `json:"unavailablePaymentIds,omitempty"`
		Assignments           []store.ZoneAssignment `json:"assignments"`
		Logs                  []store.ServiceMapLog  `json:"logs"`
		Expenses              []expenseResponse      `json:"expenses"`
	}{data.UnavailablePaymentIDs, data.Assignments, data.Logs, expenseListJSON(data.Expenses).Items})
}

func (a *maintenanceAPI) setServiceZones(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input struct {
		Zones []domain.ServiceZone `json:"zones"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).maintenanceSchedule.SetServiceZones(r.Context(), r.PathValue("target"), id, input.Zones); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
