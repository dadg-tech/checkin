package httpapi

import (
	"net/http"
	"time"

	"checkin/server/internal/store"
)

func (a *integrationsAPI) benchmarkReport(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	report, err := scope.integrations.Benchmarks(r.Context(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, report)
}

func (a *integrationsAPI) joinBenchmarks(w http.ResponseWriter, r *http.Request) {
	var input store.BenchmarkConsent
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := carRequest(r).integrations.JoinBenchmarks(r.Context(), input); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *integrationsAPI) leaveBenchmarks(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).integrations.LeaveBenchmarks(r.Context()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
