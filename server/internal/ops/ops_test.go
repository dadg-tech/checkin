package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"

	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestConfigureLoggingKeepsOnlyErrorCodes(t *testing.T) {
	previous := slog.Default()
	t.Cleanup(func() { slog.SetDefault(previous) })
	var buf bytes.Buffer
	logger := ConfigureLogging(&buf, "json", "info")
	logger.Info("test operation", "error", errors.New("PERSONAL-MARKER token=secret123"),
		"detail", "PERSONAL-MARKER", "stack", "secret123", "attempt", 3)

	var parsed map[string]any
	if err := json.Unmarshal(bytes.TrimSpace(buf.Bytes()), &parsed); err != nil {
		t.Fatal(err)
	}
	if parsed["service"] != "checkin-app" || parsed["error"] != "failed" || parsed["attempt"] != float64(3) {
		t.Fatalf("missing safe diagnostics: %v", parsed)
	}
	if strings.Contains(buf.String(), "PERSONAL-MARKER") || strings.Contains(buf.String(), "secret123") {
		t.Fatalf("logged raw diagnostics: %s", buf.String())
	}
}

func TestMetricsGoldenSignalsAndPrometheus(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	m := NewMetrics(func() time.Time { return now })

	m.IncInFlight()
	m.ObserveHTTP("/api/v1/cars/42/expenses", "GET", 200, 12*time.Millisecond)
	m.ObserveHTTP("/api/v1/cars/42/expenses", "POST", 500, 180*time.Millisecond)
	m.ObserveHTTP("/api/v1/health", "GET", 200, 1*time.Millisecond)
	m.RecordPanic()
	m.RecordTelegramPollError()
	m.RecordReminderError()
	m.RecordClientError("miniapp")
	m.DecInFlight()

	snap := m.Snapshot(nil)
	if snap.TotalRequests != 3 {
		t.Fatalf("expected 3 total requests, got %d", snap.TotalRequests)
	}
	if snap.Errors5xxTotal != 1 {
		t.Fatalf("expected 1 5xx error, got %d", snap.Errors5xxTotal)
	}
	// /api/v1/health is in "ops" group and excluded from user-facing 5m 5xx SLI.
	if snap.Window5mRequests != 2 || snap.Window5mErrors5xx != 1 || snap.Window5mErrorRatio != 0.5 {
		t.Fatalf("unexpected 5m SLI window: %+v", snap)
	}
	if snap.MaxInFlight != 1 || snap.InFlightRequests != 0 {
		t.Fatalf("unexpected saturation counters: inFlight=%d max=%d", snap.InFlightRequests, snap.MaxInFlight)
	}

	var out bytes.Buffer
	m.WritePrometheus(&out, nil, []WorkerStatus{{Name: "telegram_poller", Enabled: true, Running: true, Status: "ok", LastBeatUnix: now.Unix()}})
	text := out.String()
	parser := expfmt.NewTextParser(model.UTF8Validation)
	if _, err := parser.TextToMetricFamilies(bytes.NewReader(out.Bytes())); err != nil {
		t.Fatalf("prometheus output failed to parse: %v\n%s", err, text)
	}
	for _, want := range []string{
		`checkin_http_requests_total{method="GET",route_group="api",status_class="2xx"} 1`,
		`checkin_http_requests_total{method="POST",route_group="api",status_class="5xx"} 1`,
		`checkin_http_5xx_ratio_5m 0.5`,
		`checkin_http_panics_total 1`,
		`checkin_telegram_poll_errors_total 1`,
		`checkin_reminder_check_errors_total 1`,
		`checkin_client_errors_total{source="miniapp"} 1`,
		`checkin_watchdog_worker_healthy{worker="telegram_poller"} 1`,
	} {
		if !strings.Contains(text, want) {
			t.Fatalf("prometheus output missing %q:\n%s", want, text)
		}
	}
}

func TestWatchdogDetectsStaleAndFatalHang(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	var canceled atomic.Bool
	var fatalCalled atomic.Bool
	var alertCalls atomic.Int32

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		alertCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	alerter := NewAlerter(AlertConfig{
		WebhookURL: srv.URL,
		Client:     srv.Client(),
		Clock:      func() time.Time { return now },
	})
	wd := NewWatchdog(WatchdogConfig{
		Alerter: alerter,
		Clock:   func() time.Time { return now },
		OnFatalHang: func(worker string, age time.Duration) {
			if worker == "reminder_loop" && age > 0 {
				fatalCalled.Store(true)
			}
		},
	})
	wd.Register("reminder_loop", true, 5*time.Minute, 10*time.Minute)
	wd.SetCancel("reminder_loop", func() { canceled.Store(true) })

	if !wd.Healthy() {
		t.Fatalf("expected watchdog healthy right after register")
	}

	// Advance past maxStale (6m)
	now = now.Add(6 * time.Minute)
	if wd.Healthy() {
		t.Fatalf("expected watchdog unhealthy when worker is stale")
	}
	wd.Check(context.Background())
	if !canceled.Load() {
		t.Fatalf("expected stale worker cancel callback to fire")
	}
	if alertCalls.Load() != 1 {
		t.Fatalf("expected 1 webhook alert on stale, got %d", alertCalls.Load())
	}

	// Advance past hangExit (11m total)
	now = now.Add(5 * time.Minute)
	wd.Check(context.Background())
	if !fatalCalled.Load() {
		t.Fatalf("expected OnFatalHang callback to fire")
	}

	// Beat restores healthy status
	wd.Beat("reminder_loop")
	if !wd.Healthy() {
		t.Fatalf("expected watchdog healthy after Beat")
	}
}

func TestErrorTrackerGroupsAndAlertsByIssueID(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "test.sqlite"))

	var alerts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		alerts.Add(1)
		var payload map[string]any
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil {
			t.Error(err)
		}
		if payload["code"] != "http_5xx" || payload["issueId"] != float64(1) ||
			strings.Contains(payload["text"].(string), "/cars/") {
			t.Errorf("unexpected external alert: %v", payload)
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	alerter := NewAlerter(AlertConfig{
		WebhookURL: srv.URL,
		Client:     srv.Client(),
		Clock:      func() time.Time { return now },
	})
	tracker := NewErrorTracker(db, alerter, NewMetrics(nil), func() time.Time { return now })

	r1, err := tracker.Capture(ctx, ErrorEvent{
		Source: "server_http",
		Level:  "error",
		Code:   "http_5xx",
		Route:  "POST /api/v1/cars/{carId}/expenses",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !r1.IsNew || r1.Issue.Occurrences != 1 {
		t.Fatalf("expected new issue with 1 occurrence, got %+v", r1)
	}
	if r1.Issue.SampleMessage != "http_5xx" || r1.Issue.SampleStack != "" {
		t.Fatalf("unexpected stored diagnostics: %+v", r1.Issue)
	}

	// The registered route and error code group repeated failures.
	r2, err := tracker.Capture(ctx, ErrorEvent{
		Source: "server_http",
		Level:  "error",
		Code:   "http_5xx",
		Route:  "POST /api/v1/cars/{carId}/expenses",
	})
	if err != nil {
		t.Fatal(err)
	}
	if r2.IsNew || r2.Issue.ID != r1.Issue.ID || r2.Issue.Occurrences != 2 {
		t.Fatalf("expected grouped issue ID=%d occ=2, got %+v", r1.Issue.ID, r2)
	}
	tracker.deliverPending(ctx)
	if alerts.Load() != 1 {
		t.Fatalf("expected 1 alert (deduplicated), got %d", alerts.Load())
	}

	// Resolve then recur -> regression reopens issue and alerts again after cooldown
	if _, err := db.UpdateErrorIssueStatus(ctx, r1.Issue.ID, store.ErrorIssueResolved); err != nil {
		t.Fatal(err)
	}
	now = now.Add(31 * time.Minute)
	r3, err := tracker.Capture(ctx, ErrorEvent{
		Source: "server_http",
		Level:  "error",
		Code:   "http_5xx",
		Route:  "POST /api/v1/cars/{carId}/expenses",
	})
	if err != nil {
		t.Fatal(err)
	}
	if !r3.Regressed || r3.Issue.Status != store.ErrorIssueOpen || r3.Issue.Occurrences != 3 {
		t.Fatalf("expected regressed open issue occ=3, got %+v", r3)
	}
	tracker.deliverPending(ctx)
	if alerts.Load() != 2 {
		t.Fatalf("expected 2nd alert on regression, got %d", alerts.Load())
	}
}

func TestErrorTrackerStartupMaintenanceScrubsAndPrunes(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "maintenance.sqlite"))
	now := time.Date(2026, 12, 15, 12, 0, 0, 123456789, time.UTC)
	recent := now.Add(-time.Hour).Format(time.RFC3339Nano)
	expired := now.Add(-31 * 24 * time.Hour).Format(time.RFC3339Nano)
	insert := func(fingerprint, title, message, stack, route, meta, status, lastSeen string) {
		t.Helper()
		if _, err := db.DB.ExecContext(ctx, `
			INSERT INTO error_issues (
				fingerprint, source, level, title, sample_message, sample_stack, sample_route,
				sample_meta_json, status, occurrences, first_seen_at, last_seen_at
			) VALUES (?, 'server_http', 'error', ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
			fingerprint, title, message, stack, route, meta, status, lastSeen, lastSeen); err != nil {
			t.Fatal(err)
		}
	}

	insert("legacy-startup", "panic: secret token", "panic: secret token", "goroutine trace",
		"GET /api/v1/health", `{"secret":"value"}`, "open", recent)
	insert("expired-startup", "http_5xx", "http_5xx", "", "", "{}", "resolved", expired)

	tracker := NewErrorTracker(db, NewAlerter(AlertConfig{}), NewMetrics(nil), func() time.Time { return now })

	var title, message, stack, route, meta string
	if err := db.DB.QueryRowContext(ctx, `
		SELECT title, sample_message, sample_stack, sample_route, sample_meta_json
		FROM error_issues WHERE fingerprint = 'legacy-startup'`,
	).Scan(&title, &message, &stack, &route, &meta); err != nil {
		t.Fatal(err)
	}
	if title != "diagnostic_issue" || message != "diagnostic_issue" || stack != "" || route != "" || meta != "{}" {
		t.Fatalf("startup did not scrub legacy issue: title=%q message=%q stack=%q route=%q meta=%q", title, message, stack, route, meta)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM error_issues WHERE fingerprint = 'expired-startup'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("startup did not prune expired issue")
	}

	insert("legacy-maintenance", "panic: another secret", "panic: another secret", "stack",
		"", "{}", "open", recent)
	insert("expired-maintenance", "http_5xx", "http_5xx", "", "", "{}", "ignored", expired)
	tracker.RunMaintenance(ctx)

	if err := db.DB.QueryRowContext(ctx, `
		SELECT sample_message, sample_stack FROM error_issues WHERE fingerprint = 'legacy-maintenance'`,
	).Scan(&message, &stack); err != nil {
		t.Fatal(err)
	}
	if message != "diagnostic_issue" || stack != "" {
		t.Fatalf("maintenance did not scrub legacy issue: message=%q stack=%q", message, stack)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM error_issues WHERE fingerprint = 'expired-maintenance'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("maintenance did not prune expired issue")
	}
}

func TestPingHeartbeatAndRecordError(t *testing.T) {
	t.Parallel()
	var hit atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hit.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	if err := PingHeartbeat(context.Background(), srv.Client(), srv.URL); err != nil {
		t.Fatalf("unexpected heartbeat error: %v", err)
	}
	if hit.Load() != 1 {
		t.Fatalf("expected 1 heartbeat ping, got %d", hit.Load())
	}
	if err := PingHeartbeat(context.Background(), srv.Client(), "ftp://bad"); err == nil {
		t.Fatalf("expected error for invalid scheme")
	}

	wd := NewWatchdog(WatchdogConfig{})
	wd.Register("tg", true, time.Minute, 2*time.Minute)
	wd.RecordError("tg", errors.New("bot 12345678:AABBCCDDEEFFGGHHIIJJKKLLMMNNOO failed"))
	snap := wd.Snapshot()
	if len(snap) != 1 || strings.Contains(snap[0].LastError, "AABBCC") {
		t.Fatalf("expected redacted worker error, got %+v", snap)
	}
}

func TestAlerterCooldownOnlyAfterSuccessfulDelivery(t *testing.T) {
	t.Parallel()
	var fail atomic.Bool
	fail.Store(true)
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if fail.Load() {
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	now := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
	alerter := NewAlerter(AlertConfig{
		WebhookURL: srv.URL,
		Client:     srv.Client(),
		Clock:      func() time.Time { return now },
	})

	msg := AlertMessage{Key: "k1", Severity: "critical", Code: "test_alert", Cooldown: 30 * time.Minute}
	// Failed attempt must NOT start cooldown.
	if alerter.Notify(context.Background(), msg) {
		t.Fatalf("expected failed delivery to return false")
	}
	fail.Store(false)
	// Immediate retry must succeed.
	if !alerter.Notify(context.Background(), msg) {
		t.Fatalf("expected retry after failed delivery to succeed")
	}
	// Subsequent call within cooldown must be suppressed.
	if alerter.Notify(context.Background(), msg) {
		t.Fatalf("expected call within cooldown after success to be suppressed")
	}
	if hits.Load() != 2 {
		t.Fatalf("expected 2 webhook attempts, got %d", hits.Load())
	}
}

func TestPollSuccessRequiresValidBody(t *testing.T) {
	t.Parallel()
	now := time.Now()
	p := NewPollerMonitor(true, 4*time.Minute, nil, nil, nil, func() time.Time { return now })
	p.SetRunning(true)
	body := `{"ok":true,"result":[]}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte(body)) }))
	defer srv.Close()
	client := p.WrapHTTPClient(srv.Client())
	call := func() {
		req, _ := http.NewRequest("POST", srv.URL+"/getUpdates", nil)
		res, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		res.Body.Close()
	}
	call()
	now = now.Add(5 * time.Minute)
	body = `{"ok":false,"error_code":409}`
	call()
	if h := p.Snapshot(); !h.Stale || h.ConsecutiveErrors != 1 || h.LastError != "telegram_poll_conflict" {
		t.Fatal(h)
	}
	for i, invalid := range []string{`{"ok":true,"result":null}`, `{"ok":true,"result":[null]}`, `{"ok":true,"result":[{"update_id":"bad"}]}`} {
		body = invalid
		call()
		if h := p.Snapshot(); !h.Stale || int(h.ConsecutiveErrors) != i+2 {
			t.Fatal(h)
		}
	}
}

func TestPendingIssueSurvivesReceiverFailure(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "issue.sqlite"))
	var calls atomic.Int32
	receiver := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if calls.Add(1) == 1 {
			w.WriteHeader(503)
			return
		}
		w.WriteHeader(204)
	}))
	defer receiver.Close()
	newTracker := func() *ErrorTracker {
		return NewErrorTracker(db, NewAlerter(AlertConfig{WebhookURL: receiver.URL, Client: receiver.Client()}), nil, nil)
	}
	tracker := newTracker()
	if _, err := tracker.Capture(ctx, ErrorEvent{Source: "server_http", Code: "http_5xx"}); err != nil {
		t.Fatal(err)
	}
	if calls.Load() != 0 {
		t.Fatal("capture blocked on delivery")
	}
	tracker.deliverPending(ctx)
	newTracker().deliverPending(ctx)
	newTracker().deliverPending(ctx)
	if calls.Load() != 2 {
		t.Fatal(calls.Load())
	}
}
