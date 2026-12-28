package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

const maxProviderResponseBytes = 1 << 20

type providerSnapshot struct {
	ObservedAt string   `json:"observedAt"`
	OdometerKm *int64   `json:"odometerKm"`
	BatteryV   *float64 `json:"batteryV"`
	FuelPct    *float64 `json:"fuelPct"`
	SocPct     *float64 `json:"socPct"`
	SohPct     *float64 `json:"sohPct"`
	DTCCodes   []string `json:"dtcCodes"`
	ExternalID string   `json:"externalId"`
}

type httpAdapter struct {
	provider       string
	source         domain.TelemetrySource
	defaultBaseURL string
	client         *http.Client
}

func (a httpAdapter) Provider() string { return a.provider }

// Fetch requests the latest device snapshot from a provider HTTP endpoint.
// Supported credential keys are device_id plus token or login/password, and an
// optional base_url override for self-hosted or test endpoints.
func (a httpAdapter) Fetch(ctx context.Context, credentials Credentials) ([]domain.TelemetryEvent, error) {
	deviceID := strings.TrimSpace(credentials["device_id"])
	token := strings.TrimSpace(credentials["token"])
	login := strings.TrimSpace(credentials["login"])
	password := credentials["password"]
	if deviceID == "" || (token == "" && (login == "" || password == "")) {
		return nil, fmt.Errorf("%w: %s requires device_id and token or login/password", ErrUnconfigured, a.provider)
	}
	baseURL := strings.TrimSpace(credentials["base_url"])
	if baseURL == "" {
		baseURL = a.defaultBaseURL
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/api/v1/devices/" + url.PathEscape(deviceID) + "/telemetry"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid endpoint", ErrFetchFailed)
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	} else {
		req.SetBasicAuth(login, password)
	}
	req.Header.Set("Accept", "application/json")
	client := a.client
	if client == nil {
		client = http.DefaultClient
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("%w: request error", ErrFetchFailed)
	}
	defer resp.Body.Close()
	if resp.StatusCode < http.StatusOK || resp.StatusCode >= http.StatusMultipleChoices {
		return nil, fmt.Errorf("%w: status %d", ErrFetchFailed, resp.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxProviderResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("%w: read error", ErrFetchFailed)
	}
	if len(body) > maxProviderResponseBytes {
		return nil, fmt.Errorf("%w: response too large", ErrInvalidResponse)
	}
	var payload providerSnapshot
	if err := json.NewDecoder(bytes.NewReader(body)).Decode(&payload); err != nil {
		return nil, fmt.Errorf("%w: malformed json", ErrInvalidResponse)
	}
	observedAt := time.Now().UTC()
	if raw := strings.TrimSpace(payload.ObservedAt); raw != "" {
		parsed, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			return nil, fmt.Errorf("%w: observedAt must be RFC 3339", ErrInvalidResponse)
		}
		observedAt = parsed.UTC()
	}
	externalID := strings.TrimSpace(payload.ExternalID)
	if externalID == "" {
		externalID = fmt.Sprintf("%s:%s:%d", a.provider, deviceID, observedAt.UnixNano())
	}
	event := domain.TelemetryEvent{
		Source:     a.source,
		ObservedAt: observedAt,
		OdometerKm: payload.OdometerKm,
		BatteryV:   payload.BatteryV,
		FuelPct:    payload.FuelPct,
		SocPct:     payload.SocPct,
		SohPct:     payload.SohPct,
		DTCCodes:   payload.DTCCodes,
		ExternalID: externalID,
	}
	return []domain.TelemetryEvent{event}, nil
}

// StarLineConnector talks to a StarLine-compatible telemetry HTTP endpoint.
type StarLineConnector struct {
	httpAdapter
}

func NewStarLineConnector(client *http.Client) *StarLineConnector {
	return &StarLineConnector{httpAdapter{
		provider:       "starline",
		source:         domain.TelemetryStarLine,
		defaultBaseURL: "https://api.starline.ru",
		client:         client,
	}}
}

// PandoraConnector talks to a Pandora-compatible telemetry HTTP endpoint.
type PandoraConnector struct {
	httpAdapter
}

func NewPandoraConnector(client *http.Client) *PandoraConnector {
	return &PandoraConnector{httpAdapter{
		provider:       "pandora",
		source:         domain.TelemetryPandora,
		defaultBaseURL: "https://api.pandora-alarm.ru",
		client:         client,
	}}
}
