package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/store"
)

func (a *integrationsAPI) clubPoll(w http.ResponseWriter, r *http.Request) {
	var vote *string
	if r.Method == http.MethodPost {
		var input struct {
			OptionID string `json:"optionId"`
		}
		if !decodeJSON(w, r, &input) {
			return
		}
		vote = &input.OptionID
	}
	poll, err := a.store.ClubPoll(r.Context(), a.auth.UserID(r.Context()), vote)
	if errors.Is(err, store.ErrClubRequired) {
		sendError(w, http.StatusForbidden, "club_required", "Голосование доступно только участникам клуба.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, poll)
}
