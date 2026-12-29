package telemetry

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/outbound"
	"checkin/server/internal/storetest"
)

func testCipher(t *testing.T) *Cipher {
	t.Helper()
	cipher, err := NewCipher([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	return cipher
}

func testHTTPAdapter(provider string, source domain.TelemetrySource, client *http.Client) httpAdapter {
	return httpAdapter{provider: provider, source: source, client: client, allowInsecureTest: true}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func jsonResponse(status int, body string) *http.Response {
	return &http.Response{
		StatusCode: status,
		Header:     http.Header{"Content-Type": []string{"application/json"}},
		Body:       io.NopCloser(strings.NewReader(body)),
	}
}

func TestCipherRoundTripAndFailures(t *testing.T) {
	cipher := testCipher(t)
	raw := base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
	parsed, err := ParseKey(raw)
	if err != nil || parsed == nil {
		t.Fatalf("parse key = %v, %v", parsed, err)
	}
	if nilCipher, err := ParseKey("  "); nilCipher != nil || err != nil {
		t.Fatalf("empty key = %v, %v", nilCipher, err)
	}
	if _, err := ParseKey("not-a-key"); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("invalid key error = %v", err)
	}
	blob, err := cipher.Seal(Credentials{"token": "secret", "device_id": "1"})
	if err != nil || blob == "" {
		t.Fatalf("seal = %q, %v", blob, err)
	}
	if blob == "secret" {
		t.Fatal("credentials stored in plaintext")
	}
	opened, err := cipher.Open(blob)
	if err != nil || opened["token"] != "secret" || opened["device_id"] != "1" {
		t.Fatalf("open = %+v, %v", opened, err)
	}
	if empty, err := cipher.Open(""); err != nil || len(empty) != 0 {
		t.Fatalf("open empty = %+v, %v", empty, err)
	}
	if empty, err := cipher.Seal(nil); err != nil || empty != "" {
		t.Fatalf("seal empty = %q, %v", empty, err)
	}
	if _, err := cipher.Open(blob[:len(blob)-4]); !errors.Is(err, ErrCiphertextInvalid) {
		t.Fatalf("tampered open error = %v", err)
	}
	var nilCipher *Cipher
	if _, err := nilCipher.Seal(Credentials{"a": "b"}); !errors.Is(err, ErrKeyMissing) {
		t.Fatalf("nil seal error = %v", err)
	}
	if _, err := nilCipher.Open(blob); !errors.Is(err, ErrKeyMissing) {
		t.Fatalf("nil open error = %v", err)
	}
	if empty, err := nilCipher.Seal(Credentials{}); err != nil || empty != "" {
		t.Fatalf("nil cipher seal empty = %q, %v", empty, err)
	}
	if empty, err := nilCipher.Open(" "); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("nil cipher open empty = %+v, %v", empty, err)
	}
}

func TestProviderAdapters(t *testing.T) {
	var gotAuth, gotPath string
	observedAt := time.Date(2026, 12, 20, 9, 30, 0, 0, time.UTC)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth = r.Header.Get("Authorization")
		gotPath = r.URL.Path
		_ = json.NewEncoder(w).Encode(map[string]any{
			"observedAt": observedAt.Format(time.RFC3339),
			"odometerKm": 12345,
			"batteryV":   12.6,
			"fuelPct":    55,
			"socPct":     80,
			"sohPct":     97,
			"dtcCodes":   []string{"P0300"},
			"externalId": "provider-event-1",
		})
	}))
	defer server.Close()

	starline := testHTTPAdapter("starline", domain.TelemetryStarLine, server.Client())
	events, err := starline.Fetch(t.Context(), Credentials{
		"device_id": "dev-1", "login": "user", "password": "pass", "base_url": server.URL,
	})
	if err != nil || len(events) != 1 {
		t.Fatalf("starline fetch = %+v, %v", events, err)
	}
	event := events[0]
	if gotPath != "/api/v1/devices/dev-1/telemetry" || gotAuth != "Basic dXNlcjpwYXNz" {
		t.Fatalf("request path=%q auth=%q", gotPath, gotAuth)
	}
	if event.Source != domain.TelemetryStarLine || !event.ObservedAt.Equal(observedAt) ||
		event.OdometerKm == nil || *event.OdometerKm != 12345 || event.SocPct == nil || *event.SocPct != 80 ||
		event.SohPct == nil || *event.SohPct != 97 || len(event.DTCCodes) != 1 || event.ExternalID != "provider-event-1" {
		t.Fatalf("starline event = %+v", event)
	}

	pandora := testHTTPAdapter("pandora", domain.TelemetryPandora, server.Client())
	events, err = pandora.Fetch(t.Context(), Credentials{"device_id": "dev-2", "token": "token-1", "base_url": server.URL})
	if err != nil || len(events) != 1 || events[0].Source != domain.TelemetryPandora {
		t.Fatalf("pandora fetch = %+v, %v", events, err)
	}
	if gotPath != "/api/v1/devices/dev-2/telemetry" || gotAuth != "Bearer token-1" {
		t.Fatalf("pandora request path=%q auth=%q", gotPath, gotAuth)
	}

	if _, err := starline.Fetch(t.Context(), Credentials{"device_id": "dev-1"}); !errors.Is(err, ErrUnconfigured) {
		t.Fatalf("unconfigured error = %v", err)
	}
	if _, err := pandora.Fetch(t.Context(), Credentials{}); !errors.Is(err, ErrUnconfigured) {
		t.Fatalf("empty credentials error = %v", err)
	}
	if _, err := starline.Fetch(t.Context(), Credentials{"device_id": "dev-1", "token": "x", "base_url": "http://127.0.0.1:1"}); !errors.Is(err, ErrFetchFailed) {
		t.Fatalf("offline error = %v", err)
	}
}

func TestProviderRequiresVerifiedBridgeEndpoint(t *testing.T) {
	for _, connector := range []TelematicsConnector{NewStarLineConnector(nil), NewPandoraConnector(nil)} {
		_, err := connector.Fetch(t.Context(), Credentials{"device_id": "d", "token": "t"})
		if !errors.Is(err, ErrProviderNotConfigured) {
			t.Fatalf("%s without bridge endpoint error = %v", connector.Provider(), err)
		}
	}
}

func TestSSRFAndHTTPSValidation(t *testing.T) {
	var calls atomic.Int32
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		return jsonResponse(http.StatusOK, `{"observedAt":"2026-12-20T09:30:00Z","odometerKm":10}`), nil
	})
	resolver := func(_ context.Context, host string) ([]netip.Addr, error) {
		switch host {
		case "private.example":
			return []netip.Addr{netip.MustParseAddr("10.0.0.5")}, nil
		case "linklocal.example":
			return []netip.Addr{netip.MustParseAddr("169.254.169.254")}, nil
		case "public.example":
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		default:
			return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
		}
	}
	adapter := httpAdapter{
		provider: "starline", source: domain.TelemetryStarLine,
		client: &http.Client{Transport: transport}, resolver: resolver,
	}
	baseCreds := Credentials{"device_id": "d", "token": "t"}
	for _, raw := range []string{
		"http://public.example",
		"https://127.0.0.1",
		"https://10.1.2.3",
		"https://169.254.169.254",
		"https://[::1]",
		"https://0.0.0.0",
		"https://private.example",
		"https://linklocal.example",
		"https://localhost",
		"https://user:pass@public.example",
		"https://public.example?query=1",
		"https://public.example?",
		"https://public.example#fragment",
	} {
		creds := Credentials{"device_id": "d", "token": "t", "base_url": raw}
		if _, err := adapter.Fetch(t.Context(), creds); !errors.Is(err, ErrUnsafeEndpoint) {
			t.Errorf("base_url %q error = %v, want ErrUnsafeEndpoint", raw, err)
		}
	}
	if calls.Load() != 0 {
		t.Fatalf("blocked endpoint reached transport %d times", calls.Load())
	}
	creds := Credentials{}
	for k, v := range baseCreds {
		creds[k] = v
	}
	creds["base_url"] = "https://public.example/bridge"
	events, err := adapter.Fetch(t.Context(), creds)
	if err != nil || len(events) != 1 || calls.Load() != 1 {
		t.Fatalf("public endpoint fetch = %+v, %v calls=%d", events, err, calls.Load())
	}
}

func TestBridgeURLRejectsAnyBlockedDNSAnswer(t *testing.T) {
	t.Parallel()
	public := netip.MustParseAddr("93.184.216.34")
	for _, raw := range []string{
		"192.0.0.192", "240.0.0.1", "0.0.0.1", "100.64.0.1",
		"169.254.169.254", "192.0.2.1", "2001:db8::1",
	} {
		t.Run(raw, func(t *testing.T) {
			blocked := netip.MustParseAddr(raw)
			for _, answers := range [][]netip.Addr{{blocked}, {blocked, public}, {public, blocked}} {
				resolver := func(context.Context, string) ([]netip.Addr, error) {
					return answers, nil
				}
				_, err := validateBridgeURL(t.Context(), "https://bridge.example.test", false, resolver)
				if !errors.Is(err, ErrUnsafeEndpoint) || !errors.Is(err, outbound.ErrBlockedAddress) {
					t.Fatalf("bridge with %v = %v, want ErrUnsafeEndpoint wrapping ErrBlockedAddress", answers, err)
				}
			}
		})
	}
}

func TestRedirectsAreNotFollowed(t *testing.T) {
	var calls atomic.Int32
	transport := roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls.Add(1)
		response := jsonResponse(http.StatusFound, "")
		response.Header.Set("Location", "https://evil.example/next")
		return response, nil
	})
	adapter := httpAdapter{
		provider: "starline", source: domain.TelemetryStarLine,
		client: &http.Client{Transport: transport},
		resolver: func(context.Context, string) ([]netip.Addr, error) {
			return []netip.Addr{netip.MustParseAddr("93.184.216.34")}, nil
		},
	}
	_, err := adapter.Fetch(t.Context(), Credentials{
		"device_id": "d", "token": "t", "base_url": "https://public.example",
	})
	if !errors.Is(err, ErrFetchFailed) || calls.Load() != 1 {
		t.Fatalf("redirect error = %v, calls = %d", err, calls.Load())
	}
}

func TestOpaqueExternalIDNeverLeaksDeviceID(t *testing.T) {
	const deviceID = "device-secret-123"
	var payload string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(payload))
	}))
	defer server.Close()
	payload = `{"observedAt":"2026-12-20T09:30:00Z","odometerKm":1000,"dtcCodes":["P0171"]}`
	adapter := testHTTPAdapter("starline", domain.TelemetryStarLine, server.Client())
	creds := Credentials{"device_id": deviceID, "token": "t", "base_url": server.URL}
	first, err := adapter.Fetch(t.Context(), creds)
	if err != nil || len(first) != 1 {
		t.Fatalf("first fetch = %+v, %v", first, err)
	}
	second, err := adapter.Fetch(t.Context(), creds)
	if err != nil || len(second) != 1 {
		t.Fatalf("second fetch = %+v, %v", second, err)
	}
	externalID := first[0].ExternalID
	if externalID == "" || externalID != second[0].ExternalID || strings.Contains(externalID, deviceID) {
		t.Fatalf("opaque externalId = %q / %q", externalID, second[0].ExternalID)
	}
	marshaled, err := json.Marshal(first[0])
	if err != nil || strings.Contains(string(marshaled), deviceID) {
		t.Fatalf("event leaked device id: %s, %v", marshaled, err)
	}

	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 777001, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	car := db.ForCar(scope)
	stored, created, err := car.IngestTelemetry(ctx, first[0])
	if err != nil || !created {
		t.Fatalf("ingest = %+v, %v, %v", stored, created, err)
	}
	latest, err := db.LatestTelemetry(ctx, scope)
	if err != nil || latest == nil {
		t.Fatalf("latest = %+v, %v", latest, err)
	}
	var rawExternalID string
	if err := db.DB.QueryRowContext(ctx, `SELECT external_id FROM car_telemetry_events WHERE id = ?`, stored.ID).Scan(&rawExternalID); err != nil {
		t.Fatal(err)
	}
	for name, value := range map[string]string{
		"stored":   string(mustJSON(t, stored)),
		"latest":   string(mustJSON(t, latest)),
		"external": rawExternalID,
	} {
		if strings.Contains(value, deviceID) {
			t.Fatalf("%s leaked raw device_id: %s", name, value)
		}
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return raw
}

func TestProviderAdapterInvalidResponseAndRegistry(t *testing.T) {
	status := http.StatusInternalServerError
	var body string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	adapter := testHTTPAdapter("starline", domain.TelemetryStarLine, server.Client())
	creds := Credentials{"device_id": "d", "token": "t", "base_url": server.URL}
	if _, err := adapter.Fetch(t.Context(), creds); !errors.Is(err, ErrFetchFailed) {
		t.Fatalf("status error = %v", err)
	}
	status = http.StatusOK
	body = "{\"observedAt\":\"not-a-date\"}"
	if _, err := adapter.Fetch(t.Context(), creds); !errors.Is(err, ErrInvalidResponse) {
		t.Fatalf("observedAt error = %v", err)
	}
	body = "not-json"
	if _, err := adapter.Fetch(t.Context(), creds); !errors.Is(err, ErrInvalidResponse) {
		t.Fatalf("json error = %v", err)
	}
	registry := DefaultRegistry()
	if _, ok := registry.Get("starline"); !ok {
		t.Fatal("starline missing from registry")
	}
	if _, ok := registry.Get("pandora"); !ok {
		t.Fatal("pandora missing from registry")
	}
	if _, ok := registry.Get("wican"); ok {
		t.Fatal("wican unexpectedly registered")
	}
}

func TestRunnerSyncCountsAndPropagatesValidation(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"observedAt": "2026-12-20T09:30:00Z",
			"odometerKm": -1,
			"externalId": "e1",
		})
	}))
	defer server.Close()
	adapter := testHTTPAdapter("starline", domain.TelemetryStarLine, server.Client())
	creds := Credentials{"device_id": "d", "token": "t", "base_url": server.URL}
	var ingested []domain.TelemetryEvent
	result, err := Sync(t.Context(), adapter, creds, func(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error) {
		ingested = append(ingested, event)
		return &domain.StoredTelemetryEvent{TelemetryEvent: event}, true, nil
	})
	if err != nil || result.Fetched != 1 || result.Created != 1 || len(ingested) != 1 {
		t.Fatalf("sync = %+v, %v, ingested=%d", result, err, len(ingested))
	}
	called := false
	result, err = Sync(t.Context(), adapter, creds, func(ctx context.Context, event domain.TelemetryEvent) (*domain.StoredTelemetryEvent, bool, error) {
		called = true
		return nil, false, &domain.ValidationError{Field: "odometerKm", Message: "bad"}
	})
	var validation *domain.ValidationError
	if !called || result.Fetched != 1 || !errors.As(err, &validation) || validation.Field != "odometerKm" {
		t.Fatalf("validation sync = %+v, %v", result, err)
	}
	if _, err := Sync(t.Context(), nil, creds, nil); !errors.Is(err, ErrUnsupportedProvider) {
		t.Fatalf("nil connector error = %v", err)
	}
}

func TestDefaultRegistryUsesSSRFSafeClient(t *testing.T) {
	registry := DefaultRegistry()
	for _, provider := range []string{"starline", "pandora"} {
		connector, ok := registry.Get(provider)
		if !ok {
			t.Fatalf("%s missing from default registry", provider)
		}
		var client *http.Client
		switch typed := connector.(type) {
		case *StarLineConnector:
			client = typed.httpAdapter.client
		case *PandoraConnector:
			client = typed.httpAdapter.client
		default:
			t.Fatalf("%s unexpected connector type %T", provider, connector)
		}
		if client == nil {
			t.Fatalf("%s default connector has nil client", provider)
		}
		transport, ok := client.Transport.(*http.Transport)
		if !ok || transport.DialContext == nil || transport.Proxy != nil {
			t.Fatalf("%s default client is not the SSRF-safe transport: %#v", provider, client.Transport)
		}
		for _, target := range []string{"127.0.0.1:443", "[::1]:443", "10.0.0.5:443", "169.254.169.254:443"} {
			if _, err := transport.DialContext(t.Context(), "tcp", target); !errors.Is(err, outbound.ErrBlockedAddress) {
				t.Fatalf("%s safe dialer allowed %s: %v", provider, target, err)
			}
		}
	}
}

func TestBridgeEndpointEscapesDeviceIDOnce(t *testing.T) {
	var gotEscapedPath string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotEscapedPath = r.URL.EscapedPath()
		_, _ = w.Write([]byte(`{"observedAt":"2026-12-20T09:30:00Z","odometerKm":1,"externalId":"escaped-event"}`))
	}))
	defer server.Close()
	adapter := testHTTPAdapter("starline", domain.TelemetryStarLine, server.Client())
	events, err := adapter.Fetch(t.Context(), Credentials{
		"device_id": "garage 1/unit A", "token": "t", "base_url": server.URL + "/bridge",
	})
	if err != nil || len(events) != 1 {
		t.Fatalf("fetch = %+v, %v", events, err)
	}
	want := "/bridge/api/v1/devices/garage%201%2Funit%20A/telemetry"
	if gotEscapedPath != want || strings.Contains(gotEscapedPath, "%25") {
		t.Fatalf("escaped path = %q, want %q", gotEscapedPath, want)
	}
}
