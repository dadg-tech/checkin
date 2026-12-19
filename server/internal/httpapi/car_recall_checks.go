package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *API) recallChecks(w http.ResponseWriter, r *http.Request) {
	checks, err := carRequest(r).repo.RecallChecks(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Items []domain.CarRecallCheck `json:"items"`
	}{checks})
}

func (a *API) saveRecallCheck(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Status domain.RecallCheckStatus `json:"status"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	check, err := carRequest(r).repo.SaveRecallCheck(r.Context(), r.PathValue("campaignId"), input.Status)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, check)
}

func (a *API) deleteRecallCheck(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).repo.DeleteRecallCheck(r.Context(), r.PathValue("campaignId")); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
