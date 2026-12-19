package ops

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/outbound"
)

type AlertConfig struct {
	WebhookURL      string
	WebhookAuth     string
	TelegramToken   string
	TelegramChatID  string
	ServiceName     string
	DefaultCooldown time.Duration
	Client          *http.Client
	Clock           func() time.Time
}

type AlertMessage struct {
	Key      string
	Severity string // "warning" | "critical" | "resolved"
	Code     string
	State    string
	IssueID  int64
	Cooldown time.Duration
}

func (m AlertMessage) details() string {
	if m.IssueID > 0 {
		return fmt.Sprintf("%s · issue #%d", m.State, m.IssueID)
	}
	return m.State
}

// Alerter sends deduplicated symptom-based alerts over an independent channel
// (generic webhook such as ntfy/Slack/Discord/PagerDuty and/or an independent Telegram alert bot).
type Alerter struct {
	cfg      AlertConfig
	client   *http.Client
	clock    func() time.Time
	mu       sync.Mutex
	lastSent map[string]time.Time
	inFlight map[string]bool
}

func NewAlerter(cfg AlertConfig) *Alerter {
	if cfg.ServiceName == "" {
		cfg.ServiceName = "checkin-app"
	}
	if cfg.DefaultCooldown <= 0 {
		cfg.DefaultCooldown = 30 * time.Minute
	}
	client := cfg.Client
	if client == nil {
		client = &http.Client{Timeout: 8 * time.Second}
	}
	safeClient := outbound.WithoutRedirects(*client)
	clock := cfg.Clock
	if clock == nil {
		clock = time.Now
	}
	return &Alerter{
		cfg:      cfg,
		client:   &safeClient,
		clock:    clock,
		lastSent: make(map[string]time.Time),
		inFlight: make(map[string]bool),
	}
}

func (a *Alerter) Enabled() bool {
	if a == nil {
		return false
	}
	return strings.TrimSpace(a.cfg.WebhookURL) != "" ||
		(strings.TrimSpace(a.cfg.TelegramToken) != "" && strings.TrimSpace(a.cfg.TelegramChatID) != "")
}

// Notify delivers an alert if its deduplication key is outside cooldown.
// Cooldown is recorded only after at least one channel succeeds, and each channel
// receives its own independent timeout budget.
func (a *Alerter) Notify(ctx context.Context, msg AlertMessage) bool {
	if !a.Enabled() {
		return false
	}
	cooldown := msg.Cooldown
	if cooldown <= 0 {
		cooldown = a.cfg.DefaultCooldown
	}
	now := a.clock().UTC()
	key := msg.Key
	if key == "" {
		key = msg.Severity + ":" + msg.Code
	}

	a.mu.Lock()
	if a.inFlight[key] {
		a.mu.Unlock()
		return false
	}
	if prev, ok := a.lastSent[key]; ok && now.Sub(prev) < cooldown {
		a.mu.Unlock()
		return false
	}
	a.inFlight[key] = true
	a.mu.Unlock()

	baseCtx := context.WithoutCancel(ctx)
	sent := false
	if webhook := strings.TrimSpace(a.cfg.WebhookURL); webhook != "" {
		whCtx, whCancel := context.WithTimeout(baseCtx, 8*time.Second)
		err := a.sendWebhook(whCtx, webhook, msg, now)
		whCancel()
		if err != nil {
			slog.Warn("ops alert webhook failed", "key", key, "error", err)
		} else {
			sent = true
		}
	}
	if token := strings.TrimSpace(a.cfg.TelegramToken); token != "" && strings.TrimSpace(a.cfg.TelegramChatID) != "" {
		tgCtx, tgCancel := context.WithTimeout(baseCtx, 8*time.Second)
		err := a.sendTelegram(tgCtx, token, strings.TrimSpace(a.cfg.TelegramChatID), msg, now)
		tgCancel()
		if err != nil {
			slog.Warn("ops alert telegram failed", "key", key, "error", err)
		} else {
			sent = true
		}
	}

	a.mu.Lock()
	delete(a.inFlight, key)
	if sent {
		a.lastSent[key] = a.clock().UTC()
	}
	a.mu.Unlock()
	return sent
}

func (a *Alerter) sendWebhook(ctx context.Context, endpoint string, msg AlertMessage, now time.Time) error {
	if _, err := outbound.HTTPSURL(endpoint); err != nil {
		return err
	}
	payload := map[string]any{
		"service":   a.cfg.ServiceName,
		"code":      msg.Code,
		"issueId":   msg.IssueID,
		"state":     msg.State,
		"severity":  msg.Severity,
		"title":     msg.Code,
		"text":      fmt.Sprintf("[%s] %s\n%s", strings.ToUpper(msg.Severity), msg.Code, msg.details()),
		"content":   fmt.Sprintf("[%s] %s\n%s", strings.ToUpper(msg.Severity), msg.Code, msg.details()),
		"message":   msg.details(),
		"timestamp": now.Format(time.RFC3339),
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(raw))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("X-Title", fmt.Sprintf("[%s] %s", strings.ToUpper(msg.Severity), msg.Code))
	if auth := strings.TrimSpace(a.cfg.WebhookAuth); auth != "" {
		req.Header.Set("Authorization", auth)
	}
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("webhook returned HTTP %d", resp.StatusCode)
	}
	return nil
}

func (a *Alerter) sendTelegram(ctx context.Context, token, chatID string, msg AlertMessage, now time.Time) error {
	endpoint := fmt.Sprintf("https://api.telegram.org/bot%s/sendMessage", token)
	text := fmt.Sprintf("[%s] %s\n%s\n%s",
		strings.ToUpper(msg.Severity),
		msg.Code,
		msg.details(),
		now.Format(time.RFC3339),
	)
	body, err := json.Marshal(map[string]any{
		"chat_id":                  chatID,
		"text":                     text,
		"disable_web_page_preview": true,
	})
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := a.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("telegram alert API returned HTTP %d", resp.StatusCode)
	}
	return nil
}

// PingHeartbeat calls an external dead man's switch URL (Healthchecks.io, Better Stack, Uptime Kuma, etc.).
func PingHeartbeat(ctx context.Context, client *http.Client, rawURL string) error {
	rawURL = strings.TrimSpace(rawURL)
	if rawURL == "" {
		return nil
	}
	if _, err := outbound.HTTPSURL(rawURL); err != nil {
		return fmt.Errorf("invalid heartbeat URL")
	}
	if client == nil {
		client = &http.Client{Timeout: 5 * time.Second}
	}
	pingCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(pingCtx, http.MethodGet, rawURL, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", "checkin-ops-heartbeat/1")
	safeClient := outbound.WithoutRedirects(*client)
	resp, err := safeClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("heartbeat returned HTTP %d", resp.StatusCode)
	}
	return nil
}
