package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestWebhookDeliveryClaimAndStaleFinishGuard(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97301)
	enabled := true
	hook, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
		URL: "https://hooks.example.test/a", Events: []string{domain.WebhookEventFuelCheckoutCompleted}, Enabled: &enabled,
	}, "v1.secret")
	if err != nil {
		t.Fatal(err)
	}
	dueAt := time.Date(2026, 12, 28, 10, 0, 0, 0, time.UTC)
	var id int64
	if err := db.DB.QueryRowContext(ctx, `INSERT INTO webhook_deliveries
		(webhook_id, event_type, payload_json, status, attempts, next_attempt_at, created_at)
		VALUES (?, ?, ?, 'pending', 0, ?, ?) RETURNING id`,
		hook.ID, domain.WebhookEventFuelCheckoutCompleted, `{"event":"fuel_checkout.completed"}`, WebhookTime(dueAt), WebhookTime(dueAt)).Scan(&id); err != nil {
		t.Fatal(err)
	}
	now1 := WebhookTime(dueAt.Add(time.Second))
	lease1 := WebhookTime(dueAt.Add(time.Minute))
	claimed, err := db.ClaimWebhookDelivery(ctx, id, now1, lease1)
	if err != nil || !claimed {
		t.Fatalf("first claim = %v, %v", claimed, err)
	}
	if claimed, err := db.ClaimWebhookDelivery(ctx, id, now1, WebhookTime(dueAt.Add(2*time.Minute))); err != nil || claimed {
		t.Fatalf("second claim while leased = %v, %v", claimed, err)
	}
	now2 := WebhookTime(dueAt.Add(3 * time.Minute))
	lease2 := WebhookTime(dueAt.Add(5 * time.Minute))
	if claimed, err := db.ClaimWebhookDelivery(ctx, id, now2, lease2); err != nil || !claimed {
		t.Fatalf("reclaim after expiry = %v, %v", claimed, err)
	}
	deliveredAt := WebhookTime(dueAt.Add(4 * time.Minute))
	stale := WebhookDeliveryResult{Status: "delivered", Attempts: 1, LeaseUntil: lease1, DeliveredAt: &deliveredAt}
	if err := db.FinishWebhookDelivery(ctx, id, stale); err != nil {
		t.Fatal(err)
	}
	var status, next string
	var attempts int
	if err := db.DB.QueryRowContext(ctx, `SELECT status, attempts, next_attempt_at FROM webhook_deliveries WHERE id = ?`, id).Scan(&status, &attempts, &next); err != nil {
		t.Fatal(err)
	}
	if status != "pending" || attempts != 0 || next != lease2 {
		t.Fatalf("stale finish changed row: status=%q attempts=%d next=%q", status, attempts, next)
	}
	current := WebhookDeliveryResult{Status: "delivered", Attempts: 1, LeaseUntil: lease2, DeliveredAt: &deliveredAt}
	if err := db.FinishWebhookDelivery(ctx, id, current); err != nil {
		t.Fatal(err)
	}
	var delivered *string
	if err := db.DB.QueryRowContext(ctx, `SELECT status, attempts, delivered_at FROM webhook_deliveries WHERE id = ?`, id).Scan(&status, &attempts, &delivered); err != nil {
		t.Fatal(err)
	}
	if status != "delivered" || attempts != 1 || delivered == nil || *delivered != deliveredAt {
		t.Fatalf("current finish = %q %d %v", status, attempts, delivered)
	}
}

func TestWebhookCRUDFiltersAndOwnership(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97201)
	ctx = WithActor(ctx, car.scope.UserID)
	other := provisionTestCar(t, db, 97202)
	_, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
		URL: "https://hooks.example.test/a", Events: []string{"unknown.event"},
	}, "v1.secret")
	if err == nil {
		t.Fatal("accepted unknown event")
	}
	foreignCar := int64(other.scope.CarID)
	if _, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
		CarID: &foreignCar, URL: "https://hooks.example.test/a", Events: []string{domain.WebhookEventFuelCheckoutCompleted},
	}, "v1.secret"); err == nil {
		t.Fatal("accepted foreign car")
	}
	ownCar := int64(car.scope.CarID)
	hook, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
		CarID: &ownCar, URL: "https://hooks.example.test/a", Events: []string{domain.WebhookEventFuelCheckoutCompleted, domain.WebhookEventFuelCheckoutCompleted},
	}, "v1.secret")
	if err != nil {
		t.Fatal(err)
	}
	if !hook.Enabled || len(hook.Events) != 1 || hook.CarID == nil || *hook.CarID != ownCar {
		t.Fatalf("hook = %+v", hook)
	}
	items, err := db.Webhooks(ctx, car.scope.UserID)
	if err != nil || len(items) != 1 || items[0].ID != hook.ID {
		t.Fatalf("list = %+v, %v", items, err)
	}
	if otherItems, err := db.Webhooks(ctx, other.scope.UserID); err != nil || len(otherItems) != 0 {
		t.Fatalf("other list = %+v, %v", otherItems, err)
	}
	url := "https://hooks.example.test/b"
	events := []string{domain.WebhookEventFuelCheckoutPartial}
	disabled := false
	updated, err := db.UpdateWebhook(ctx, car.scope.UserID, hook.ID, WebhookPatch{URL: &url, Events: &events, Enabled: &disabled})
	if err != nil || updated.URL != url || len(updated.Events) != 1 || updated.Events[0] != domain.WebhookEventFuelCheckoutPartial || updated.Enabled {
		t.Fatalf("updated = %+v, %v", updated, err)
	}
	if _, err := db.UpdateWebhook(ctx, other.scope.UserID, hook.ID, WebhookPatch{Enabled: &disabled}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign update = %v", err)
	}
	if _, err := db.WebhookDeliveries(ctx, other.scope.UserID, hook.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign deliveries = %v", err)
	}
	deliveries, err := db.WebhookDeliveries(ctx, car.scope.UserID, hook.ID)
	if err != nil || len(deliveries) != 0 {
		t.Fatalf("deliveries = %+v, %v", deliveries, err)
	}
	if err := db.DeleteWebhook(ctx, other.scope.UserID, hook.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign delete = %v", err)
	}
	if err := db.DeleteWebhook(ctx, car.scope.UserID, hook.ID); err != nil {
		t.Fatal(err)
	}
	if err := db.DeleteWebhook(ctx, car.scope.UserID, hook.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete = %v", err)
	}
}
