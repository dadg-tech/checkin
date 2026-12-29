package backup

import (
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestDiscardCredentialsRemovesUserWebhooksAndDeliveries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 558899, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	enabled := true
	hook, err := db.CreateWebhook(ctx, user.ID, store.WebhookInput{
		URL: "https://hooks.example.test/checkin", Events: []string{domain.WebhookEventFuelCheckoutCompleted}, Enabled: &enabled,
	}, "v1.secret")
	if err != nil {
		t.Fatal(err)
	}
	now := store.WebhookTime(time.Now())
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO webhook_deliveries (webhook_id, event_type, payload_json, status, attempts, next_attempt_at, created_at)
		VALUES (?, ?, '{"event":"fuel_checkout.completed"}', 'pending', 0, ?, ?)`,
		hook.ID, domain.WebhookEventFuelCheckoutCompleted, now, now); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := discardCredentials(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	var hooks, deliveries int
	if err := db.DB.QueryRowContext(ctx, `SELECT
		(SELECT COUNT(*) FROM user_webhooks),
		(SELECT COUNT(*) FROM webhook_deliveries)`).Scan(&hooks, &deliveries); err != nil || hooks != 0 || deliveries != 0 {
		t.Fatalf("after discard: user_webhooks=%d webhook_deliveries=%d err=%v", hooks, deliveries, err)
	}
}
