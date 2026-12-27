package httpapi

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/netip"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/ops"
	"checkin/server/internal/reminders"
	"checkin/server/internal/store"
)

type errorTrackerKey struct{}

func withErrorTracker(ctx context.Context, tracker *ops.ErrorTracker) context.Context {
	if tracker == nil {
		return ctx
	}
	return context.WithValue(ctx, errorTrackerKey{}, tracker)
}

func errorTrackerFromContext(ctx context.Context) *ops.ErrorTracker {
	if tracker, ok := ctx.Value(errorTrackerKey{}).(*ops.ErrorTracker); ok {
		return tracker
	}
	return nil
}

type statusRecorder struct {
	http.ResponseWriter
	status      int
	bytes       int64
	wroteHeader bool
}

func (r *statusRecorder) WriteHeader(code int) {
	if r.wroteHeader {
		return
	}
	r.status = code
	r.wroteHeader = true
	r.ResponseWriter.WriteHeader(code)
}

func (r *statusRecorder) Write(p []byte) (int, error) {
	if !r.wroteHeader {
		r.WriteHeader(http.StatusOK)
	}
	n, err := r.ResponseWriter.Write(p)
	r.bytes += int64(n)
	return n, err
}

func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func (a *opsAPI) withObservability(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		reqID := ops.GenerateRequestID()
		w.Header().Set("X-Request-Id", reqID)

		ctx := ops.WithRequestID(r.Context(), reqID)
		ctx = withErrorTracker(ctx, a.errorTracker)
		r = r.WithContext(ctx)

		if a.metrics != nil {
			a.metrics.IncInFlight()
			defer a.metrics.DecInFlight()
		}

		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		defer func() {
			if recovered := recover(); recovered != nil {
				if recovered == http.ErrAbortHandler {
					panic(recovered)
				}
				if a.metrics != nil {
					a.metrics.RecordPanic()
				}
				route := ops.RouteGroup(r.URL.Path)
				slog.Error("http handler panic recovered", "requestId", reqID, "routeGroup", route)
				_, _ = a.errorTracker.Capture(ctx, ops.ErrorEvent{
					Source: "server_panic", Level: "fatal", Code: "panic", Route: route,
				})
				if !rec.wroteHeader {
					sendError(rec, http.StatusInternalServerError, "internal_error", "Не удалось выполнить запрос.", "")
				}
			}

			duration := time.Since(start)
			if a.metrics != nil {
				a.metrics.ObserveHTTP(r.URL.Path, r.Method, rec.status, duration)
			}
			a.logAccess(r, reqID, rec.status, rec.bytes, duration)
		}()

		next.ServeHTTP(rec, r)
	})
}

func (a *opsAPI) logAccess(r *http.Request, reqID string, status int, bytes int64, duration time.Duration) {
	level := slog.LevelInfo
	switch {
	case status >= 500:
		level = slog.LevelError
	case status == http.StatusTooManyRequests || duration >= 2*time.Second:
		level = slog.LevelWarn
	case r.URL.Path == prefix+"/health" && status == http.StatusOK:
		// Docker healthcheck polls /api/v1/health every 15s; keep normal 200 pings at DEBUG to avoid log noise.
		level = slog.LevelDebug
	}
	if !slog.Default().Enabled(r.Context(), level) {
		return
	}
	slog.LogAttrs(r.Context(), level, "http_access",
		slog.String("requestId", reqID),
		slog.String("method", ops.NormalizeMethod(r.Method)),
		slog.String("routeGroup", ops.RouteGroup(r.URL.Path)),
		slog.Int("status", status),
		slog.Int64("bytes", bytes),
		slog.Float64("durationMs", float64(duration.Microseconds())/1000.0),
	)
}

func clientIP(r *http.Request) string {
	peer, err := netip.ParseAddrPort(r.RemoteAddr)
	if err != nil {
		return ""
	}
	addr := peer.Addr().Unmap()
	// Caddy is the only ingress to the production app's loopback listener.
	// It overwrites X-Forwarded-For with one address. Ignore chains and non-IP values.
	if addr.IsLoopback() {
		if forwarded := r.Header.Values("X-Forwarded-For"); len(forwarded) == 1 {
			if ip, err := netip.ParseAddr(strings.TrimSpace(forwarded[0])); err == nil && ip.Zone() == "" {
				return ip.Unmap().String()
			}
		}
	}
	return addr.WithZone("").String()
}

func (a *opsAPI) protectOps(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if len(r.Header.Values("Origin")) != 0 {
			sendError(w, http.StatusForbidden, "forbidden_origin", "Заголовок Origin не допускается для этого маршрута.", "")
			return
		}
		if a.opsToken != "" {
			token := bearerCredential(r.Header.Values("Authorization"))
			if len(token) != len(a.opsToken) || subtle.ConstantTimeCompare([]byte(token), []byte(a.opsToken)) != 1 {
				w.Header().Set("WWW-Authenticate", `Bearer realm="checkin-ops"`)
				sendError(w, http.StatusUnauthorized, "unauthorized", "Требуется токен мониторинга.", "")
				return
			}
			next.ServeHTTP(w, r)
			return
		}
		// Without OPS_HEALTH_TOKEN, restrict strictly to direct loopback calls (reject Caddy-proxied requests).
		if hasProxyHeaders(r) {
			sendError(w, http.StatusForbidden, "ops_local_only", "Проверка доступна только с локального хоста.", "")
			return
		}
		peer, err := netip.ParseAddrPort(r.RemoteAddr)
		if err != nil || !peer.Addr().Unmap().IsLoopback() {
			sendError(w, http.StatusForbidden, "ops_local_only", "Проверка доступна только с локального хоста.", "")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func hasProxyHeaders(r *http.Request) bool {
	for _, h := range []string{"X-Forwarded-For", "X-Forwarded-Host", "X-Forwarded-Proto", "Forwarded"} {
		if strings.TrimSpace(r.Header.Get(h)) != "" {
			return true
		}
	}
	return false
}

func bearerCredential(headers []string) string {
	if len(headers) != 1 {
		return ""
	}
	scheme, token, ok := strings.Cut(headers[0], " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return ""
	}
	return strings.TrimSpace(token)
}

type deepHealthSQLite struct {
	Status      string  `json:"status"`
	LatencyMs   float64 `json:"latencyMs"`
	JournalMode string  `json:"journalMode,omitempty"`
	Error       string  `json:"error,omitempty"`
}

type deepHealthResponse struct {
	Operator        operatorMetrics            `json:"operator"`
	Status          string                     `json:"status"` // "ok" | "degraded"
	CheckedAt       string                     `json:"checkedAt"`
	SQLite          deepHealthSQLite           `json:"sqlite"`
	Reminders       reminders.RuntimeHealth    `json:"reminders"`
	TelegramPoller  ops.PollerHealth           `json:"telegramPoller"`
	Workers         []ops.WorkerStatus         `json:"workers"`
	OpenErrorIssues int64                      `json:"openErrorIssues"`
	GoldenSignals   *ops.GoldenSignalsSnapshot `json:"goldenSignals,omitempty"`
	Goroutines      int                        `json:"goroutines"`
}

func (a *opsAPI) backgroundHealth() (reminders.RuntimeHealth, ops.PollerHealth, []ops.WorkerStatus) {
	if a.processHealth != nil {
		return a.processHealth.Health()
	}
	return a.reminders.RuntimeHealth(), a.poller.Snapshot(), a.watchdog.Snapshot()
}

func (a *opsAPI) buildDeepHealth(ctx context.Context) (deepHealthResponse, bool) {
	now := time.Now().UTC()
	dbCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	dbStart := time.Now()
	journalMode, dbErr := a.store.HealthCheck(dbCtx)
	dbLatencyMs := float64(time.Since(dbStart).Microseconds()) / 1000.0

	sqliteCheck := deepHealthSQLite{
		Status:      "ok",
		LatencyMs:   dbLatencyMs,
		JournalMode: journalMode,
	}
	healthy := true
	if dbErr != nil {
		sqliteCheck.Status = "error"
		sqliteCheck.Error = "sqlite_check_failed"
		healthy = false
	}

	remHealth, pollHealth, workers := a.backgroundHealth()
	if remHealth.Enabled && (remHealth.Stale || remHealth.ConsecutiveErrors >= 3) {
		healthy = false
	}
	if pollHealth.Enabled && (pollHealth.Stale || pollHealth.ConsecutiveErrors >= 3) {
		healthy = false
	}
	for _, worker := range workers {
		if worker.Status != "ok" && worker.Status != "disabled" {
			healthy = false
		}
	}

	var openIssues int64
	if dbErr == nil {
		if count, err := a.store.OpenErrorIssueCount(dbCtx); err == nil {
			openIssues = count
		}
	}

	var golden *ops.GoldenSignalsSnapshot
	if a.metrics != nil {
		snap := a.metrics.Snapshot(a.store.Database())
		golden = &snap
	}

	status := "ok"
	if !healthy {
		status = "degraded"
	}
	return deepHealthResponse{
		Operator:        a.operatorMetrics(dbCtx),
		Status:          status,
		CheckedAt:       now.Format(time.RFC3339),
		SQLite:          sqliteCheck,
		Reminders:       remHealth,
		TelegramPoller:  pollHealth,
		Workers:         workers,
		OpenErrorIssues: openIssues,
		GoldenSignals:   golden,
		Goroutines:      runtime.NumGoroutine(),
	}, healthy
}

func (a *opsAPI) deepHealth(w http.ResponseWriter, r *http.Request) {
	report, healthy := a.buildDeepHealth(r.Context())
	code := http.StatusOK
	if !healthy {
		code = http.StatusServiceUnavailable
	}
	sendJSON(w, code, report)
}

func (a *opsAPI) metricsHandler(w http.ResponseWriter, r *http.Request) {
	if a.metrics == nil {
		sendError(w, http.StatusServiceUnavailable, "metrics_unavailable", "Метрики отключены.", "")
		return
	}
	operator := a.operatorMetrics(r.Context())
	if r.URL.Query().Get("format") == "json" || strings.Contains(r.Header.Get("Accept"), "application/json") {
		sendJSON(w, http.StatusOK, struct {
			ops.GoldenSignalsSnapshot
			Operator operatorMetrics `json:"operator"`
		}{a.metrics.Snapshot(a.store.Database()), operator})
		return
	}
	_, _, workers := a.backgroundHealth()
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	w.WriteHeader(http.StatusOK)
	a.metrics.WritePrometheus(w, a.store.Database(), workers)
	operator.writePrometheus(w)
}

// requestWindowLimiter caps requests per key in a one-minute window.
type requestWindowLimiter struct {
	mu      sync.Mutex
	buckets map[string]*ipWindow
}

type ipWindow struct {
	windowStart time.Time
	count       int
}

const (
	clientErrorLimitPerMin = 20
	webVitalLimitPerMin    = 60
	clientErrorMaxBody     = 8 << 10
	clientErrorMaxIPs      = 1024
)

func (l *requestWindowLimiter) allow(key string, now time.Time, limit int) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.buckets == nil {
		l.buckets = make(map[string]*ipWindow)
	}
	if len(l.buckets) >= clientErrorMaxIPs {
		for k, b := range l.buckets {
			if now.Sub(b.windowStart) >= time.Minute {
				delete(l.buckets, k)
			}
		}
		if len(l.buckets) >= clientErrorMaxIPs {
			return false
		}
	}
	b := l.buckets[key]
	if b == nil || now.Sub(b.windowStart) >= time.Minute {
		l.buckets[key] = &ipWindow{windowStart: now, count: 1}
		return true
	}
	if b.count >= limit {
		return false
	}
	b.count++
	return true
}

func (a *opsAPI) reportClientError(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ops.WebVital
		Source string `json:"source"`
		Kind   string `json:"kind"`

		// Older clients still send these fields. Decode them for compatibility and discard them.
		Message   json.RawMessage `json:"message"`
		Stack     json.RawMessage `json:"stack"`
		Route     json.RawMessage `json:"route"`
		Release   json.RawMessage `json:"release"`
		Platform  json.RawMessage `json:"platform"`
		TgVersion json.RawMessage `json:"tgVersion"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, clientErrorMaxBody), &input) {
		return
	}

	if input.Name != "" || input.Value != nil || input.Rating != "" || input.RuntimeMode != "" {
		if !a.webVitalLimit.allow(clientIP(r), time.Now(), webVitalLimitPerMin) {
			w.Header().Set("Retry-After", "60")
			sendError(w, http.StatusTooManyRequests, "rate_limited", "Слишком много метрик производительности.", "")
			return
		}
		if input.Source != "" || input.Kind != "" || input.Message != nil || input.Stack != nil ||
			input.Route != nil || input.Release != nil || input.Platform != nil || input.TgVersion != nil ||
			!a.metrics.RecordWebVital(input.WebVital) {
			sendError(w, http.StatusBadRequest, "validation_error", "Некорректная метрика производительности.", "")
			return
		}
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if !a.clientErrLimit.allow(clientIP(r), time.Now(), clientErrorLimitPerMin) {
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "rate_limited", "Слишком много отчётов об ошибках.", "")
		return
	}

	source := strings.TrimSpace(input.Source)
	if source != "web" && source != "miniapp" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите источник web или miniapp.", "source")
		return
	}
	kind := strings.TrimSpace(input.Kind)
	switch kind {
	case "error", "unhandledrejection", "render", "api_5xx":
	default:
		sendError(w, http.StatusBadRequest, "validation_error", "Некорректный тип ошибки.", "kind")
		return
	}
	if _, err := a.errorTracker.Capture(r.Context(), ops.ErrorEvent{
		Source: source,
		Code:   kind,
	}); err != nil {
		slog.Warn("capture client error failed", "requestId", ops.RequestID(r.Context()))
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a adminRoutes) opsOverview(w http.ResponseWriter, r *http.Request) {
	report, _ := a.ops.buildDeepHealth(r.Context())
	w.Header().Set("Cache-Control", "no-store")
	sendJSON(w, http.StatusOK, struct {
		deepHealthResponse
		Host *hostSnapshot `json:"host,omitempty"`
	}{report, readHostSnapshot("/run/checkin-dashboard/status.json")})
}

func (a adminRoutes) errorIssues(w http.ResponseWriter, r *http.Request) {
	status := strings.TrimSpace(r.URL.Query().Get("status"))
	switch status {
	case "", "all", "open", "resolved", "ignored":
	default:
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите статус open, resolved, ignored или all.", "status")
		return
	}
	limit := 50
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > 200 {
			sendError(w, http.StatusBadRequest, "validation_error", "Лимит должен быть от 1 до 200.", "limit")
			return
		}
		limit = parsed
	}
	items, err := a.store.ListErrorIssues(r.Context(), status, limit)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Items []store.ErrorIssue `json:"items"`
	}{Items: items})
}

func (a adminRoutes) updateErrorIssue(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input struct {
		Status store.ErrorIssueStatus `json:"status"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	switch input.Status {
	case store.ErrorIssueOpen, store.ErrorIssueResolved, store.ErrorIssueIgnored:
	default:
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите статус open, resolved или ignored.", "status")
		return
	}
	updated, err := a.store.UpdateErrorIssueStatus(r.Context(), id, input.Status)
	if errors.Is(err, store.ErrNotFound) {
		sendError(w, http.StatusNotFound, "not_found", "Группа ошибок не найдена.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, updated)
}

// parseMetaHelper ensures JSON validity if callers inspect error metadata.
var _ = json.Valid
