package httpapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func wrappedYear(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := r.PathValue("year")
	year, err := strconv.Atoi(raw)
	if err != nil || len(raw) != 4 || year < 2000 || year > 9999 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите год с 2000 по 9999.", "year")
		return 0, false
	}
	return year, true
}

func (a *sharingAPI) annualWrapped(w http.ResponseWriter, r *http.Request) {
	year, ok := wrappedYear(w, r)
	if !ok {
		return
	}
	input, err := carRequest(r).wrapped.AnnualWrappedInput(r.Context(), year)
	if err != nil {
		handleError(w, r, err)
		return
	}
	report := domain.BuildAnnualWrapped(input, domain.AnnualWrappedOptions{IncludeAmounts: true})
	sendJSON(w, http.StatusOK, report)
}

func (a *sharingAPI) shareAnnualWrapped(w http.ResponseWriter, r *http.Request) {
	year, ok := wrappedYear(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	var request struct {
		IncludeAmounts bool `json:"includeAmounts"`
	}
	if r.ContentLength != 0 && !decodeJSON(w, r, &request) {
		return
	}
	input, err := scope.wrapped.AnnualWrappedInput(r.Context(), year)
	if err != nil {
		handleError(w, r, err)
		return
	}
	report := domain.BuildAnnualWrapped(input, domain.AnnualWrappedOptions{
		Shareable: true, IncludeAmounts: request.IncludeAmounts,
	})
	payload, err := json.Marshal(report)
	if err != nil {
		internalError(w, r, err)
		return
	}
	token, err := scope.wrapped.ShareAnnualWrapped(r.Context(), year, payload, request.IncludeAmounts)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Token          string                     `json:"token"`
		Path           string                     `json:"path"`
		IncludeAmounts bool                       `json:"includeAmounts"`
		Card           domain.AnnualWrappedReport `json:"card"`
	}{
		Token: token, Path: prefix + "/wrapped/" + token,
		IncludeAmounts: request.IncludeAmounts, Card: report,
	})
}

func (a *sharingAPI) publicAnnualWrapped(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	card, err := a.store.AnnualWrappedByToken(r.Context(), r.PathValue("token"))
	if errors.Is(err, store.ErrNotFound) {
		sendError(w, http.StatusNotFound, "wrapped_not_found", "Открытка недоступна. Проверьте ссылку или запросите новую у владельца.", "")
		return
	}
	if err != nil {
		internalError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, card)
}
