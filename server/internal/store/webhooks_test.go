package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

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
