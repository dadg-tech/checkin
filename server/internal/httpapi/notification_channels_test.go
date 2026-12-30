package httpapi_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/notify/webpush"
	"checkin/server/internal/reminders"
	"checkin/server/internal/storetest"
)

type capturedNotificationEmail struct {
	body string
}

func (s *capturedNotificationEmail) Send(_ context.Context, _, _, body string) error {
	s.body = body
	return nil
}

func TestNotificationRoutesScopeAndRedactChannelConfiguration(t *testing.T) {
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	service, err := reminders.New(db, nil, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	mail := &capturedNotificationEmail{}
	channels, err := reminders.NewChannels(t.Context(), db.GarageRepo, reminders.ChannelOptions{Email: mail})
	if err != nil {
		t.Fatal(err)
	}
	service.SetChannels(channels)
	api := openGarageWithDB(t, db, devConfig(), httpapi.Config{DataDir: dir, Reminders: service}).handler
	const path = "/api/v1/notifications/channels"
	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	first, second := loginAs(t, api, 101), loginAs(t, api, 202)
	requireStatus(t, request(api, "PATCH", path, `{"webPush":true}`, first, "Origin", "https://untrusted.example"), http.StatusForbidden)
	initial := response[domain.NotificationChannelsState](t, request(api, "GET", path, "", first), http.StatusOK)
	if initial.Telegram.Available || !initial.WebPush.Available || !initial.Ntfy.Available || !initial.Email.Available {
		t.Fatalf("unexpected channel availability: %+v", initial)
	}
	key, _, err := webpush.GenerateKeys()
	if err != nil {
		t.Fatal(err)
	}
	auth := base64.RawURLEncoding.EncodeToString(make([]byte, 16))
	input, err := json.Marshal(map[string]any{
		"endpoint":    "https://push.example/device",
		"keys":        map[string]string{"p256dh": key, "auth": auth},
		"deviceLabel": "Browser",
	})
	if err != nil {
		t.Fatal(err)
	}
	subscribe := request(api, "POST", path+"/web-push/subscriptions", string(input), first)
	state := response[domain.NotificationChannelsState](t, subscribe, http.StatusOK)
	if !state.WebPush.Enabled || len(state.WebPush.Subscriptions) != 1 ||
		strings.Contains(subscribe.Body.String(), key) || strings.Contains(subscribe.Body.String(), auth) ||
		strings.Contains(subscribe.Body.String(), "https://push.example/device") {
		t.Fatal("subscription failed or returned credentials")
	}
	const deviceHash = "65c51f39012f23a72c48f0455dd52cee340784f60db778d07e1076f34a34964f"
	if state.WebPush.Subscriptions[0].EndpointHash != deviceHash {
		t.Fatal("device fingerprint does not match the subscription endpoint")
	}
	devicePath := fmt.Sprintf("%s/web-push/subscriptions/%d", path, state.WebPush.Subscriptions[0].ID)
	other := response[domain.NotificationChannelsState](t, request(api, "DELETE", devicePath, "", second), http.StatusOK)
	if len(other.WebPush.Subscriptions) != 0 {
		t.Fatal("another account can see this device")
	}
	state = response[domain.NotificationChannelsState](t, request(api, "GET", path, "", first), http.StatusOK)
	if len(state.WebPush.Subscriptions) != 1 {
		t.Fatal("another account removed the subscription")
	}
	var storedAuth string
	if err := db.DB.QueryRowContext(t.Context(), `SELECT auth FROM web_push_subscriptions WHERE endpoint=?`,
		"https://push.example/device").Scan(&storedAuth); err != nil || storedAuth == auth || storedAuth == "" {
		t.Fatalf("browser auth was not encrypted, err=%v", err)
	}
	unsubscribe := path + "/web-push/unsubscribe"
	renew := path + "/web-push/renew"
	oldEndpoint := `{"endpoint":"https://push.example/device"}`
	updatedEndpoint := `{"endpoint":"https://push.example/new-device"}`
	renewal := fmt.Sprintf(`{"oldEndpoint":"https://push.example/device","endpoint":"https://push.example/new-device","keys":{"p256dh":%q,"auth":%q}}`, key, auth)
	requireStatus(t, request(api, "POST", unsubscribe, oldEndpoint, second), http.StatusNoContent)
	requireStatus(t, request(api, "POST", renew, renewal, second), http.StatusNotFound)
	other = response[domain.NotificationChannelsState](t, request(api, "POST", path+"/web-push/subscriptions", string(input), second), http.StatusOK)
	state = response[domain.NotificationChannelsState](t, request(api, "GET", path, "", first), http.StatusOK)
	if len(state.WebPush.Subscriptions) != 0 || len(other.WebPush.Subscriptions) != 1 {
		t.Fatal("endpoint registration did not transfer ownership")
	}
	requireStatus(t, request(api, "POST", renew, renewal, first), http.StatusNotFound)
	other = response[domain.NotificationChannelsState](t, request(api, "POST", renew, renewal, second), http.StatusOK)
	if len(other.WebPush.Subscriptions) != 1 || other.WebPush.Subscriptions[0].DeviceLabel != "Browser" {
		t.Fatal("renewal replaced the device identity")
	}
	if hash := other.WebPush.Subscriptions[0].EndpointHash; hash == "" || hash == deviceHash {
		t.Fatal("renewal did not update the endpoint fingerprint")
	}
	requireStatus(t, request(api, "POST", renew, renewal, second), http.StatusNotFound)
	requireStatus(t, request(api, "POST", unsubscribe, updatedEndpoint, first), http.StatusNoContent)
	other = response[domain.NotificationChannelsState](t, request(api, "GET", path, "", second), http.StatusOK)
	if len(other.WebPush.Subscriptions) != 1 {
		t.Fatal("another account removed the renewed subscription")
	}
	for range 2 {
		requireStatus(t, request(api, "POST", unsubscribe, updatedEndpoint, second), http.StatusNoContent)
	}
	other = response[domain.NotificationChannelsState](t, request(api, "GET", path, "", second), http.StatusOK)
	if len(other.WebPush.Subscriptions) != 0 {
		t.Fatal("endpoint remained subscribed after unsubscribe")
	}
	requireStatus(t, request(api, "PUT", path+"/ntfy", `{"serverUrl":"https://127.0.0.1","topic":"garage"}`, first), http.StatusBadRequest)
	ntfy := request(api, "PUT", path+"/ntfy", `{"topic":"garage","enabled":true,"token":"test-ntfy-token"}`, first)
	state = response[domain.NotificationChannelsState](t, ntfy, http.StatusOK)
	if !state.Ntfy.Enabled || !state.Ntfy.HasToken || strings.Contains(ntfy.Body.String(), "test-ntfy-token") {
		t.Fatal("ntfy configuration was not saved or exposed its token")
	}
	verification := path + "/email/verify-request"
	state = response[domain.NotificationChannelsState](t, request(api, "POST", verification, `{"address":"driver@example.com"}`, first), http.StatusOK)
	if state.Email.Verified || !state.Email.PendingVerification {
		t.Fatal("email should be pending confirmation")
	}
	requireStatus(t, request(api, "POST", verification, `{"address":"driver@example.com"}`, first), http.StatusTooManyRequests)
	code, _, _ := strings.Cut(strings.TrimPrefix(mail.body, "Ваш код: "), "\n")
	body := fmt.Sprintf(`{"code":%q}`, code)
	requireStatus(t, request(api, "POST", path+"/email/verify-confirm", body, second), http.StatusBadRequest)
	state = response[domain.NotificationChannelsState](t, request(api, "POST", path+"/email/verify-confirm", body, first), http.StatusOK)
	if !state.Email.Verified || !state.Email.Enabled || state.Email.PendingVerification {
		t.Fatal("email was not verified and enabled")
	}
	requireStatus(t, request(api, "POST", path+"/email/test", "", first), http.StatusNoContent)
}
