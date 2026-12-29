package webhooks

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestWorkerRefreshesClockPerDelivery(t *testing.T) {
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "webhooks.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 97002, "Owner")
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
	secondID := insertDueDelivery(t, db, hook.ID, domain.WebhookEventFuelCheckoutCompleted, payload, fixed)
	current := fixed
	calls := 0
	var secondLease string
	client := &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if calls == 1 {
			// Simulate a slow first delivery that outlives its own lease.
			current = fixed.Add(10 * time.Minute)
			return response(http.StatusOK, req), nil
		}
		if err := db.DB.QueryRowContext(ctx, `SELECT next_attempt_at FROM webhook_deliveries WHERE id = ?`, secondID).Scan(&secondLease); err != nil {
			return nil, err
		}
		return response(http.StatusOK, req), nil
	})}
	worker := NewWorker(db, cipher, client)
	worker.now = func() time.Time { return current }
	processed, err := worker.DeliverDue(ctx, 10)
	if err != nil || processed != 2 {
		t.Fatalf("deliver = %d, %v", processed, err)
	}
	want := store.WebhookTime(fixed.Add(10*time.Minute + deliveryLeaseTime))
	if secondLease != want {
		t.Fatalf("second claim lease = %q, want fresh %q", secondLease, want)
	}
}
