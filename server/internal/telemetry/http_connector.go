package telemetry

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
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
	provider string
	source   domain.TelemetrySource
	client   *http.Client
	resolver outbound.Resolver
	// allowInsecureTest is set only by package tests using local test servers.
	// User-supplied credentials never enable HTTP or private destinations.
	allowInsecureTest bool
}

func (a httpAdapter) Provider() string { return a.provider }

// validateBridgeURL requires an explicit HTTPS bridge endpoint that resolves
// only to public addresses. Package tests can opt into local HTTP.
func validateBridgeURL(ctx context.Context, raw string, allowTest bool, resolver outbound.Resolver) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, ErrProviderNotConfigured
	}
	var u *url.URL
	var err error
	if allowTest {
		u, err = url.Parse(raw)
		if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" {
			return nil, fmt.Errorf("%w: invalid bridge URL", ErrUnsafeEndpoint)
		}
		if u.Scheme != "http" && u.Scheme != "https" {
			return nil, fmt.Errorf("%w: bridge URL requires HTTPS", ErrUnsafeEndpoint)
		}
	} else {
		u, err = outbound.ValidatePublicHTTPSURL(raw)
		if err != nil {
			return nil, fmt.Errorf("%w: %w", ErrUnsafeEndpoint, err)
		}
	}
	if u.RawQuery != "" || u.ForceQuery {
		return nil, fmt.Errorf("%w: invalid bridge URL", ErrUnsafeEndpoint)
	}
	if allowTest {
		return u, nil
	}
	addrs, err := outbound.ResolveHost(ctx, u.Hostname(), resolver)
	if err != nil || len(addrs) == 0 {
		return nil, fmt.Errorf("%w: bridge host could not be resolved", ErrUnsafeEndpoint)
	}
	for _, addr := range addrs {
		if outbound.IsBlockedAddr(addr) {
			return nil, fmt.Errorf("%w: %w", ErrUnsafeEndpoint, outbound.ErrBlockedAddress)
		}
	}
	return u, nil
}

// newSafeHTTPClient delegates client construction for DefaultRegistry.
func newSafeHTTPClient(resolver outbound.Resolver) *http.Client {
	return outbound.NewSafeClient(resolver)
}

// opaqueExternalID keeps decrypted device identifiers out of telemetry rows
// while remaining deterministic for one provider snapshot.
func opaqueExternalID(provider, deviceID string, observedAt time.Time) string {
	sum := sha256.Sum256([]byte(provider + ":" + deviceID + ":" + strconv.FormatInt(observedAt.UnixNano(), 10)))
	return hex.EncodeToString(sum[:16])
}

// Fetch requests the latest device snapshot from an explicitly configured and
// SSRF-validated HTTPS provider bridge. No vendor endpoint is assumed.
// Supported credential keys are device_id, base_url, and token or
// login/password.
func (a httpAdapter) Fetch(ctx context.Context, credentials Credentials) ([]domain.TelemetryEvent, error) {
	deviceID := strings.TrimSpace(credentials["device_id"])
	token := strings.TrimSpace(credentials["token"])
	login := strings.TrimSpace(credentials["login"])
	password := credentials["password"]
	if deviceID == "" || (token == "" && (login == "" || password == "")) {
		return nil, fmt.Errorf("%w: %s requires device_id and token or login/password", ErrUnconfigured, a.provider)
	}
	baseURL, err := validateBridgeURL(ctx, credentials["base_url"], a.allowInsecureTest, a.resolver)
	if err != nil {
		return nil, err
	}
	endpointURL := *baseURL
	escapedPath := strings.TrimRight(baseURL.EscapedPath(), "/") + "/api/v1/devices/" + url.PathEscape(deviceID) + "/telemetry"
	decodedPath, err := url.PathUnescape(escapedPath)
	if err != nil {
		return nil, fmt.Errorf("%w: invalid endpoint", ErrFetchFailed)
	}
	endpointURL.Path = decodedPath
	endpointURL.RawPath = escapedPath
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpointURL.String(), nil)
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
		client = outbound.NewSafeClient(a.resolver)
	}
	safe := outbound.WithoutRedirects(*client)
	resp, err := safe.Do(req)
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
		externalID = opaqueExternalID(a.provider, deviceID, observedAt)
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

// StarLineConnector talks to a configured StarLine bridge endpoint pending
// live vendor credentials and protocol verification.
type StarLineConnector struct {
	httpAdapter
}

func NewStarLineConnector(client *http.Client) *StarLineConnector {
	return &StarLineConnector{httpAdapter{
		provider: "starline",
		source:   domain.TelemetryStarLine,
		client:   client,
	}}
}

// PandoraConnector talks to a configured Pandora bridge endpoint pending live
// vendor credentials and protocol verification.
type PandoraConnector struct {
	httpAdapter
}

func NewPandoraConnector(client *http.Client) *PandoraConnector {
	return &PandoraConnector{httpAdapter{
		provider: "pandora",
		source:   domain.TelemetryPandora,
		client:   client,
	}}
}
