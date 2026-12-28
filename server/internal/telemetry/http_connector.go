package telemetry

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/netip"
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

type hostResolver func(ctx context.Context, host string) ([]netip.Addr, error)

type httpAdapter struct {
	provider string
	source   domain.TelemetrySource
	client   *http.Client
	resolver hostResolver
	// allowInsecureTest is set only by package tests using local test servers.
	// User-supplied credentials never enable HTTP or private destinations.
	allowInsecureTest bool
}

func (a httpAdapter) Provider() string { return a.provider }

func defaultResolver(ctx context.Context, host string) ([]netip.Addr, error) {
	return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
}

func resolveHost(ctx context.Context, host string, resolver hostResolver) ([]netip.Addr, error) {
	if addr, err := netip.ParseAddr(host); err == nil {
		return []netip.Addr{addr}, nil
	}
	if resolver == nil {
		resolver = defaultResolver
	}
	return resolver(ctx, host)
}

func isBlockedAddr(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || !addr.IsGlobalUnicast() || addr.IsPrivate() || addr.IsLoopback() ||
		addr.IsLinkLocalUnicast() || addr.IsLinkLocalMulticast() || addr.IsUnspecified() || addr.IsMulticast() {
		return true
	}
	if addr.Is4() {
		a := addr.As4()
		if a[0] == 100 && a[1] >= 64 && a[1] <= 127 { // 100.64.0.0/10 carrier-grade NAT
			return true
		}
	}
	return false
}

// validateBridgeURL requires an explicit HTTPS bridge endpoint that resolves
// only to public addresses. Tests may opt into loopback HTTP through the
// package-only allowInsecureTest flag, never through user credentials.
func validateBridgeURL(ctx context.Context, raw string, allowTest bool, resolver hostResolver) (*url.URL, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return nil, ErrProviderNotConfigured
	}
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.Fragment != "" || u.RawQuery != "" || u.ForceQuery {
		return nil, fmt.Errorf("%w: invalid bridge URL", ErrUnsafeEndpoint)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "https" && !(allowTest && scheme == "http") {
		return nil, fmt.Errorf("%w: bridge URL requires HTTPS", ErrUnsafeEndpoint)
	}
	u.Scheme = scheme
	if allowTest {
		return u, nil
	}
	addrs, err := resolveHost(ctx, u.Hostname(), resolver)
	if err != nil || len(addrs) == 0 {
		return nil, fmt.Errorf("%w: bridge host could not be resolved", ErrUnsafeEndpoint)
	}
	for _, addr := range addrs {
		if isBlockedAddr(addr) {
			return nil, fmt.Errorf("%w: bridge host resolves to a non-public address", ErrUnsafeEndpoint)
		}
	}
	return u, nil
}

func newSafeHTTPClient(resolver hostResolver) *http.Client {
	if resolver == nil {
		resolver = defaultResolver
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, port, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		addrs, err := resolveHost(ctx, host, resolver)
		if err != nil {
			return nil, err
		}
		var lastErr error
		for _, candidate := range addrs {
			if isBlockedAddr(candidate) {
				lastErr = ErrUnsafeEndpoint
				continue
			}
			conn, err := dialer.DialContext(ctx, network, net.JoinHostPort(candidate.Unmap().String(), port))
			if err == nil {
				return conn, nil
			}
			lastErr = err
		}
		if lastErr != nil {
			return nil, lastErr
		}
		return nil, ErrUnsafeEndpoint
	}
	return &http.Client{Timeout: 10 * time.Second, Transport: transport}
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
		client = newSafeHTTPClient(a.resolver)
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
