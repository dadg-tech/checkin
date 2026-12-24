package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/store"
)

func (a *integrationsAPI) clubServices(w http.ResponseWriter, r *http.Request) {
	var review *store.ServiceReview
	if r.Method == http.MethodPut {
		review = new(store.ServiceReview)
		if !decodeJSON(w, r, review) {
			return
		}
	}
	items, err := a.store.ClubServices(r.Context(), a.auth.UserID(r.Context()), a.directory, r.PathValue("serviceId"), review)
	if errors.Is(err, store.ErrClubRequired) {
		sendError(w, http.StatusForbidden, "club_required", "Карта СТО доступна только участникам клуба.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Cache-Control", "private, no-store")
	sendJSON(w, http.StatusOK, itemList[store.RatedService]{Items: items})
}
