package ops

import (
	"context"
	"log/slog"
	"runtime"
	"sort"
	"sync"
	"time"
)

type WorkerStatus struct {
	InstanceID        string `json:"instanceId,omitempty"`
	Version           string `json:"version,omitempty"`
	Name              string `json:"name"`
	Enabled           bool   `json:"enabled"`
	Running           bool   `json:"running"`
	Status            string `json:"status"` // "ok" | "stale" | "exited" | "disabled"
	LastBeatAt        string `json:"lastBeatAt,omitempty"`
	LastBeatUnix      int64  `json:"-"`
	BeatAgeSeconds    int64  `json:"beatAgeSeconds,omitempty"`
	MaxStaleSeconds   int64  `json:"maxStaleSeconds"`
	LastError         string `json:"lastError,omitempty"`
	ConsecutiveErrors int    `json:"consecutiveErrors"`
	Restarts          int    `json:"restarts"`
}

type watchedWorker struct {
	name              string
	enabled           bool
	running           bool
	exited            bool
	maxStale          time.Duration
	hangExit          time.Duration
	lastBeat          time.Time
	lastError         string
	consecutiveErrors int
	restarts          int
	stalledNotified   bool
	onHangCancel      func()
}

type WatchdogConfig struct {
	CheckInterval time.Duration
	ExitOnHang    bool
	OnFatalHang   func(worker string, age time.Duration)
	OnError       func(worker string, code string)
	Alerter       *Alerter
	Clock         func() time.Time
}

// Watchdog monitors critical background goroutines (Telegram poller, reminder loop, etc.)
// for stalls, unexpected exits, and deadlocks.
type Watchdog struct {
	cfg     WatchdogConfig
	clock   func() time.Time
	mu      sync.Mutex
	workers map[string]*watchedWorker
}

func NewWatchdog(cfg WatchdogConfig) *Watchdog {
	if cfg.CheckInterval <= 0 {
		cfg.CheckInterval = 30 * time.Second
	}
	clock := cfg.Clock
	if clock == nil {
		clock = time.Now
	}
	return &Watchdog{
		cfg:     cfg,
		clock:   clock,
		workers: make(map[string]*watchedWorker),
	}
}

func (w *Watchdog) Register(name string, enabled bool, maxStale, hangExit time.Duration) {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	now := w.clock().UTC()
	if hangExit > 0 && hangExit < maxStale {
		hangExit = maxStale * 2
	}
	w.workers[name] = &watchedWorker{
		name:     name,
		enabled:  enabled,
		running:  enabled,
		maxStale: maxStale,
		hangExit: hangExit,
		lastBeat: now,
	}
}

func (w *Watchdog) SetCancel(name string, cancel func()) {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if worker := w.workers[name]; worker != nil {
		worker.onHangCancel = cancel
	}
}

func (w *Watchdog) Beat(name string) {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if worker := w.workers[name]; worker != nil {
		worker.lastBeat = w.clock().UTC()
		worker.running = true
		worker.exited = false
		worker.consecutiveErrors = 0
		worker.lastError = ""
		worker.stalledNotified = false
	}
}

func (w *Watchdog) RecordError(name string, err error) {
	if w == nil || err == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if worker := w.workers[name]; worker != nil {
		worker.consecutiveErrors++
		worker.lastError = ErrorCode(err, "worker_failed")
	}
}

func (w *Watchdog) RecordRestart(name string) {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if worker := w.workers[name]; worker != nil {
		worker.restarts++
		worker.running = true
		worker.exited = false
		worker.lastBeat = w.clock().UTC()
	}
}

func (w *Watchdog) MarkExited(name string, expected bool) {
	if w == nil {
		return
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	if worker := w.workers[name]; worker != nil {
		worker.running = false
		worker.exited = !expected
	}
}

func (w *Watchdog) Snapshot() []WorkerStatus {
	if w == nil {
		return nil
	}
	now := w.clock().UTC()
	w.mu.Lock()
	names := make([]string, 0, len(w.workers))
	for name := range w.workers {
		names = append(names, name)
	}
	sort.Strings(names)
	out := make([]WorkerStatus, 0, len(names))
	for _, name := range names {
		worker := w.workers[name]
		ws := WorkerStatus{
			Name:              worker.name,
			Enabled:           worker.enabled,
			Running:           worker.running,
			MaxStaleSeconds:   int64(worker.maxStale.Seconds()),
			LastError:         worker.lastError,
			ConsecutiveErrors: worker.consecutiveErrors,
			Restarts:          worker.restarts,
		}
		if !worker.enabled {
			ws.Status = "disabled"
			out = append(out, ws)
			continue
		}
		if !worker.lastBeat.IsZero() {
			ws.LastBeatAt = worker.lastBeat.Format(time.RFC3339)
			ws.LastBeatUnix = worker.lastBeat.Unix()
			age := now.Sub(worker.lastBeat)
			if age < 0 {
				age = 0
			}
			ws.BeatAgeSeconds = int64(age.Seconds())
		}
		switch {
		case worker.exited || !worker.running:
			ws.Status = "exited"
		case worker.maxStale > 0 && now.Sub(worker.lastBeat) > worker.maxStale:
			ws.Status = "stale"
		default:
			ws.Status = "ok"
		}
		out = append(out, ws)
	}
	w.mu.Unlock()
	return out
}

func (w *Watchdog) Healthy() bool {
	for _, ws := range w.Snapshot() {
		if ws.Status != "ok" && ws.Status != "disabled" {
			return false
		}
	}
	return true
}

func (w *Watchdog) Run(ctx context.Context) {
	if w == nil {
		return
	}
	ticker := time.NewTicker(w.cfg.CheckInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			w.Check(ctx)
		}
	}
}

// Check evaluates all registered workers once, logging/alerting on stalls or unexpected exits.
func (w *Watchdog) Check(ctx context.Context) {
	if w == nil {
		return
	}
	now := w.clock().UTC()

	type incident struct {
		name      string
		kind      string // "stale" | "exited" | "hang_fatal"
		age       time.Duration
		cancel    func()
		lastError string
	}
	var incidents []incident

	w.mu.Lock()
	for _, worker := range w.workers {
		if !worker.enabled {
			continue
		}
		age := now.Sub(worker.lastBeat)
		switch {
		case worker.exited:
			if !worker.stalledNotified {
				worker.stalledNotified = true
				incidents = append(incidents, incident{
					name:      worker.name,
					kind:      "exited",
					age:       age,
					lastError: worker.lastError,
				})
			}
		case worker.hangExit > 0 && age > worker.hangExit:
			incidents = append(incidents, incident{
				name:      worker.name,
				kind:      "hang_fatal",
				age:       age,
				cancel:    worker.onHangCancel,
				lastError: worker.lastError,
			})
		case worker.maxStale > 0 && age > worker.maxStale:
			if !worker.stalledNotified {
				worker.stalledNotified = true
				incidents = append(incidents, incident{
					name:      worker.name,
					kind:      "stale",
					age:       age,
					cancel:    worker.onHangCancel,
					lastError: worker.lastError,
				})
			}
		}
	}
	w.mu.Unlock()

	for _, inc := range incidents {

		slog.Error("watchdog detected unhealthy goroutine",
			"worker", inc.name,
			"kind", inc.kind,
			"ageSeconds", int64(inc.age.Seconds()),
			"goroutines", runtime.NumGoroutine(),
			"lastError", inc.lastError,
		)
		if w.cfg.OnError != nil {
			w.cfg.OnError(inc.name, "watchdog_"+inc.kind)
		}
		if w.cfg.Alerter != nil {
			w.cfg.Alerter.Notify(ctx, AlertMessage{
				Key:      "watchdog:" + inc.name + ":" + inc.kind,
				Severity: "critical",
				Code:     "watchdog_" + inc.kind,
				State:    inc.name,
				Cooldown: 15 * time.Minute,
			})
		}
		if inc.cancel != nil && inc.kind == "stale" {
			inc.cancel()
		}
		if inc.kind == "hang_fatal" && w.cfg.OnFatalHang != nil {
			w.cfg.OnFatalHang(inc.name, inc.age)
		}
	}
}
