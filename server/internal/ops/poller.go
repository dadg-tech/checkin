package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/go-telegram/bot/models"
)

type PollerHealth struct {
	Enabled           bool   `json:"enabled"`
	Running           bool   `json:"running"`
	LastPollAt        string `json:"lastPollAt,omitempty"`
	LastUpdateAt      string `json:"lastUpdateAt,omitempty"`
	UpdatesTotal      uint64 `json:"updatesTotal"`
	LastError         string `json:"lastError,omitempty"`
	ConsecutiveErrors int    `json:"consecutiveErrors"`
	Stale             bool   `json:"stale"`
}

// PollerMonitor tracks Telegram long-polling health by wrapping the bot's HTTP client
// and error handler. It reports heartbeats to the Watchdog and records errors in Metrics/ErrorTracker.
type PollerMonitor struct {
	enabled  bool
	maxStale time.Duration
	clock    func() time.Time
	watchdog *Watchdog
	metrics  *Metrics
	errors   *ErrorTracker

	mu                sync.RWMutex
	running           bool
	startedAt         time.Time
	lastPollAt        time.Time
	lastUpdateAt      time.Time
	updatesTotal      uint64
	lastError         string
	consecutiveErrors int
}

func NewPollerMonitor(enabled bool, maxStale time.Duration, wd *Watchdog, metrics *Metrics, tracker *ErrorTracker, clock func() time.Time) *PollerMonitor {
	if clock == nil {
		clock = time.Now
	}
	if maxStale <= 0 {
		maxStale = 4 * time.Minute
	}
	return &PollerMonitor{
		enabled:  enabled,
		maxStale: maxStale,
		clock:    clock,
		watchdog: wd,
		metrics:  metrics,
		errors:   tracker,
	}
}

func (p *PollerMonitor) SetRunning(running bool) {
	if p == nil {
		return
	}
	now := p.clock().UTC()
	p.mu.Lock()
	p.running = running
	if running && p.startedAt.IsZero() {
		p.startedAt = now
	}
	p.mu.Unlock()
}

func (p *PollerMonitor) RecordUpdate() {
	if p == nil {
		return
	}
	now := p.clock().UTC()
	p.mu.Lock()
	p.lastUpdateAt = now
	p.updatesTotal++
	p.mu.Unlock()
}

func (p *PollerMonitor) RecordPollSuccess() {
	if p == nil {
		return
	}
	now := p.clock().UTC()
	p.mu.Lock()
	p.lastPollAt = now
	p.lastError = ""
	p.consecutiveErrors = 0
	p.mu.Unlock()
	if p.watchdog != nil {
		p.watchdog.Beat("telegram_poller")
	}
}

func (p *PollerMonitor) RecordPollError(ctx context.Context, err error) {
	if p == nil || err == nil || errors.Is(err, context.Canceled) {
		return
	}
	code := ErrorCode(err, "telegram_poll")
	switch raw := err.Error(); {
	case strings.Contains(raw, "409"):
		code = "telegram_poll_conflict"
	case strings.Contains(raw, "401"):
		code = "telegram_poll_unauthorized"
	}
	p.mu.Lock()
	p.lastError = code
	p.consecutiveErrors++
	consec := p.consecutiveErrors
	p.mu.Unlock()

	if p.metrics != nil {
		p.metrics.RecordTelegramPollError()
	}
	if p.watchdog != nil {
		p.watchdog.RecordError("telegram_poller", err)
	}
	slog.Error("telegram poller error", "consecutiveErrors", consec, "code", code)
	if p.errors != nil && (consec == 1 && (code == "telegram_poll_conflict" || code == "telegram_poll_unauthorized") || consec >= 3) {
		_, _ = p.errors.Capture(ctx, ErrorEvent{
			Source: "server_worker", Code: code, Route: "telegram/getUpdates",
		})
	}
}

func (p *PollerMonitor) Snapshot() PollerHealth {
	if p == nil {
		return PollerHealth{}
	}
	now := p.clock().UTC()
	p.mu.RLock()
	defer p.mu.RUnlock()

	h := PollerHealth{
		Enabled:           p.enabled,
		Running:           p.running,
		UpdatesTotal:      p.updatesTotal,
		LastError:         p.lastError,
		ConsecutiveErrors: p.consecutiveErrors,
	}
	if !p.lastPollAt.IsZero() {
		h.LastPollAt = p.lastPollAt.Format(time.RFC3339)
	}
	if !p.lastUpdateAt.IsZero() {
		h.LastUpdateAt = p.lastUpdateAt.Format(time.RFC3339)
	}
	if p.enabled {
		if !p.running {
			h.Stale = true
		} else {
			ref := p.lastPollAt
			if ref.IsZero() {
				ref = p.startedAt
			}
			if !ref.IsZero() && now.Sub(ref) > p.maxStale {
				h.Stale = true
			}
		}
	}
	return h
}

// WrapHTTPClient returns a bot.HttpClient-compatible wrapper observing getUpdates calls.
func (p *PollerMonitor) WrapHTTPClient(base *http.Client) *PollerHTTPClient {
	if base == nil {
		base = &http.Client{Timeout: 70 * time.Second}
	}
	return &PollerHTTPClient{base: base, monitor: p}
}

type PollerHTTPClient struct {
	base    *http.Client
	monitor *PollerMonitor
}

func (c *PollerHTTPClient) Do(req *http.Request) (*http.Response, error) {
	isGetUpdates := req != nil && req.URL != nil && strings.HasSuffix(req.URL.Path, "/getUpdates")
	resp, err := c.base.Do(req)
	if !isGetUpdates || c.monitor == nil {
		return resp, err
	}
	if err != nil {
		if !errors.Is(err, context.Canceled) {
			c.monitor.RecordPollError(req.Context(), err)
		}
		return resp, err
	}
	if resp.StatusCode != http.StatusOK {
		c.monitor.RecordPollError(req.Context(), fmt.Errorf("telegram getUpdates returned HTTP %d", resp.StatusCode))
		return resp, nil
	}
	defer resp.Body.Close()
	const maxBatch = 16 << 20
	body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBatch+1))
	if readErr == nil && len(body) > maxBatch {
		readErr = errors.New("oversize getUpdates response")
	}
	if readErr != nil {
		c.monitor.RecordPollError(req.Context(), readErr)
		return nil, readErr
	}
	resp.Body = io.NopCloser(bytes.NewReader(body))
	var batch struct {
		OK     bool            `json:"ok"`
		Result []models.Update `json:"result"`
		Code   int             `json:"error_code"`
	}
	valid := json.Unmarshal(body, &batch) == nil && batch.OK && batch.Result != nil
	for _, update := range batch.Result {
		if update.ID <= 0 {
			valid = false
			break
		}
	}
	if !valid {
		c.monitor.RecordPollError(req.Context(), fmt.Errorf("invalid getUpdates response, code %d", batch.Code))
	} else {
		c.monitor.RecordPollSuccess()
	}
	return resp, nil
}
