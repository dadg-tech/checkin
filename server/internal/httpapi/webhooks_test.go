package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
)

type webhookCreateResponse struct {
	Webhook domain.Webhook `json:"webhook"`
	Secret  string         `json:"secret"`
}

type webhookListResponse struct {
	Items []domain.Webhook `json:"items"`
}

type webhookDeliveryListResponse struct {
	Items []domain.WebhookDelivery `json:"items"`
}

func TestUserWebhooksHTTPLifecycleAndOutbox(t *testing.T) {
	disabled := openGarageWithConfig(t, devConfig(), httpapi.Config{DataDir: t.TempDir()})
	disabledAlice := loginAs(t, disabled.handler, 9841)
	disabledErr := response[errorEnvelope](t, request(disabled.handler, "POST", "/api/v1/webhooks",
		`{"url":"https://hooks.example.test/checkin","events":["fuel_checkout.completed"]}`, disabledAlice),
		http.StatusServiceUnavailable)
	if disabledErr.Error.Code != "webhooks_unavailable" ||
		disabledErr.Error.Message != "Отправка уведомлений о событиях не настроена на сервере." ||
		strings.Contains(strings.ToLower(disabledErr.Error.Message), "вебхук") {
		t.Fatalf("disabled error = %+v", disabledErr.Error)
	}

	cfg := httpapi.Config{
		DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout(), WebhookSecretKey: telemetryTestKey(),
	}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice, bob := loginAs(t, api, 9842), loginAs(t, api, 9843)
	car := carPath(listCars(t, api, alice)[0].ID)

	requireStatus(t, request(api, "GET", "/api/v1/webhooks", "", nil), http.StatusUnauthorized)
	created := response[webhookCreateResponse](t, request(api, "POST", "/api/v1/webhooks",
		`{"url":"https://hooks.example.test/checkin","events":["fuel_checkout.completed","fuel_checkout.partial"]}`, alice), http.StatusCreated)
	if created.Webhook.ID <= 0 || created.Webhook.URL != "https://hooks.example.test/checkin" ||
		!created.Webhook.Enabled || len(created.Webhook.Events) != 2 || !strings.HasPrefix(created.Secret, "whsec_") {
		t.Fatalf("created = %+v", created)
	}
	hookID := created.Webhook.ID
	urlErr := response[errorEnvelope](t, request(api, "POST", "/api/v1/webhooks",
		`{"url":"https://127.0.0.1/hook","events":["fuel_checkout.completed"]}`, alice),
		http.StatusBadRequest)
	if urlErr.Error.Code != "validation_error" || urlErr.Error.Field != "url" ||
		urlErr.Error.Message != "Укажите публичный HTTPS-адрес для уведомлений." ||
		strings.Contains(strings.ToLower(urlErr.Error.Message), "вебхук") {
		t.Fatalf("URL error = %+v", urlErr.Error)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/webhooks",
		`{"url":"http://hooks.example.test/hook","events":["fuel_checkout.completed"]}`, alice),
		http.StatusBadRequest, "validation_error", "url")
	requireErrorCode(t, request(api, "POST", "/api/v1/webhooks",
		`{"url":"https://hooks.example.test/hook","events":["unknown.event"]}`, alice),
		http.StatusBadRequest, "validation_error", "events")

	listRaw := request(api, "GET", "/api/v1/webhooks", "", alice)
	list := response[webhookListResponse](t, listRaw, http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].ID != hookID {
		t.Fatalf("list = %+v", list.Items)
	}
	if strings.Contains(listRaw.Body.String(), created.Secret) || strings.Contains(listRaw.Body.String(), `"secret"`) {
		t.Fatalf("list leaked secret: %s", listRaw.Body.String())
	}
	if foreign := response[webhookListResponse](t, request(api, "GET", "/api/v1/webhooks", "", bob), http.StatusOK); len(foreign.Items) != 0 {
		t.Fatalf("foreign list = %+v", foreign.Items)
	}

	updatedRaw := request(api, "PATCH", fmt.Sprintf("/api/v1/webhooks/%d", hookID),
		`{"url":"https://hooks.example.test/v2","events":["fuel_checkout.completed"]}`, alice)
	updated := response[domain.Webhook](t, updatedRaw, http.StatusOK)
	if updated.URL != "https://hooks.example.test/v2" || len(updated.Events) != 1 || updated.Events[0] != domain.WebhookEventFuelCheckoutCompleted {
		t.Fatalf("updated = %+v", updated)
	}
	if strings.Contains(updatedRaw.Body.String(), `"secret"`) || strings.Contains(updatedRaw.Body.String(), created.Secret) {
		t.Fatalf("update leaked secret: %s", updatedRaw.Body.String())
	}
	patchURLErr := response[errorEnvelope](t, request(api, "PATCH", fmt.Sprintf("/api/v1/webhooks/%d", hookID),
		`{"url":"https://10.0.0.1/hook"}`, alice), http.StatusBadRequest)
	if patchURLErr.Error.Code != "validation_error" || patchURLErr.Error.Field != "url" ||
		patchURLErr.Error.Message != "Укажите публичный HTTPS-адрес для уведомлений." ||
		strings.Contains(strings.ToLower(patchURLErr.Error.Message), "вебхук") {
		t.Fatalf("PATCH URL error = %+v", patchURLErr.Error)
	}
	requireErrorCode(t, request(api, "PATCH", fmt.Sprintf("/api/v1/webhooks/%d", hookID), `{"enabled":false}`, bob), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("/api/v1/webhooks/%d", hookID), "", bob), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "GET", fmt.Sprintf("/api/v1/webhooks/%d/deliveries", hookID), "", bob), http.StatusNotFound, "not_found", "")

	// A terminal fuel checkout enqueues one outbox delivery inside the reconcile transaction.
	order := response[pilot.FuelCheckoutOrder](t, request(api, "POST", car+"/fuel-checkout/init",
		`{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, alice, "Idempotency-Key", "wh-1"), http.StatusCreated)
	reconciled := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/fuel-checkout/orders/%d/reconcile", car, order.ID), "{}", alice), http.StatusOK)
	if reconciled.Status != pilot.FuelCheckoutStatusCompleted || reconciled.LinkedExpenseID == nil {
		t.Fatalf("reconciled = %+v", reconciled)
	}
	// Repeat reconcile must not enqueue a duplicate delivery.
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/fuel-checkout/orders/%d/reconcile", car, order.ID), "{}", alice), http.StatusOK)
	deliveries := response[webhookDeliveryListResponse](t, request(api, "GET", fmt.Sprintf("/api/v1/webhooks/%d/deliveries", hookID), "", alice), http.StatusOK)
	if len(deliveries.Items) != 1 {
		t.Fatalf("deliveries = %+v", deliveries.Items)
	}
	delivery := deliveries.Items[0]
	if delivery.Status != "pending" || delivery.EventType != domain.WebhookEventFuelCheckoutCompleted || delivery.Attempts != 0 || delivery.NextAttemptAt == nil {
		t.Fatalf("delivery = %+v", delivery)
	}
	var payload map[string]any
	if err := json.Unmarshal(delivery.Payload, &payload); err != nil || payload["event"] != domain.WebhookEventFuelCheckoutCompleted {
		t.Fatalf("payload = %s, %v", delivery.Payload, err)
	}
	raw := request(api, "GET", fmt.Sprintf("/api/v1/webhooks/%d/deliveries", hookID), "", alice)
	if strings.Contains(raw.Body.String(), created.Secret) {
		t.Fatalf("deliveries leaked secret: %s", raw.Body.String())
	}

	requireStatus(t, request(api, "DELETE", fmt.Sprintf("/api/v1/webhooks/%d", hookID), "", alice), http.StatusNoContent)
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("/api/v1/webhooks/%d", hookID), "", alice), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "GET", fmt.Sprintf("/api/v1/webhooks/%d/deliveries", hookID), "", alice), http.StatusNotFound, "not_found", "")
}
