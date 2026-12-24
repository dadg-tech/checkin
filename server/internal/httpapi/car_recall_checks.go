package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *garageAPI) recallChecks(w http.ResponseWriter, r *http.Request) {
	checks, err := carRequest(r).garage.RecallChecks(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Items []domain.CarRecallCheck `json:"items"`
	}{checks})
}

func (a *garageAPI) saveRecallCheck(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Status domain.RecallCheckStatus `json:"status"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	check, err := carRequest(r).garage.SaveRecallCheck(r.Context(), r.PathValue("campaignId"), input.Status)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, check)
}

func (a *garageAPI) deleteRecallCheck(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).garage.DeleteRecallCheck(r.Context(), r.PathValue("campaignId")); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
