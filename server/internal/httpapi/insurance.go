package httpapi

import (
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *maintenanceAPI) insurancePolicies(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).policiesIncidents.InsurancePolicies(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.InsurancePolicy]{Items: items})
}

func (a *maintenanceAPI) createInsurancePolicy(w http.ResponseWriter, r *http.Request) {
	var input domain.InsurancePolicyInput
	if !decodeJSON(w, r, &input, "premiumKopecks") {
		return
	}
	policy, err := carRequest(r).policiesIncidents.CreateInsurancePolicy(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, policy)
}

func (a *maintenanceAPI) updateInsurancePolicy(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	var input domain.InsurancePolicyInput
	if !decodeJSON(w, r, &input, "premiumKopecks") {
		return
	}
	policy, err := carRequest(r).policiesIncidents.UpdateInsurancePolicy(r.Context(), id, input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, policy)
}
