package telemetry

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func testCipher(t *testing.T) *Cipher {
	t.Helper()
	cipher, err := NewCipher([]byte("0123456789abcdef0123456789abcdef"))
	if err != nil {
		t.Fatal(err)
	}
	return cipher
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

	starline := NewStarLineConnector(server.Client())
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

	pandora := NewPandoraConnector(server.Client())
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

func TestProviderAdapterInvalidResponseAndRegistry(t *testing.T) {
	status := http.StatusInternalServerError
	var body string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(status)
		_, _ = w.Write([]byte(body))
	}))
	defer server.Close()
	adapter := NewStarLineConnector(server.Client())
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
	adapter := NewStarLineConnector(server.Client())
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
