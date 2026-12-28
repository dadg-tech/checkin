package store

import (
	"errors"
	"testing"
)

func TestHistoryTransferDoesNotReusePlaceholderWithCarWebhook(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	migrationExec(t, db, `INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, created_at)
		VALUES (?, 1000, '2026-01-01', 'manual', '2026-01-01')`, seller.CarID)
	token := offerHistory(t, db, seller)
	buyer, err := db.EnsureDevGuest(ctx, 303, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	placeholder := migrationActiveCar(t, db, buyer.ID)
	migrationExec(t, db, `INSERT INTO user_webhooks (user_id, car_id, url, secret_encrypted, events_json, enabled, created_at, updated_at)
		VALUES (?, ?, 'https://hooks.example.test/a', 'v1.secret', '["fuel_checkout.completed"]', 1, '2026-01-01', '2026-01-01')`,
		buyer.ID, placeholder.CarID)
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("reused placeholder %d that owns a webhook: %v", placeholder.CarID, err)
	}
}
