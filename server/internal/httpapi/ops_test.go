package httpapi_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/ops"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestDeepHealthAndMetricsProtection(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID})
	t.Cleanup(identity.Close)

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	wd := ops.NewWatchdog(ops.WatchdogConfig{Clock: func() time.Time { return now }})
	wd.Register("telegram_poller", true, 4*time.Minute, 8*time.Minute)
	metrics := ops.NewMetrics(func() time.Time { return now })
	poller := ops.NewPollerMonitor(true, 4*time.Minute, wd, metrics, nil, func() time.Time { return now })
	poller.SetRunning(true)
	poller.RecordPollSuccess()

	// 1. Without OPS_HEALTH_TOKEN: direct loopback allowed, proxied / remote rejected.
	handler := httpapi.New(db, identity, httpapi.Config{
		DataDir:  dir,
		Metrics:  metrics,
		Watchdog: wd,
		Poller:   poller,
	})

	req := httptest.NewRequest(http.MethodGet, "/api/v1/health/deep", nil)
	req.RemoteAddr = "127.0.0.1:54321"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on direct loopback deep health, got %d: %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Request-Id") == "" {
		t.Fatalf("expected X-Request-Id response header")
	}

	// Proxied request (e.g. through Caddy) must be rejected without token
	proxied := httptest.NewRequest(http.MethodGet, "/api/v1/health/deep", nil)
	proxied.RemoteAddr = "127.0.0.1:54321"
	proxied.Header.Set("X-Forwarded-For", "203.0.113.10")
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, proxied)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on proxied deep health, got %d", rec.Code)
	}

	// Non-loopback remote IP must be rejected
	remote := httptest.NewRequest(http.MethodGet, "/api/v1/metrics", nil)
	remote.RemoteAddr = "203.0.113.10:54321"
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, remote)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 on remote metrics, got %d", rec.Code)
	}

	// Stale worker -> deep health returns 503 degraded
	now = now.Add(5 * time.Minute)
	staleReq := httptest.NewRequest(http.MethodGet, "/api/v1/health/deep", nil)
	staleReq.RemoteAddr = "127.0.0.1:54321"
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, staleReq)
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("expected 503 when poller/worker is stale, got %d: %s", rec.Code, rec.Body.String())
	}
	var body struct {
		Status string `json:"status"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body.Status != "degraded" {
		t.Fatalf("expected degraded status, got %q", rec.Body.String())
	}

	// Prometheus metrics text export
	mReq := httptest.NewRequest(http.MethodGet, "/api/v1/metrics", nil)
	mReq.RemoteAddr = "127.0.0.1:54321"
	rec = httptest.NewRecorder()
	handler.ServeHTTP(rec, mReq)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "checkin_http_requests_total") {
		t.Fatalf("expected prometheus metrics, got %d: %s", rec.Code, rec.Body.String())
	}

	// 2. With OPS_HEALTH_TOKEN configured: bearer token required even on loopback.
	tokenHandler := httpapi.New(db, identity, httpapi.Config{
		DataDir:  dir,
		Metrics:  metrics,
		Watchdog: wd,
		Poller:   poller,
		OpsToken: "secret-ops-token-123",
	})
	noAuth := httptest.NewRequest(http.MethodGet, "/api/v1/metrics", nil)
	noAuth.RemoteAddr = "127.0.0.1:54321"
	rec = httptest.NewRecorder()
	tokenHandler.ServeHTTP(rec, noAuth)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 when OpsToken is set and header missing, got %d", rec.Code)
	}
	withAuth := httptest.NewRequest(http.MethodGet, "/api/v1/metrics?format=json", nil)
	withAuth.RemoteAddr = "127.0.0.1:54321"
	withAuth.Header.Set("Authorization", "Bearer secret-ops-token-123")
	rec = httptest.NewRecorder()
	tokenHandler.ServeHTTP(rec, withAuth)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), `"totalRequests"`) {
		t.Fatalf("expected 200 JSON metrics with valid bearer token, got %d: %s", rec.Code, rec.Body.String())
	}
}

func TestClientErrorTrackingAndAdminOpsEndpoints(t *testing.T) {
	db, handler := openBetaAdmin(t, ownerID+1)
	previous := slog.Default()
	t.Cleanup(func() { slog.SetDefault(previous) })
	var logs bytes.Buffer
	ops.ConfigureLogging(&logs, "json", "info")
	const marker = "PERSONAL-MARKER"
	const secret = "private-token-abc"
	requestIDs := make(map[string]bool)

	// Report two identical Mini App errors with different dynamic IDs -> grouped into one issue
	for _, msg := range []string{
		"TypeError: " + marker,
		"TypeError: initData=" + secret,
	} {
		payload, _ := json.Marshal(map[string]any{
			"source":    "miniapp",
			"kind":      "error",
			"message":   msg,
			"route":     "/cars/" + marker + "?token=" + secret,
			"stack":     "at file:" + marker,
			"platform":  marker,
			"tgVersion": "8.0",
		})
		req := httptest.NewRequest(http.MethodPost, "/api/v1/client-errors", bytes.NewReader(payload))
		req.RemoteAddr = "127.0.0.1:44444"
		req.Header.Set("X-Request-ID", marker)
		req.Header.Set("X-Forwarded-For", secret)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusNoContent {
			t.Fatalf("expected 204 from client-errors, got %d: %s", rec.Code, rec.Body.String())
		}
		id := rec.Header().Get("X-Request-ID")
		if !regexp.MustCompile(`^[0-9a-f]{16}$`).MatchString(id) || requestIDs[id] {
			t.Fatalf("unsafe or reused request ID: %q", id)
		}
		requestIDs[id] = true
	}

	// Login as admin (ownerID)
	loginReq := httptest.NewRequest(http.MethodPost, "/api/v1/auth/dev-login",
		strings.NewReader(fmt.Sprintf(`{"telegramId":%d,"displayName":"Owner"}`, ownerID)))
	loginRec := httptest.NewRecorder()
	handler.ServeHTTP(loginRec, loginReq)
	if loginRec.Code != http.StatusOK {
		t.Fatalf("dev-login failed: %d %s", loginRec.Code, loginRec.Body.String())
	}
	cookie := sessionCookie(t, loginRec)

	// GET /api/v1/admin/errors -> 1 grouped issue with occurrences=2 and scrubbed secret
	listReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/errors?status=open", nil)
	listReq.AddCookie(cookie)
	listRec := httptest.NewRecorder()
	handler.ServeHTTP(listRec, listReq)
	if listRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on admin/errors, got %d: %s", listRec.Code, listRec.Body.String())
	}
	var listResp struct {
		Items []store.ErrorIssue `json:"items"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listResp); err != nil {
		t.Fatal(err)
	}
	if len(listResp.Items) != 1 || listResp.Items[0].Occurrences != 2 {
		t.Fatalf("expected 1 grouped issue with occurrences=2, got %+v", listResp.Items)
	}
	for _, value := range []string{logs.String(), listRec.Body.String()} {
		if strings.Contains(value, marker) || strings.Contains(value, secret) {
			t.Fatalf("private data reached diagnostics: %s", value)
		}
	}
	if listResp.Items[0].SampleMessage != "error" || !strings.Contains(logs.String(), `"issueId":1`) {
		t.Fatal("missing issue lookup code")
	}

	// PATCH /api/v1/admin/errors/{id} -> resolve
	patchReq := httptest.NewRequest(http.MethodPatch, "/api/v1/admin/errors/1", strings.NewReader(`{"status":"resolved"}`))
	patchReq.AddCookie(cookie)
	patchRec := httptest.NewRecorder()
	handler.ServeHTTP(patchRec, patchReq)
	if patchRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on resolve issue, got %d: %s", patchRec.Code, patchRec.Body.String())
	}

	// GET /api/v1/admin/ops -> openErrorIssues=0
	opsReq := httptest.NewRequest(http.MethodGet, "/api/v1/admin/ops", nil)
	opsReq.AddCookie(cookie)
	opsRec := httptest.NewRecorder()
	handler.ServeHTTP(opsRec, opsReq)
	if opsRec.Code != http.StatusOK || !strings.Contains(opsRec.Body.String(), `"openErrorIssues":0`) {
		t.Fatalf("expected 200 on admin/ops with openErrorIssues=0, got %d: %s", opsRec.Code, opsRec.Body.String())
	}

	_ = db
}

func TestClientWebVitals(t *testing.T) {
	_, handler := openBetaAdmin(t)
	const vital = `"name":"LCP","value":2345,"rating":"good","runtimeMode":"telegram"`
	for _, sample := range []struct {
		body string
		code int
	}{
		{`{` + vital + `}`, http.StatusNoContent},
		{`{` + vital + `,"userId":42}`, http.StatusBadRequest},
		{`{` + vital + `,"stack":"private"}`, http.StatusBadRequest},
		{`{"name":"LCP","rating":"good","runtimeMode":"telegram"}`, http.StatusBadRequest},
		{`{"name":"LCP","value":1,"rating":"good","runtimeMode":"arbitrary"}`, http.StatusBadRequest},
	} {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/client-errors", strings.NewReader(sample.body))
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != sample.code {
			t.Fatalf("client-errors returned %d instead of %d: %s", rec.Code, sample.code, rec.Body.String())
		}
	}

	req := httptest.NewRequest(http.MethodGet, "/api/v1/metrics", nil)
	req.RemoteAddr = "127.0.0.1:44444"
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	for _, want := range []string{
		`checkin_web_vital_reports_total{name="LCP",rating="good",runtime_mode="telegram"} 1`,
		`checkin_web_vital_value_total{name="LCP",rating="good",runtime_mode="telegram"} 2345.000`,
		`checkin_client_errors_total{source="miniapp"} 0`,
	} {
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), want) {
			t.Errorf("metrics status %d, expected %q", rec.Code, want)
		}
	}
}

func TestClientErrorRateLimitIgnoresSpoofedForwardedAddresses(t *testing.T) {
	t.Parallel()
	_, handler := openBetaAdmin(t)
	post := func(peer, forwarded string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/client-errors", strings.NewReader(`{"source":"web","kind":"error"}`))
		req.RemoteAddr = peer
		req.Header.Set("X-Forwarded-For", forwarded)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	for i := 1; i <= 21; i++ {
		want := http.StatusNoContent
		if i == 21 {
			want = http.StatusTooManyRequests
		}
		if got := post("192.0.2.1:1234", fmt.Sprintf("203.0.113.%d", i)); got != want {
			t.Fatalf("request %d: HTTP %d, want %d", i, got, want)
		}
	}
	if got := post("[::1]:1234", "::ffff:192.0.2.1"); got != http.StatusTooManyRequests {
		t.Fatalf("trusted loopback address did not match normalized IP: %d", got)
	}
	if got := post("127.0.0.1:1234", "192.0.2.1, 203.0.113.1"); got != http.StatusNoContent {
		t.Fatalf("proxy chain was incorrectly trusted: %d", got)
	}
}

func TestWebVitalQuotaDoesNotConsumeClientErrorQuota(t *testing.T) {
	t.Parallel()
	_, handler := openBetaAdmin(t)
	post := func(body string) int {
		req := httptest.NewRequest(http.MethodPost, "/api/v1/client-errors", strings.NewReader(body))
		req.RemoteAddr = "192.0.2.1:1234"
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		return rec.Code
	}
	const vital = `{"name":"LCP","value":1234,"rating":"good","runtimeMode":"browser"}`
	limited := false
	for i := 0; i < 500; i++ {
		code := post(vital)
		if code == http.StatusTooManyRequests {
			limited = true
			break
		}
		if code != http.StatusNoContent {
			t.Fatalf("web vital request %d: HTTP %d", i+1, code)
		}
	}
	if !limited {
		t.Fatal("web vitals quota was never enforced")
	}
	if code := post(`{"source":"web","kind":"api_5xx"}`); code != http.StatusNoContent {
		t.Fatalf("client error rejected after exhausting web vitals quota: HTTP %d", code)
	}
}

func TestReadinessDoesNotDiscloseStoreFailure(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID})
	defer identity.Close()
	handler := httpapi.New(db, identity, httpapi.Config{DataDir: dir})
	for _, code := range []int{200, 503} {
		if code == 503 {
			db.DB.Close()
		}
		res := request(handler, "GET", "/api/v1/ready", "", nil)
		if res.Code != code || (code == 503 && strings.TrimSpace(res.Body.String()) != `{"status":"unavailable"}`) {
			t.Fatalf("%d: %s", res.Code, res.Body.String())
		}
	}
}
