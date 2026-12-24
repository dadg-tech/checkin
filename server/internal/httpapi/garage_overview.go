package httpapi

import (
	"net/http"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *garageAPI) garageOverview(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	query := store.GarageOverviewQuery{
		Month:      strings.TrimSpace(q.Get("month")),
		RoleFilter: domain.GarageRoleFilter(strings.TrimSpace(q.Get("role"))),
		CohortMode: domain.GarageCohortMode(strings.TrimSpace(q.Get("cohort"))),
	}
	overview, err := a.store.GarageOverview(r.Context(), a.auth.UserID(r.Context()), query)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, overview)
}
