package ops

import (
	"database/sql"
	"io"
	"math"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"
)

// latencyBuckets are Prometheus-standard HTTP latency upper bounds in seconds.
var latencyBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}

const (
	sliWindowBuckets  = 5 // 5 one-minute rolling buckets for 5m 5xx SLI
	sliBucketDuration = time.Minute
)

type sliMinuteBucket struct {
	minute   int64
	total    uint64
	errors5x uint64
}

// Metrics tracks the Four Golden Signals (Latency, Traffic, Errors, Saturation)
// with bounded label cardinality, backed by an isolated Prometheus registry.
type Metrics struct {
	startedAt time.Time
	clock     func() time.Time

	registry *prometheus.Registry

	inFlight    atomic.Int64
	pdfInFlight atomic.Int64
	maxInFlight atomic.Int64

	httpRequestsTotal    *prometheus.CounterVec
	httpDurationSeconds  *prometheus.HistogramVec
	httpPanicsTotal      prometheus.Counter
	telegramPollErrors   prometheus.Counter
	reminderErrors       prometheus.Counter
	clientErrorsTotal    *prometheus.CounterVec
	webVitalReportsTotal *prometheus.CounterVec
	webVitalValueTotal   *prometheus.CounterVec

	mu             sync.Mutex
	totalRequests  uint64
	errors5xxTotal uint64
	sli            [sliWindowBuckets]sliMinuteBucket
}

func NewMetrics(clock func() time.Time) *Metrics {
	if clock == nil {
		clock = time.Now
	}
	registry := prometheus.NewRegistry()
	m := &Metrics{
		startedAt: clock().UTC(),
		clock:     clock,
		registry:  registry,
	}
	m.httpRequestsTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "checkin_http_requests_total",
		Help: "Total HTTP requests by route group, method, and status class.",
	}, []string{"route_group", "method", "status_class"})
	m.httpDurationSeconds = prometheus.NewHistogramVec(prometheus.HistogramOpts{
		Name:    "checkin_http_request_duration_seconds",
		Help:    "HTTP request duration histogram.",
		Buckets: latencyBuckets,
	}, []string{"route_group", "method"})
	m.httpPanicsTotal = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "checkin_http_panics_total",
		Help: "Total recovered HTTP handler panics.",
	})
	m.telegramPollErrors = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "checkin_telegram_poll_errors_total",
		Help: "Total Telegram bot polling errors.",
	})
	m.reminderErrors = prometheus.NewCounter(prometheus.CounterOpts{
		Name: "checkin_reminder_check_errors_total",
		Help: "Total reminder check cycle errors.",
	})
	m.clientErrorsTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "checkin_client_errors_total",
		Help: "Total reported client errors by source.",
	}, []string{"source"})
	m.webVitalReportsTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "checkin_web_vital_reports_total",
		Help: "Sampled Web Vitals reports.",
	}, []string{"name", "rating", "runtime_mode"})
	m.webVitalValueTotal = prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "checkin_web_vital_value_total",
		Help: "Sum of sampled values in milliseconds or unitless CLS.",
	}, []string{"name", "rating", "runtime_mode"})

	registry.MustRegister(
		m.httpRequestsTotal,
		m.httpDurationSeconds,
		m.httpPanicsTotal,
		m.telegramPollErrors,
		m.reminderErrors,
		m.clientErrorsTotal,
		m.webVitalReportsTotal,
		m.webVitalValueTotal,
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "checkin_http_in_flight_requests",
			Help: "Current in-flight HTTP requests.",
		}, func() float64 { return float64(m.inFlight.Load()) }),
		prometheus.NewGaugeFunc(prometheus.GaugeOpts{
			Name: "checkin_pdf_worker_in_flight",
			Help: "Current in-flight PDF processing jobs.",
		}, func() float64 { return float64(m.pdfInFlight.Load()) }),
	)
	// Pre-initialize client error sources so zero-values are exported.
	m.clientErrorsTotal.WithLabelValues("web")
	m.clientErrorsTotal.WithLabelValues("miniapp")
	return m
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

func (m *Metrics) RecordPanic()             { m.httpPanicsTotal.Inc() }
func (m *Metrics) RecordTelegramPollError() { m.telegramPollErrors.Inc() }
func (m *Metrics) RecordReminderError()     { m.reminderErrors.Inc() }
func (m *Metrics) RecordClientError(source string) {
	if source == "miniapp" {
		m.clientErrorsTotal.WithLabelValues("miniapp").Inc()
	} else {
		m.clientErrorsTotal.WithLabelValues("web").Inc()
	}
}

func (m *Metrics) ObserveHTTP(path, method string, status int, duration time.Duration) {
	group := RouteGroup(path)
	normMethod := NormalizeMethod(method)
	class := statusClass(status)
	secs := math.Max(0, duration.Seconds())
	nowMinute := m.clock().UTC().Unix() / int64(sliBucketDuration.Seconds())

	m.httpRequestsTotal.WithLabelValues(group, normMethod, class).Inc()
	m.httpDurationSeconds.WithLabelValues(group, normMethod).Observe(secs)

	m.mu.Lock()
	m.totalRequests++
	if status >= 500 {
		m.errors5xxTotal++
	}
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
	m.mu.Unlock()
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

func metricLabel(metric *dto.Metric, name string) string {
	for _, pair := range metric.GetLabel() {
		if pair.GetName() == name {
			return pair.GetValue()
		}
	}
	return ""
}

func familyCounterValue(family *dto.MetricFamily) uint64 {
	var total uint64
	for _, metric := range family.GetMetric() {
		total += uint64(metric.GetCounter().GetValue())
	}
	return total
}

func (m *Metrics) Snapshot(db *sql.DB) GoldenSignalsSnapshot {
	now := m.clock().UTC()
	nowMinute := now.Unix() / int64(sliBucketDuration.Seconds())

	families, _ := m.registry.Gather()

	var (
		panicsTotal        uint64
		telegramPollErrors uint64
		reminderErrors     uint64
		mergedCount        uint64
	)
	clientErrors := map[string]uint64{"web": 0, "miniapp": 0}
	mergedBuckets := make([]uint64, len(latencyBuckets)+1)

	for _, family := range families {
		switch family.GetName() {
		case "checkin_http_request_duration_seconds":
			for _, metric := range family.GetMetric() {
				hist := metric.GetHistogram()
				mergedCount += hist.GetSampleCount()
				for _, bucket := range hist.GetBucket() {
					idx := len(latencyBuckets)
					if upper := bucket.GetUpperBound(); !math.IsInf(upper, 1) {
						idx = -1
						for i, bound := range latencyBuckets {
							if upper == bound {
								idx = i
								break
							}
						}
						if idx < 0 {
							continue
						}
					}
					mergedBuckets[idx] += bucket.GetCumulativeCount()
				}
			}
		case "checkin_http_panics_total":
			panicsTotal = familyCounterValue(family)
		case "checkin_telegram_poll_errors_total":
			telegramPollErrors = familyCounterValue(family)
		case "checkin_reminder_check_errors_total":
			reminderErrors = familyCounterValue(family)
		case "checkin_client_errors_total":
			for _, metric := range family.GetMetric() {
				if source := metricLabel(metric, "source"); source != "" {
					clientErrors[source] = uint64(metric.GetCounter().GetValue())
				}
			}
		}
	}

	m.mu.Lock()
	totalReq := m.totalRequests
	total5xx := m.errors5xxTotal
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
		PanicsTotal:        panicsTotal,
		TelegramPollErrors: telegramPollErrors,
		ReminderErrors:     reminderErrors,
		ClientErrors:       clientErrors,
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

type scrapeCollector struct {
	now     time.Time
	snap    GoldenSignalsSnapshot
	workers []WorkerStatus
}

func (scrapeCollector) Describe(chan<- *prometheus.Desc) {}

func (c scrapeCollector) Collect(ch chan<- prometheus.Metric) {
	constGauge := func(name, help string, value float64) {
		ch <- prometheus.MustNewConstMetric(
			prometheus.NewDesc(name, help, nil, nil),
			prometheus.GaugeValue,
			value,
		)
	}
	constCounter := func(name, help string, value float64) {
		ch <- prometheus.MustNewConstMetric(
			prometheus.NewDesc(name, help, nil, nil),
			prometheus.CounterValue,
			value,
		)
	}

	constGauge("checkin_uptime_seconds", "Process uptime in seconds.", float64(c.snap.UptimeSeconds))
	constGauge("checkin_http_5xx_ratio_5m", "Rolling 5-minute ratio of HTTP 5xx responses.", c.snap.Window5mErrorRatio)
	constGauge("checkin_http_requests_5m", "Rolling 5-minute user-facing HTTP request count.", float64(c.snap.Window5mRequests))
	constGauge("checkin_http_errors_5xx_5m", "Rolling 5-minute user-facing HTTP 5xx count.", float64(c.snap.Window5mErrors5xx))
	constGauge("checkin_go_goroutines", "Number of active goroutines.", float64(c.snap.Goroutines))
	constGauge("checkin_go_mem_heap_alloc_bytes", "Allocated heap bytes.", float64(c.snap.HeapAllocBytes))

	if c.snap.DB != nil {
		constGauge("checkin_db_open_connections", "Open SQLite connections.", float64(c.snap.DB.OpenConnections))
		constGauge("checkin_db_in_use_connections", "In-use SQLite connections.", float64(c.snap.DB.InUse))
		constCounter("checkin_db_wait_count_total", "Total SQLite connection pool waits.", float64(c.snap.DB.WaitCount))
		constCounter("checkin_db_wait_duration_seconds_total", "Cumulative SQLite pool wait duration.", c.snap.DB.WaitDurationMs/1000)
	}

	if len(c.workers) > 0 {
		healthyDesc := prometheus.NewDesc(
			"checkin_watchdog_worker_healthy",
			"Whether a background worker is healthy (1=ok, 0=stale/exited).",
			[]string{"worker"}, nil,
		)
		beatDesc := prometheus.NewDesc(
			"checkin_watchdog_worker_beat_age_seconds",
			"Seconds since last worker heartbeat.",
			[]string{"worker"}, nil,
		)
		for _, ws := range c.workers {
			healthy := 0.0
			if ws.Status == "ok" || ws.Status == "disabled" {
				healthy = 1
			}
			ch <- prometheus.MustNewConstMetric(healthyDesc, prometheus.GaugeValue, healthy, ws.Name)
			if ws.LastBeatUnix > 0 {
				age := math.Max(0, float64(c.now.Unix()-ws.LastBeatUnix))
				ch <- prometheus.MustNewConstMetric(beatDesc, prometheus.GaugeValue, age, ws.Name)
			}
		}
	}
}

// WritePrometheus renders Four Golden Signals + Watchdog state in Prometheus text exposition 0.0.4 format.
func (m *Metrics) WritePrometheus(w io.Writer, db *sql.DB, workers []WorkerStatus) {
	now := m.clock().UTC()
	snap := m.Snapshot(db)

	scrapeRegistry := prometheus.NewRegistry()
	scrapeRegistry.MustRegister(scrapeCollector{now: now, snap: snap, workers: workers})

	gatherers := prometheus.Gatherers{m.registry, scrapeRegistry}
	families, err := gatherers.Gather()
	if err != nil && len(families) == 0 {
		return
	}

	encoder := expfmt.NewEncoder(w, expfmt.NewFormat(expfmt.TypeTextPlain))
	for _, family := range families {
		if err := encoder.Encode(family); err != nil {
			return
		}
	}
}
