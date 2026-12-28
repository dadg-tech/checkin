package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *garageAPI) ingestCarTelemetry(w http.ResponseWriter, r *http.Request) {
	var event domain.TelemetryEvent
	if decodeJSON(w, r, &event) {
		saveTelemetry(w, r, event)
	}
}

func (a *garageAPI) ingestTelemetry(w http.ResponseWriter, r *http.Request) {
	var input struct {
		domain.TelemetryEvent
		CarID domain.CarID `json:"carId"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.CarID <= 0 {
		handleError(w, r, &domain.ValidationError{Field: "carId", Message: "Укажите машину."})
		return
	}
	a.withAuthorizedCar(w, r, input.CarID, store.PermRecord, func(w http.ResponseWriter, r *http.Request) {
		saveTelemetry(w, r, input.TelemetryEvent)
	})
}

func saveTelemetry(w http.ResponseWriter, r *http.Request, event domain.TelemetryEvent) {
	stored, created, err := carRequest(r).garage.IngestTelemetry(r.Context(), event)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), stored)
}

func (a *garageAPI) latestTelemetry(w http.ResponseWriter, r *http.Request) {
	event, err := a.store.LatestTelemetry(r.Context(), carRequest(r).CarScope, r.URL.Query().Get("source") == string(domain.TelemetryHomeAssistant))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, event)
}

type telemetryDraftStore interface {
	DTCDrafts(ctx context.Context) ([]domain.DTCDraft, error)
	PromoteDTCDraft(ctx context.Context, id int64) (domain.DTCDraft, domain.Symptom, bool, error)
	DismissDTCDraft(ctx context.Context, id int64) (domain.DTCDraft, bool, error)
}

func telemetryDraftRepo(r *http.Request) (telemetryDraftStore, bool) {
	repo, ok := any(carRequest(r).garage).(telemetryDraftStore)
	return repo, ok
}

func pathID(r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	return id, err == nil && id > 0
}

// withExplicitCarPerm authorizes a car route with an explicit permission so
// record-level actions outside isRecordPath keep family-editor access.
func (a *API) withExplicitCarPerm(perm store.CarPerm, handler http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("carId"), 10, 64)
		if err != nil || id <= 0 {
			handleError(w, r, store.ErrNotFound)
			return
		}
		a.withAuthorizedCar(w, r, domain.CarID(id), perm, handler)
	}
}

func (a *API) listDTCDrafts(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryDraftRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	items, err := repo.DTCDrafts(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.DTCDraft]{Items: items})
}

func (a *API) promoteDTCDraft(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryDraftRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	id, ok := pathID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	draft, symptom, created, err := repo.PromoteDTCDraft(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), struct {
		Draft   domain.DTCDraft `json:"draft"`
		Symptom domain.Symptom  `json:"symptom"`
	}{Draft: draft, Symptom: symptom})
}

func (a *API) dismissDTCDraft(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryDraftRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	id, ok := pathID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	draft, _, err := repo.DismissDTCDraft(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Draft domain.DTCDraft `json:"draft"`
	}{Draft: draft})
}
