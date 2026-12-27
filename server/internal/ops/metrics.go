package ops

import (
	"database/sql"
	"fmt"
	"io"
	"math"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// latencyBuckets are Prometheus-standard HTTP latency upper bounds in seconds.
var latencyBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

const (
	sliWindowBuckets  = 5 // 5 one-minute rolling buckets for 5m 5xx SLI
	sliBucketDuration = time.Minute
)

type routeMetricKey struct {
	group  string
	method string
}

type routeLatency struct {
	buckets []uint64 // len == len(latencyBuckets) + 1 (last is +Inf)
	sum     float64
	count   uint64
}

type statusKey struct {
	group       string
	method      string
	statusClass string
}

type sliMinuteBucket struct {
	minute   int64
	total    uint64
	errors5x uint64
}

// Metrics tracks the Four Golden Signals (Latency, Traffic, Errors, Saturation)
// with bounded label cardinality and zero external dependencies.
type Metrics struct {
	startedAt time.Time
	clock     func() time.Time

	inFlight    atomic.Int64
	maxInFlight atomic.Int64
	pdfInFlight atomic.Int64

	panicsTotal        atomic.Uint64
	telegramPollErrors atomic.Uint64
	reminderErrors     atomic.Uint64
	clientErrorsWeb    atomic.Uint64
	clientErrorsMini   atomic.Uint64

	mu        sync.Mutex
	requests  map[statusKey]uint64
	latency   map[routeMetricKey]*routeLatency
	sli       [sliWindowBuckets]sliMinuteBucket
	webVitals map[webVitalLabels]webVitalTotal
}

func NewMetrics(clock func() time.Time) *Metrics {
	if clock == nil {
		clock = time.Now
	}
	return &Metrics{
		startedAt: clock().UTC(),
		clock:     clock,
		requests:  make(map[statusKey]uint64),
		latency:   make(map[routeMetricKey]*routeLatency),
		webVitals: make(map[webVitalLabels]webVitalTotal),
	}
}

func RouteGroup(path string) string {
	switch {
	case path == "/api/v1/ready" || path == "/api/v1/health" || path == "/api/v1/health/deep" || path == "/api/v1/metrics":
		return "ops"
	case path == "/api/v1/mcp":
		return "mcp"
	case strings.HasPrefix(path, "/api/v1/hooks/"):
		return "hooks"
	case strings.HasPrefix(path, "/api/v1/auth/"):
		return "auth"
	case strings.HasPrefix(path, "/api/v1/admin/"):
		return "admin"
	case path == "/api/v1/client-errors":
		return "client_errors"
	case strings.HasPrefix(path, "/api/"):
		return "api"
	case strings.HasPrefix(path, "/v/"):
		return "dossier"
	case strings.HasPrefix(path, "/assets/"):
		return "assets"
	default:
		return "static"
	}
}

func NormalizeMethod(method string) string {
	switch method {
	case "GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS":
		return method
	default:
		return "OTHER"
	}
}

func statusClass(status int) string {
	switch {
	case status >= 500:
		return "5xx"
	case status >= 400:
		return "4xx"
	case status >= 300:
		return "3xx"
	case status >= 200:
		return "2xx"
	default:
		return "1xx"
	}
}

func (m *Metrics) IncInFlight() {
	cur := m.inFlight.Add(1)
	for {
		prev := m.maxInFlight.Load()
		if cur <= prev || m.maxInFlight.CompareAndSwap(prev, cur) {
			break
		}
	}
}

func (m *Metrics) DecInFlight() {
	m.inFlight.Add(-1)
}

func (m *Metrics) IncPDFInFlight() { m.pdfInFlight.Add(1) }
func (m *Metrics) DecPDFInFlight() { m.pdfInFlight.Add(-1) }

func (m *Metrics) RecordPanic()             { m.panicsTotal.Add(1) }
func (m *Metrics) RecordTelegramPollError() { m.telegramPollErrors.Add(1) }
func (m *Metrics) RecordReminderError()     { m.reminderErrors.Add(1) }
func (m *Metrics) RecordClientError(source string) {
	if source == "miniapp" {
		m.clientErrorsMini.Add(1)
	} else {
		m.clientErrorsWeb.Add(1)
	}
}

func (m *Metrics) ObserveHTTP(path, method string, status int, duration time.Duration) {
	group := RouteGroup(path)
	normMethod := NormalizeMethod(method)
	class := statusClass(status)
	secs := math.Max(0, duration.Seconds())
	nowMinute := m.clock().UTC().Unix() / int64(sliBucketDuration.Seconds())

	m.mu.Lock()
	defer m.mu.Unlock()

	m.requests[statusKey{group: group, method: normMethod, statusClass: class}]++

	lk := routeMetricKey{group: group, method: normMethod}
	rl := m.latency[lk]
	if rl == nil {
		rl = &routeLatency{buckets: make([]uint64, len(latencyBuckets)+1)}
		m.latency[lk] = rl
	}
	rl.count++
	rl.sum += secs
	for i, bound := range latencyBuckets {
		if secs <= bound {
			rl.buckets[i]++
		}
	}
	rl.buckets[len(latencyBuckets)]++

	// Exclude internal health/metrics endpoints from public user-facing 5xx SLI ratio.
	if group != "ops" {
		slot := int(nowMinute % sliWindowBuckets)
		if slot < 0 {
			slot += sliWindowBuckets
		}
		if m.sli[slot].minute != nowMinute {
			m.sli[slot] = sliMinuteBucket{minute: nowMinute}
		}
		m.sli[slot].total++
		if status >= 500 {
			m.sli[slot].errors5x++
		}
	}
}

type GoldenSignalsSnapshot struct {
	UptimeSeconds      int64             `json:"uptimeSeconds"`
	TotalRequests      uint64            `json:"totalRequests"`
	Errors5xxTotal     uint64            `json:"errors5xxTotal"`
	PanicsTotal        uint64            `json:"panicsTotal"`
	TelegramPollErrors uint64            `json:"telegramPollErrors"`
	ReminderErrors     uint64            `json:"reminderErrors"`
	ClientErrors       map[string]uint64 `json:"clientErrors"`
	Window5mRequests   uint64            `json:"window5mRequests"`
	Window5mErrors5xx  uint64            `json:"window5mErrors5xx"`
	Window5mErrorRatio float64           `json:"window5mErrorRatio"`
	InFlightRequests   int64             `json:"inFlightRequests"`
	MaxInFlight        int64             `json:"maxInFlightRequests"`
	PDFInFlight        int64             `json:"pdfInFlight"`
	LatencyP50Ms       float64           `json:"latencyP50Ms"`
	LatencyP95Ms       float64           `json:"latencyP95Ms"`
	LatencyP99Ms       float64           `json:"latencyP99Ms"`
	Goroutines         int               `json:"goroutines"`
	HeapAllocBytes     uint64            `json:"heapAllocBytes"`
	DB                 *DBStatsSnapshot  `json:"db,omitempty"`
}

type DBStatsSnapshot struct {
	OpenConnections int     `json:"openConnections"`
	InUse           int     `json:"inUse"`
	Idle            int     `json:"idle"`
	WaitCount       int64   `json:"waitCount"`
	WaitDurationMs  float64 `json:"waitDurationMs"`
}

func (m *Metrics) Snapshot(db *sql.DB) GoldenSignalsSnapshot {
	now := m.clock().UTC()
	nowMinute := now.Unix() / int64(sliBucketDuration.Seconds())

	m.mu.Lock()
	var totalReq, total5xx uint64
	for k, c := range m.requests {
		totalReq += c
		if k.statusClass == "5xx" {
			total5xx += c
		}
	}
	mergedBuckets := make([]uint64, len(latencyBuckets)+1)
	var mergedCount uint64
	for _, rl := range m.latency {
		mergedCount += rl.count
		for i := range mergedBuckets {
			mergedBuckets[i] += rl.buckets[i]
		}
	}
	var wTotal, w5xx uint64
	for _, b := range m.sli {
		if b.minute > nowMinute-sliWindowBuckets && b.minute <= nowMinute {
			wTotal += b.total
			w5xx += b.errors5x
		}
	}
	m.mu.Unlock()

	var ratio float64
	if wTotal > 0 {
		ratio = float64(w5xx) / float64(wTotal)
	}

	var mem runtime.MemStats
	runtime.ReadMemStats(&mem)

	snap := GoldenSignalsSnapshot{
		UptimeSeconds:      int64(math.Max(0, now.Sub(m.startedAt).Seconds())),
		TotalRequests:      totalReq,
		Errors5xxTotal:     total5xx,
		PanicsTotal:        m.panicsTotal.Load(),
		TelegramPollErrors: m.telegramPollErrors.Load(),
		ReminderErrors:     m.reminderErrors.Load(),
		ClientErrors: map[string]uint64{
			"web":     m.clientErrorsWeb.Load(),
			"miniapp": m.clientErrorsMini.Load(),
		},
		Window5mRequests:   wTotal,
		Window5mErrors5xx:  w5xx,
		Window5mErrorRatio: math.Round(ratio*100000) / 100000,
		InFlightRequests:   m.inFlight.Load(),
		MaxInFlight:        m.maxInFlight.Load(),
		PDFInFlight:        m.pdfInFlight.Load(),
		LatencyP50Ms:       histogramQuantileMs(mergedBuckets, mergedCount, 0.50),
		LatencyP95Ms:       histogramQuantileMs(mergedBuckets, mergedCount, 0.95),
		LatencyP99Ms:       histogramQuantileMs(mergedBuckets, mergedCount, 0.99),
		Goroutines:         runtime.NumGoroutine(),
		HeapAllocBytes:     mem.HeapAlloc,
	}
	if db != nil {
		st := db.Stats()
		snap.DB = &DBStatsSnapshot{
			OpenConnections: st.OpenConnections,
			InUse:           st.InUse,
			Idle:            st.Idle,
			WaitCount:       st.WaitCount,
			WaitDurationMs:  math.Round(st.WaitDuration.Seconds()*1000*100) / 100,
		}
	}
	return snap
}

func histogramQuantileMs(buckets []uint64, total uint64, q float64) float64 {
	if total == 0 {
		return 0
	}
	target := uint64(math.Ceil(float64(total) * q))
	if target == 0 {
		target = 1
	}
	for i, upper := range latencyBuckets {
		if buckets[i] >= target {
			return math.Round(upper*1000*100) / 100
		}
	}
	return math.Round(latencyBuckets[len(latencyBuckets)-1]*1000*100) / 100
}

// WritePrometheus renders Four Golden Signals + Watchdog state in Prometheus text exposition 0.0.4 format.
func (m *Metrics) WritePrometheus(w io.Writer, db *sql.DB, workers []WorkerStatus) {
	now := m.clock().UTC()
	snap := m.Snapshot(db)

	m.mu.Lock()
	reqKeys := make([]statusKey, 0, len(m.requests))
	for k := range m.requests {
		reqKeys = append(reqKeys, k)
	}
	sort.Slice(reqKeys, func(i, j int) bool {
		if reqKeys[i].group != reqKeys[j].group {
			return reqKeys[i].group < reqKeys[j].group
		}
		if reqKeys[i].method != reqKeys[j].method {
			return reqKeys[i].method < reqKeys[j].method
		}
		return reqKeys[i].statusClass < reqKeys[j].statusClass
	})
	reqCopy := make(map[statusKey]uint64, len(m.requests))
	for _, k := range reqKeys {
		reqCopy[k] = m.requests[k]
	}

	latKeys := make([]routeMetricKey, 0, len(m.latency))
	for k := range m.latency {
		latKeys = append(latKeys, k)
	}
	sort.Slice(latKeys, func(i, j int) bool {
		if latKeys[i].group != latKeys[j].group {
			return latKeys[i].group < latKeys[j].group
		}
		return latKeys[i].method < latKeys[j].method
	})
	latCopy := make(map[routeMetricKey]routeLatency, len(m.latency))
	for _, k := range latKeys {
		src := m.latency[k]
		cp := routeLatency{
			buckets: append([]uint64(nil), src.buckets...),
			sum:     src.sum,
			count:   src.count,
		}
		latCopy[k] = cp
	}
	m.mu.Unlock()

	fmt.Fprintf(w, "# HELP checkin_uptime_seconds Process uptime in seconds.\n")
	fmt.Fprintf(w, "# TYPE checkin_uptime_seconds gauge\n")
	fmt.Fprintf(w, "checkin_uptime_seconds %d\n", snap.UptimeSeconds)

	fmt.Fprintf(w, "# HELP checkin_http_requests_total Total HTTP requests by route group, method, and status class.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_requests_total counter\n")
	for _, k := range reqKeys {
		fmt.Fprintf(w, "checkin_http_requests_total{route_group=%q,method=%q,status_class=%q} %d\n",
			k.group, k.method, k.statusClass, reqCopy[k])
	}

	fmt.Fprintf(w, "# HELP checkin_http_request_duration_seconds HTTP request duration histogram.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_request_duration_seconds histogram\n")
	for _, k := range latKeys {
		rl := latCopy[k]
		for i, bound := range latencyBuckets {
			fmt.Fprintf(w, "checkin_http_request_duration_seconds_bucket{route_group=%q,method=%q,le=%q} %d\n",
				k.group, k.method, strconv.FormatFloat(bound, 'f', -1, 64), rl.buckets[i])
		}
		fmt.Fprintf(w, "checkin_http_request_duration_seconds_bucket{route_group=%q,method=%q,le=\"+Inf\"} %d\n",
			k.group, k.method, rl.buckets[len(latencyBuckets)])
		fmt.Fprintf(w, "checkin_http_request_duration_seconds_sum{route_group=%q,method=%q} %.6f\n",
			k.group, k.method, rl.sum)
		fmt.Fprintf(w, "checkin_http_request_duration_seconds_count{route_group=%q,method=%q} %d\n",
			k.group, k.method, rl.count)
	}

	fmt.Fprintf(w, "# HELP checkin_http_5xx_ratio_5m Rolling 5-minute ratio of HTTP 5xx responses.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_5xx_ratio_5m gauge\n")
	fmt.Fprintf(w, "checkin_http_5xx_ratio_5m %.6f\n", snap.Window5mErrorRatio)
	fmt.Fprintf(w, "# HELP checkin_http_requests_5m Rolling 5-minute user-facing HTTP request count.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_requests_5m gauge\n")
	fmt.Fprintf(w, "checkin_http_requests_5m %d\n", snap.Window5mRequests)
	fmt.Fprintf(w, "# HELP checkin_http_errors_5xx_5m Rolling 5-minute user-facing HTTP 5xx count.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_errors_5xx_5m gauge\n")
	fmt.Fprintf(w, "checkin_http_errors_5xx_5m %d\n", snap.Window5mErrors5xx)

	fmt.Fprintf(w, "# HELP checkin_http_panics_total Total recovered HTTP handler panics.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_panics_total counter\n")
	fmt.Fprintf(w, "checkin_http_panics_total %d\n", snap.PanicsTotal)

	fmt.Fprintf(w, "# HELP checkin_telegram_poll_errors_total Total Telegram bot polling errors.\n")
	fmt.Fprintf(w, "# TYPE checkin_telegram_poll_errors_total counter\n")
	fmt.Fprintf(w, "checkin_telegram_poll_errors_total %d\n", snap.TelegramPollErrors)

	fmt.Fprintf(w, "# HELP checkin_reminder_check_errors_total Total reminder check cycle errors.\n")
	fmt.Fprintf(w, "# TYPE checkin_reminder_check_errors_total counter\n")
	fmt.Fprintf(w, "checkin_reminder_check_errors_total %d\n", snap.ReminderErrors)

	fmt.Fprintf(w, "# HELP checkin_client_errors_total Total reported client errors by source.\n")
	fmt.Fprintf(w, "# TYPE checkin_client_errors_total counter\n")
	fmt.Fprintf(w, "checkin_client_errors_total{source=\"web\"} %d\n", snap.ClientErrors["web"])
	fmt.Fprintf(w, "checkin_client_errors_total{source=\"miniapp\"} %d\n", snap.ClientErrors["miniapp"])
	m.writeWebVitals(w)

	fmt.Fprintf(w, "# HELP checkin_http_in_flight_requests Current in-flight HTTP requests.\n")
	fmt.Fprintf(w, "# TYPE checkin_http_in_flight_requests gauge\n")
	fmt.Fprintf(w, "checkin_http_in_flight_requests %d\n", snap.InFlightRequests)

	fmt.Fprintf(w, "# HELP checkin_pdf_worker_in_flight Current in-flight PDF processing jobs.\n")
	fmt.Fprintf(w, "# TYPE checkin_pdf_worker_in_flight gauge\n")
	fmt.Fprintf(w, "checkin_pdf_worker_in_flight %d\n", snap.PDFInFlight)

	fmt.Fprintf(w, "# HELP checkin_go_goroutines Number of active goroutines.\n")
	fmt.Fprintf(w, "# TYPE checkin_go_goroutines gauge\n")
	fmt.Fprintf(w, "checkin_go_goroutines %d\n", snap.Goroutines)

	fmt.Fprintf(w, "# HELP checkin_go_mem_heap_alloc_bytes Allocated heap bytes.\n")
	fmt.Fprintf(w, "# TYPE checkin_go_mem_heap_alloc_bytes gauge\n")
	fmt.Fprintf(w, "checkin_go_mem_heap_alloc_bytes %d\n", snap.HeapAllocBytes)

	if snap.DB != nil {
		fmt.Fprintf(w, "# HELP checkin_db_open_connections Open SQLite connections.\n")
		fmt.Fprintf(w, "# TYPE checkin_db_open_connections gauge\n")
		fmt.Fprintf(w, "checkin_db_open_connections %d\n", snap.DB.OpenConnections)
		fmt.Fprintf(w, "# HELP checkin_db_in_use_connections In-use SQLite connections.\n")
		fmt.Fprintf(w, "# TYPE checkin_db_in_use_connections gauge\n")
		fmt.Fprintf(w, "checkin_db_in_use_connections %d\n", snap.DB.InUse)
		fmt.Fprintf(w, "# HELP checkin_db_wait_count_total Total SQLite connection pool waits.\n")
		fmt.Fprintf(w, "# TYPE checkin_db_wait_count_total counter\n")
		fmt.Fprintf(w, "checkin_db_wait_count_total %d\n", snap.DB.WaitCount)
		fmt.Fprintf(w, "# HELP checkin_db_wait_duration_seconds_total Cumulative SQLite pool wait duration.\n")
		fmt.Fprintf(w, "# TYPE checkin_db_wait_duration_seconds_total counter\n")
		fmt.Fprintf(w, "checkin_db_wait_duration_seconds_total %.6f\n", snap.DB.WaitDurationMs/1000)
	}

	if len(workers) > 0 {
		fmt.Fprintf(w, "# HELP checkin_watchdog_worker_healthy Whether a background worker is healthy (1=ok, 0=stale/exited).\n")
		fmt.Fprintf(w, "# TYPE checkin_watchdog_worker_healthy gauge\n")
		for _, ws := range workers {
			healthy := 0
			if ws.Status == "ok" || ws.Status == "disabled" {
				healthy = 1
			}
			fmt.Fprintf(w, "checkin_watchdog_worker_healthy{worker=%q} %d\n", ws.Name, healthy)
		}
		fmt.Fprintf(w, "# HELP checkin_watchdog_worker_beat_age_seconds Seconds since last worker heartbeat.\n")
		fmt.Fprintf(w, "# TYPE checkin_watchdog_worker_beat_age_seconds gauge\n")
		for _, ws := range workers {
			if ws.LastBeatUnix > 0 {
				age := math.Max(0, float64(now.Unix()-ws.LastBeatUnix))
				fmt.Fprintf(w, "checkin_watchdog_worker_beat_age_seconds{worker=%q} %.0f\n", ws.Name, age)
			}
		}
	}
}
