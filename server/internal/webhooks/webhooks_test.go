package webhooks

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/netip"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func testKey(t *testing.T) string {
	t.Helper()
	return base64.StdEncoding.EncodeToString([]byte("0123456789abcdef0123456789abcdef"))
}

func TestSignerSealOpenAndHMAC(t *testing.T) {
	t.Parallel()
	secret, err := GenerateSecret()
	if err != nil || !strings.HasPrefix(secret, "whsec_") || len(secret) != len("whsec_")+64 {
		t.Fatalf("secret = %q, %v", secret, err)
	}
	cipher, err := ParseKey(testKey(t))
	if err != nil || cipher == nil {
		t.Fatalf("parse key: %v", err)
	}
	blob, err := cipher.Seal(secret)
	if err != nil || !strings.HasPrefix(blob, "v1.") || strings.Contains(blob, secret) {
		t.Fatalf("seal = %q, %v", blob, err)
	}
	opened, err := cipher.Open(blob)
	if err != nil || opened != secret {
		t.Fatalf("open = %q, %v", opened, err)
	}
	blob2, err := cipher.Seal(secret)
	if err != nil || blob2 == blob {
		t.Fatal("seal is not randomized")
	}
	if _, err := cipher.Open(blob[:len(blob)-2]); !errors.Is(err, ErrCiphertextInvalid) {
		t.Fatalf("tampered open = %v", err)
	}
	other, _ := NewCipher([]byte("abcdefghijklmnopqrstuvwxyz012345"))
	if _, err := other.Open(blob); !errors.Is(err, ErrCiphertextInvalid) {
		t.Fatalf("wrong key open = %v", err)
	}
	if _, err := (*Cipher)(nil).Open(blob); !errors.Is(err, ErrKeyMissing) {
		t.Fatalf("nil cipher open = %v", err)
	}
	if _, err := ParseKey("not-base64"); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("invalid key = %v", err)
	}
	body := []byte("{\"event\":\"fuel_checkout.completed\"}")
	signature := Sign(secret, body)
	if !strings.HasPrefix(signature, "sha256=") || len(signature) != len("sha256=")+64 {
		t.Fatalf("signature = %q", signature)
	}
	if !VerifySignature(secret, body, signature) {
		t.Fatal("signature did not verify")
	}
	if VerifySignature(secret, []byte("other"), signature) || VerifySignature(secret, body, signature[:len(signature)-1]) {
		t.Fatal("signature verified changed input")
	}
}

func TestSSRFBlockedAddressesAndURLs(t *testing.T) {
	t.Parallel()
	blocked := []string{
		"127.0.0.1", "127.0.0.2", "10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.1",
		"169.254.169.254", "100.100.100.200", "192.0.0.192", "0.0.0.0", "0.1.2.3",
		"224.0.0.1", "255.255.255.255", "::1", "::", "fc00::1", "fd00:ec2::254", "fe80::1",
		"2001:db8::1", "::ffff:127.0.0.1", "::ffff:169.254.169.254",
	}
	for _, raw := range blocked {
		if addr, err := netip.ParseAddr(raw); err != nil || !IsBlockedAddr(addr) {
			t.Errorf("address %s not blocked (err=%v)", raw, err)
		}
	}
	for _, raw := range []string{"8.8.8.8", "93.184.216.34", "1.1.1.1", "2606:4700:4700::1111"} {
		if addr, err := netip.ParseAddr(raw); err != nil || IsBlockedAddr(addr) {
			t.Errorf("public address %s blocked (err=%v)", raw, err)
		}
	}
	for _, raw := range []string{
		"http://hooks.example.com/hook",
		"https://user:pass@hooks.example.com/hook",
		"https://hooks.example.com/hook#fragment",
		"https://localhost/hook",
		"https://sub.localhost/hook",
		"https://127.0.0.1/hook",
		"https://169.254.169.254/latest/meta-data",
		"https://[::1]/hook",
		"https://hooks.example.com:99999/hook",
		"https://hooks.example.com/hook\\evil",
		"https://hooks.example.com/hook with space",
		"",
	} {
		if parsed, err := ValidateURL(raw); err == nil {
			t.Errorf("URL %q accepted: %v", raw, parsed)
		}
	}
	for _, raw := range []string{"https://hooks.example.com/checkin?car=1", "https://93.184.216.34/hook"} {
		if parsed, err := ValidateURL(raw); err != nil || parsed.Scheme != "https" {
			t.Errorf("valid URL %q rejected: %v", raw, err)
		}
	}

	client := NewSafeClient(func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("127.0.0.1")}, nil
	})
	req, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, "https://hooks.example.test/hook", strings.NewReader("x"))
	if _, err := client.Do(req); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("dial to loopback resolver = %v, want ErrBlockedAddress", err)
	}
	mixed := NewSafeClient(func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("93.184.216.34"), netip.MustParseAddr("10.0.0.1")}, nil
	})
	req2, _ := http.NewRequestWithContext(context.Background(), http.MethodPost, "https://hooks.example.test/hook", strings.NewReader("x"))
	if _, err := mixed.Do(req2); !errors.Is(err, ErrBlockedAddress) {
		t.Fatalf("mixed resolver = %v, want ErrBlockedAddress", err)
	}
	safe := NewSafeClient(nil)
	redirectReq, _ := http.NewRequestWithContext(context.Background(), http.MethodGet, "https://hooks.example.com/hook", nil)
	if err := safe.CheckRedirect(redirectReq, nil); !errors.Is(err, ErrUnsafeRedirect) {
		t.Fatalf("redirect = %v, want ErrUnsafeRedirect", err)
	}
}

func TestRetryDelayIsBoundedExponential(t *testing.T) {
	t.Parallel()
	for attempt, want := range map[int]time.Duration{0: 30 * time.Second, 1: 30 * time.Second, 2: time.Minute, 3: 2 * time.Minute, 4: 4 * time.Minute, 5: 8 * time.Minute, 20: time.Hour} {
		if got := RetryDelay(attempt); got != want {
			t.Errorf("RetryDelay(%d) = %s, want %s", attempt, got, want)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) { return f(req) }

func response(status int, req *http.Request) *http.Response {
	return &http.Response{StatusCode: status, Status: http.StatusText(status), Body: io.NopCloser(strings.NewReader("ok")), Header: make(http.Header), Request: req}
}

func insertDueDelivery(t *testing.T, db *store.Store, webhookID int64, event, payload string, at time.Time) int64 {
	t.Helper()
	var id int64
	if err := db.DB.QueryRowContext(t.Context(), `
		INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status, attempts, next_attempt_at, created_at)
		VALUES (?, ?, ?, 'pending', 0, ?, ?) RETURNING id`,
		webhookID, event, payload, store.WebhookTime(at), store.WebhookTime(at)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestWorkerDeliversSignedAndRetries(t *testing.T) {
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "webhooks.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 97001, "Owner")
	if err != nil {
		t.Fatal(err)
	}
	cipher, err := ParseKey(testKey(t))
	if err != nil {
		t.Fatal(err)
	}
	secret, err := GenerateSecret()
	if err != nil {
		t.Fatal(err)
	}
	encrypted, err := cipher.Seal(secret)
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	hook, err := db.CreateWebhook(ctx, user.ID, store.WebhookInput{
		URL: "https://hooks.example.test/checkin", Events: []string{domain.WebhookEventFuelCheckoutCompleted}, Enabled: &enabled,
	}, encrypted)
	if err != nil {
		t.Fatal(err)
	}
	fixed := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	payload := `{"event":"fuel_checkout.completed","occurredAt":"2026-12-28T10:00:00.000000000Z","data":{"id":1}}`
	insertDueDelivery(t, db, hook.ID, domain.WebhookEventFuelCheckoutCompleted, payload, fixed)

	var mu sync.Mutex
	var requests []*http.Request
	var bodies []string
	failStatus := 0
	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		body, _ := io.ReadAll(req.Body)
		mu.Lock()
		requests = append(requests, req)
		bodies = append(bodies, string(body))
		status := failStatus
		mu.Unlock()
		if status != 0 {
			return response(status, req), nil
		}
		return response(http.StatusOK, req), nil
	})}
	current := fixed
	worker := NewWorker(db, cipher, client)
	worker.now = func() time.Time { return current }
	processed, err := worker.DeliverDue(ctx, 10)
	if err != nil || processed != 1 {
		t.Fatalf("deliver = %d, %v", processed, err)
	}
	if len(requests) != 1 || requests[0].Method != http.MethodPost || requests[0].URL.String() != hook.URL {
		t.Fatalf("requests = %+v", requests)
	}
	if bodies[0] != payload {
		t.Fatalf("body = %q", bodies[0])
	}
	if got := requests[0].Header.Get(SignatureHeader); got != Sign(secret, []byte(payload)) || !VerifySignature(secret, []byte(payload), got) {
		t.Fatalf("signature = %q", got)
	}
	if requests[0].Header.Get("X-Checkin-Event") != domain.WebhookEventFuelCheckoutCompleted {
		t.Fatalf("event header = %q", requests[0].Header.Get("X-Checkin-Event"))
	}
	var envelope map[string]any
	if err := json.Unmarshal([]byte(bodies[0]), &envelope); err != nil || envelope["event"] != domain.WebhookEventFuelCheckoutCompleted {
		t.Fatalf("payload envelope = %v, %v", envelope, err)
	}
	var status string
	var attempts int
	var deliveredAt *string
	if err := db.DB.QueryRowContext(ctx, `SELECT status, attempts, delivered_at FROM webhook_deliveries WHERE webhook_id = ?`, hook.ID).Scan(&status, &attempts, &deliveredAt); err != nil {
		t.Fatal(err)
	}
	if status != "delivered" || attempts != 1 || deliveredAt == nil || *deliveredAt != store.WebhookTime(fixed) {
		t.Fatalf("delivery row = %q %d %v", status, attempts, deliveredAt)
	}

	// A failing endpoint retries with bounded exponential backoff and stops at MaxAttempts.
	mu.Lock()
	failStatus = http.StatusInternalServerError
	mu.Unlock()
	insertDueDelivery(t, db, hook.ID, domain.WebhookEventFuelCheckoutCompleted, payload, fixed)
	for attempt := 1; attempt <= MaxAttempts; attempt++ {
		current = fixed.Add(time.Duration(attempt*10) * time.Minute)
		if _, err := worker.DeliverDue(ctx, 10); err != nil {
			t.Fatalf("retry %d: %v", attempt, err)
		}
		var next *string
		if err := db.DB.QueryRowContext(ctx, `SELECT status, attempts, next_attempt_at FROM webhook_deliveries
			WHERE webhook_id = ? AND status <> 'delivered' ORDER BY id DESC LIMIT 1`, hook.ID).Scan(&status, &attempts, &next); err != nil {
			t.Fatal(err)
		}
		if attempts != attempt {
			t.Fatalf("attempt %d: attempts = %d", attempt, attempts)
		}
		if attempt < MaxAttempts {
			want := store.WebhookTime(current.Add(RetryDelay(attempt)))
			if status != "pending" || next == nil || *next != want {
				t.Fatalf("attempt %d: status=%q next=%v want %s", attempt, status, next, want)
			}
		} else if status != "failed" || next != nil {
			t.Fatalf("final delivery status=%q next=%v", status, next)
		}
	}
}
