package httpapi

import (
	"net/http"

	"checkin/server/internal/store"
)

type retrofitProjectResponse struct {
	store.RetrofitProject
	Expenses []expenseResponse `json:"expenses"`
}

func retrofitProjectJSON(p store.RetrofitProject) retrofitProjectResponse {
	return retrofitProjectResponse{p, expenseListJSON(p.Expenses).Items}
}

func (a *maintenanceAPI) retrofitProjects(w http.ResponseWriter, r *http.Request) {
	projects, err := carRequest(r).maintenance.RetrofitProjects(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	items := make([]retrofitProjectResponse, len(projects))
	for i, p := range projects {
		items[i] = retrofitProjectJSON(p)
	}
	sendJSON(w, http.StatusOK, itemList[retrofitProjectResponse]{items})
}

func (a *maintenanceAPI) createRetrofitProject(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input store.RetrofitProjectInput
	if !ok || !decodeJSON(w, r, &input, "budgetKopecks") {
		return
	}
	project, created, err := carRequest(r).maintenance.CreateRetrofitProject(r.Context(), input, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), retrofitProjectJSON(project))
}

func (a *maintenanceAPI) updateRetrofitProject(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		store.RetrofitProjectInput
		Version int64 `json:"version"`
	}
	if !ok || !decodeJSON(w, r, &input, "budgetKopecks") {
		return
	}
	project, err := carRequest(r).maintenance.UpdateRetrofitProject(r.Context(), id, input.RetrofitProjectInput, input.Version)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, retrofitProjectJSON(project))
}

func (a *maintenanceAPI) deleteRetrofitProject(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).maintenance.DeleteRetrofitProject(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
