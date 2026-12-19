package httpapi_test

import (
	"maps"
	"net/http"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
)

const notificationsPath = "/api/v1/settings/notifications"

func TestNotificationSettings(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler
	requireStatus(t, request(api, "PATCH", notificationsPath, `{"dueSoon":false}`, nil), http.StatusUnauthorized)
	owner, other := loginAs(t, api, 101), loginAs(t, api, 202)
	requireStatus(t, request(api, "PATCH", notificationsPath, `{"dueSoon":false}`, owner, "Origin", "https://evil.example"), http.StatusForbidden)
	for _, body := range []string{
		`{}`, `null`, `[]`, `{"dueSoon":null}`, `{"dueSoon":0}`, `{"overdue":"true"}`, `{"monthlyReport":null}`, `{"missedFuel":null}`, `{"missedFuel":1}`, `{"weeklyDigest":null}`, `{"weeklyDigest":1}`,
		`{"dueSoon":false,"userId":202}`, `{"DueSoon":false}`, `{"overdue":false,"dueSoon":null}`, `{"overdue":false} {}`,
	} {
		if w := request(api, "PATCH", notificationsPath, body, owner); w.Code != http.StatusBadRequest {
			t.Fatalf("patch %s returned %d: %s", body, w.Code, w.Body.String())
		}
	}
	checkSession := func(cookie *http.Cookie, want domain.NotificationSettings) {
		t.Helper()
		session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
		if session.User == nil || session.User.Notifications != want {
			t.Fatalf("user = %+v, want notifications %+v", session.User, want)
		}
	}
	defaults := domain.NotificationSettings{DueSoon: true, Overdue: true, MonthlyReport: true, MissedFuel: true, WeeklyDigest: true}
	checkSession(owner, defaults)
	for _, patch := range []struct {
		body string
		want map[string]bool
	}{
		{`{"dueSoon":false}`, map[string]bool{"dueSoon": false, "overdue": true, "monthlyReport": true, "missedFuel": true}},
		{`{"overdue":false}`, map[string]bool{"dueSoon": false, "overdue": false, "monthlyReport": true, "missedFuel": true}},
		{`{"monthlyReport":false}`, map[string]bool{"dueSoon": false, "overdue": false, "monthlyReport": false, "missedFuel": true}},
		{`{"dueSoon":true,"overdue":false}`, map[string]bool{"dueSoon": true, "overdue": false, "monthlyReport": false, "missedFuel": true}},
		{`{"missedFuel":false}`, map[string]bool{"dueSoon": true, "overdue": false, "monthlyReport": false, "missedFuel": false}},
		{`{"weeklyDigest":false}`, map[string]bool{"dueSoon": true, "overdue": false, "monthlyReport": false, "missedFuel": false}},
	} {
		got := response[map[string]bool](t, request(api, "PATCH", notificationsPath, patch.body, owner), http.StatusOK)
		patch.want["weatherAlerts"] = false
		patch.want["aiInsights"] = false
		patch.want["weeklyDigest"] = patch.body != `{"weeklyDigest":false}`
		if !maps.Equal(got, patch.want) {
			t.Fatalf("patch %s returned %v, want %v", patch.body, got, patch.want)
		}
	}
	checkSession(other, defaults)
	garage.close()
	api = openGarage(t, dir, devConfig(), "").handler
	checkSession(loginAs(t, api, 101), domain.NotificationSettings{DueSoon: true})
}

func TestWeatherNotificationProfile(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := loginAs(t, api, 101)
	sessionUser := func() *domain.User {
		t.Helper()
		return response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK).User
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `INSERT INTO bmw_club_consent(car_id,variant,city,consented_at)
		SELECT id, 'G30/530D/B57', 'Казань', '2026-11-12' FROM cars WHERE user_id=?`, sessionUser().ID); err != nil {
		t.Fatal(err)
	}
	if user := sessionUser(); user.CityCode != "" || user.SuggestedCityCode != "kazan" || user.Notifications.WeatherAlerts {
		t.Fatalf("initial profile = %+v", user)
	}
	for _, invalid := range []string{`{"cityCode":"unknown"}`, `{"cityCode":null}`, `{"weatherAlerts":"true"}`} {
		requireStatus(t, request(api, "PATCH", notificationsPath, invalid, cookie), http.StatusBadRequest)
	}
	response[domain.NotificationSettings](t, request(api, "PATCH", notificationsPath, `{"cityCode":"moscow","weatherAlerts":true}`, cookie), http.StatusOK)
	if user := sessionUser(); user.CityCode != "moscow" || user.SuggestedCityCode != "" || !user.Notifications.WeatherAlerts {
		t.Fatalf("configured profile = %+v", user)
	}
	response[domain.NotificationSettings](t, request(api, "PATCH", notificationsPath, `{"cityCode":""}`, cookie), http.StatusOK)
	if user := sessionUser(); user.CityCode != "" || user.SuggestedCityCode != "" || user.Notifications.WeatherAlerts {
		t.Fatalf("cleared profile = %+v", user)
	}
}
