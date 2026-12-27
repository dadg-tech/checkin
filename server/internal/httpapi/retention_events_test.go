package httpapi_test

import (
	"crypto/rand"
	"fmt"
	"net/http"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	initdata "github.com/telegram-mini-apps/init-data-golang"
)

func TestRetentionEventsUseVerifiedSurfaceAndCar(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), auth.Config{
		BotToken: testBotToken, DevBypass: true, OwnerTelegramID: ownerID,
	}, "")
	api, db := garage.handler, garage.db
	login := func(id int64) (auth.Session, *http.Cookie) {
		t.Helper()
		raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: id})
		w := miniAppRequest(t, api, raw, nil)
		return response[auth.Session](t, w, 200), sessionCookie(t, w)
	}
	owner, ownerCookie := login(ownerID)
	other, otherCookie := login(ownerID + 1)
	path := fmt.Sprintf("/api/v1/cars/%d", owner.Cars[0].ID)
	otherPath := fmt.Sprintf("/api/v1/cars/%d", other.Cars[0].ID)
	const draft = "12345678-1234-4234-8234-123456789abc"
	started := fmt.Sprintf(`{"event":"expense_started","draftId":%q}`, draft)
	requireStatus(t, request(api, "POST", path+"/analytics/events", started, nil), 401)
	requireStatus(t, request(api, "POST", path+"/analytics/events", started, otherCookie), 404)
	requireStatus(t, request(api, "POST", path+"/analytics/events", started, ownerCookie, "Origin", "https://example.org"), 403)
	requireStatus(t, request(api, "POST", path+"/analytics/events", `{"event":"expense_saved"}`, ownerCookie), 400)
	requireStatus(t, request(api, "POST", path+"/analytics/events", `{"event":"expense_started","draftId":"private text"}`, ownerCookie), 400)
	for range 2 {
		requireStatus(t, request(api, "POST", path+"/analytics/events", started, ownerCookie), 204)
	}
	body := fmt.Sprintf(`{"category":"other","amountKopecks":15000,"date":%q}`, time.Now().Format(time.DateOnly))
	requireStatus(t, request(api, "POST", path+"/expenses", body, ownerCookie, "Idempotency-Key", draft), 201)
	requireStatus(t, request(api, "POST", path+"/expenses", body, ownerCookie, "Idempotency-Key", draft), 200)

	notification := rand.Text()
	db.RecordRetentionNotificationSent(t.Context(), owner.User.ID, domain.CarID(owner.Cars[0].ID),
		store.RetentionMonthlyReport, notification, "2026-11", 10, time.Now())
	opened := fmt.Sprintf(`{"event":"notification_opened","notification":%q}`, notification)
	requireStatus(t, request(api, "POST", otherPath+"/analytics/events", opened, otherCookie), 204)
	for range 2 {
		requireStatus(t, request(api, "POST", path+"/analytics/events", opened, ownerCookie), 204)
	}
	webCookie := devLogin(t, api)
	for _, goal := range []string{"estimate", "forecast", "passport"} {
		event := "login_goal_" + goal
		for range 2 {
			requireStatus(t, request(api, "POST", path+"/analytics/events", fmt.Sprintf(`{"event":%q}`, event), webCookie), 204)
		}
		var count int
		if err := db.DB.QueryRowContext(t.Context(), `SELECT count(*) FROM retention_events WHERE event=? AND surface='web' AND flow_key IS NULL`, event).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s count = %d, err %v", event, count, err)
		}
	}
	requireStatus(t, request(api, "POST", path+"/analytics/events", `{"event":"maintenance_viewed"}`, webCookie), 204)
	const review = "12345678-1234-4234-9234-123456789abd"
	for _, event := range []string{"estimate_started", "estimate_report_shown", "estimate_save_confirmed", "estimate_checkout_started", "estimate_purchase_confirmed", "estimate_paid_report_shown"} {
		requireStatus(t, request(api, "POST", path+"/analytics/events", fmt.Sprintf(`{"event":%q}`, event), ownerCookie), 400)
		for range 2 {
			requireStatus(t, request(api, "POST", path+"/analytics/events", fmt.Sprintf(`{"event":%q,"draftId":%q}`, event, review), ownerCookie), 204)
		}
		var count int
		if err := db.DB.QueryRowContext(t.Context(), `SELECT count(*) FROM retention_events WHERE event=? AND surface='miniapp' AND flow_key IS NOT NULL AND flow_key<>?`, event, review).Scan(&count); err != nil || count != 1 {
			t.Fatalf("%s count = %d, err %v", event, count, err)
		}
	}
	reviewed := fmt.Sprintf(`{"event":"estimate_reviewed","draftId":%q}`, review)
	requireStatus(t, request(api, "POST", path+"/analytics/events", `{"event":"estimate_reviewed"}`, ownerCookie), 400)
	requireStatus(t, request(api, "POST", path+"/analytics/events", reviewed, otherCookie), 404)
	for range 2 {
		requireStatus(t, request(api, "POST", path+"/analytics/events", reviewed, ownerCookie), 204)
	}
	requireStatus(t, request(api, "POST", path+"/analytics/events", `{"event":"estimate_reviewed","draftId":"12345678-1234-4234-9234-123456789abe"}`, ownerCookie), 204)

	for _, query := range []string{
		`SELECT count(*) FROM retention_events WHERE event='expense_started' AND surface='miniapp' AND flow_key IS NOT NULL`,
		`SELECT count(*) FROM retention_events e JOIN retention_events d USING (user_id, car_id, flow_key)
		    WHERE e.event='expense_saved' AND e.surface='miniapp' AND d.event='expense_started' AND d.surface='miniapp'`,
		`SELECT count(*) FROM retention_events o JOIN retention_events s USING (user_id, car_id, notification_key)
		    WHERE o.event='notification_opened' AND o.surface='miniapp' AND s.event='notification_sent' AND o.target='2026-11'`,
		`SELECT count(*) FROM retention_events WHERE event='notification_opened'`,
		`SELECT count(*) FROM retention_events WHERE event='maintenance_viewed' AND surface='web'`,
		`SELECT count(*) FROM product_analytics_events WHERE kind='useful' AND source='miniapp'`,
	} {
		var count int
		if err := db.DB.QueryRowContext(t.Context(), query).Scan(&count); err != nil || count != 1 {
			t.Errorf("count for %s = %d, err %v", query, count, err)
		}
	}
	var reviews, webUseful, miniActivity int
	if err := db.DB.QueryRowContext(t.Context(), `SELECT count(*) FROM retention_events WHERE event='estimate_reviewed' AND surface='miniapp'`).Scan(&reviews); err != nil || reviews != 2 {
		t.Fatalf("estimate reviews = %d, err %v", reviews, err)
	}
	if err := db.DB.QueryRowContext(t.Context(), `SELECT count(*) FROM product_analytics_events WHERE kind='useful' AND source='web'`).Scan(&webUseful); err != nil || webUseful != 0 {
		t.Fatalf("mini app useful action stored as web: %d, err %v", webUseful, err)
	}
	if err := db.DB.QueryRowContext(t.Context(), `SELECT count(*) FROM product_analytics_events WHERE kind='activity' AND source='miniapp' AND user_id = ?`, owner.User.ID).Scan(&miniActivity); err != nil || miniActivity != 1 {
		t.Fatalf("mini app activity = %d, err %v", miniActivity, err)
	}
}
