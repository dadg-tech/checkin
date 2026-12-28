package httpapi

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/telemetry"
)

type telemetryConnectorStore interface {
	TelemetryConnectors(ctx context.Context) ([]domain.TelemetryConnector, error)
	TelemetryConnector(ctx context.Context, id int64) (domain.TelemetryConnector, string, error)
	CreateTelemetryConnector(ctx context.Context, input domain.TelemetryConnectorInput, configEncrypted string) (domain.TelemetryConnector, error)
	DeleteTelemetryConnector(ctx context.Context, id int64) error
	RecordTelemetryConnectorSync(ctx context.Context, id int64, syncedAt *string, lastError string) (domain.TelemetryConnector, error)
}

func telemetryConnectorRepo(r *http.Request) (telemetryConnectorStore, bool) {
	repo, ok := any(carRequest(r).garage).(telemetryConnectorStore)
	return repo, ok
}

// telemetryService owns credential encryption and provider adapters for HTTP
// handlers. A missing or malformed key disables secret storage gracefully.
type telemetryService struct {
	cipher   *telemetry.Cipher
	registry *telemetry.Registry
}

func newTelemetryService(keySpec string, registry *telemetry.Registry) *telemetryService {
	cipher, err := telemetry.ParseKey(keySpec)
	if err != nil {
		slog.Warn("telemetry credentials key is invalid; connector secrets disabled", "error", err)
		cipher = nil
	}
	if registry == nil {
		registry = telemetry.DefaultRegistry()
	}
	return &telemetryService{cipher: cipher, registry: registry}
}

func (a *API) listTelemetryConnectors(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryConnectorRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	items, err := repo.TelemetryConnectors(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.TelemetryConnector]{Items: items})
}

func (a *API) createTelemetryConnector(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryConnectorRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	var input domain.TelemetryConnectorInput
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := input.NormalizeAndValidate(); err != nil {
		handleError(w, r, err)
		return
	}
	encrypted, err := a.telemetry.cipher.Seal(telemetry.Credentials(input.Credentials))
	if err != nil {
		handleError(w, r, err)
		return
	}
	connector, err := repo.CreateTelemetryConnector(r.Context(), input, encrypted)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, connector)
}

func (a *API) deleteTelemetryConnector(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryConnectorRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	id, ok := pathID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	if err := repo.DeleteTelemetryConnector(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) syncTelemetryConnector(w http.ResponseWriter, r *http.Request) {
	repo, ok := telemetryConnectorRepo(r)
	if !ok {
		handleError(w, r, errors.New("telemetry repository is unavailable"))
		return
	}
	id, ok := pathID(r)
	if !ok {
		handleError(w, r, store.ErrNotFound)
		return
	}
	connector, encrypted, err := repo.TelemetryConnector(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if !connector.Enabled {
		handleError(w, r, &domain.ValidationError{Field: "enabled", Message: "Подключение отключено. Включите его перед синхронизацией."})
		return
	}
	credentials, err := a.telemetry.cipher.Open(encrypted)
	if err != nil {
		_, _ = repo.RecordTelemetryConnectorSync(r.Context(), id, nil, err.Error())
		handleError(w, r, err)
		return
	}
	adapter, ok := a.telemetry.registry.Get(string(connector.Provider))
	if !ok {
		_, _ = repo.RecordTelemetryConnectorSync(r.Context(), id, nil, telemetry.ErrUnsupportedProvider.Error())
		handleError(w, r, telemetry.ErrUnsupportedProvider)
		return
	}
	ingest := func(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error) {
		return carRequest(r).garage.IngestTelemetry(ctx, event)
	}
	result, err := telemetry.Sync(r.Context(), adapter, credentials, ingest)
	if err != nil {
		_, _ = repo.RecordTelemetryConnectorSync(r.Context(), id, nil, err.Error())
		handleError(w, r, err)
		return
	}
	syncedAt := time.Now().UTC().Format(time.RFC3339Nano)
	updated, err := repo.RecordTelemetryConnectorSync(r.Context(), id, &syncedAt, "")
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Connector domain.TelemetryConnector `json:"connector"`
		Fetched   int                       `json:"fetched"`
		Created   int                       `json:"created"`
	}{Connector: updated, Fetched: result.Fetched, Created: result.Created})
}
