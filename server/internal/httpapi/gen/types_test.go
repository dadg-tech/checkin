package gen_test

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/httpapi/gen"
	"checkin/server/internal/storetest"
)

func TestProbesMatchGeneratedTypes(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, auth.Config{})
	t.Cleanup(func() {
		identity.Close()
		_ = db.Close()
	})
	handler := httpapi.New(db, identity, httpapi.Config{DataDir: dir})

	health := httptest.NewRecorder()
	handler.ServeHTTP(health, httptest.NewRequest(http.MethodGet, "/api/v1/health", nil))
	if health.Code != http.StatusOK {
		t.Fatalf("health status = %d", health.Code)
	}
	assertJSONMatches(t, health.Body.Bytes(), gen.HealthResponse{Status: "ok"})

	ready := httptest.NewRecorder()
	handler.ServeHTTP(ready, httptest.NewRequest(http.MethodGet, "/api/v1/ready", nil))
	if ready.Code != http.StatusOK {
		t.Fatalf("ready status = %d", ready.Code)
	}
	assertJSONMatches(t, ready.Body.Bytes(), gen.ReadyResponse{Status: gen.Ok})

	unauthorized := httptest.NewRecorder()
	handler.ServeHTTP(unauthorized, httptest.NewRequest(http.MethodGet, "/api/v1/cars/1", nil))
	if unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", unauthorized.Code)
	}
	var envelope gen.ErrorResponse
	if err := json.Unmarshal(unauthorized.Body.Bytes(), &envelope); err != nil {
		t.Fatalf("decode error envelope: %v", err)
	}
	if envelope.Error.Code != "unauthorized" || envelope.Error.Message == "" || envelope.Error.Field != nil {
		t.Fatalf("unexpected error envelope: %+v", envelope.Error)
	}
}

func assertJSONMatches(t *testing.T, body []byte, want any) {
	t.Helper()
	expected, err := json.Marshal(want)
	if err != nil {
		t.Fatal(err)
	}
	expected = append(expected, '\n')
	if !bytes.Equal(body, expected) {
		t.Fatalf("response = %s, want %s", bytes.TrimSpace(body), bytes.TrimSpace(expected))
	}
}
