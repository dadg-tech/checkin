package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/store"
)

func TestProductAnalyticsValidation(t *testing.T) {
	t.Parallel()
	_, api := openBetaAdmin(t)
	cookie := devLogin(t, api)
	for _, query := range []string{
		"from=2026-02-30", "to=tomorrow", "from=2026-02-02&to=2026-02-01",
		"from=1999-12-31", "to=9999-12-31", "from=2026-01-01&to=2026-04-01",
		"source=utm_google", "segment=vip", "source=all&source=web", "from=2026-01-01&from=2026-01-02",
	} {
		t.Run(query, func(t *testing.T) {
			requireStatus(t, request(api, "GET", adminPath+"/analytics?"+query, "", cookie), 400)
		})
	}
	got := response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics", "", cookie), 200)
	response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics?source=miniapp", "", cookie), 200)
	if got.Timezone != "UTC" || got.Source != "all" || got.Segment != "all" || len(got.Daily) != 30 || got.CoverageStartedAt == "" {
		t.Fatalf("bad defaults: %+v", got)
	}
	response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics?from=2026-01-01&to=2026-03-31", "", cookie), 200)
}

func TestProductAnalyticsRealWritesAndIdempotency(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	cookie := devLogin(t, api)
	today := time.Now().UTC().Format(time.DateOnly)
	for range 3 {
		requireStatus(t, request(api, "GET", "/api/v1/auth/session", "", cookie), 200)
	}
	var activityCount int
	if err := db.DB.QueryRow(`SELECT COUNT(*) FROM product_analytics_events WHERE kind='activity' AND source='web'`).Scan(&activityCount); err != nil {
		t.Fatal(err)
	}
	if activityCount != 1 {
		t.Fatalf("daily activity duplicated: %d", activityCount)
	}
	path := "/api/v1/cars/1/expenses"
	body := fmt.Sprintf(`{"category":"other","amountKopecks":15000,"date":%q,"comment":"private garage contents"}`, today)
	first := response[testExpense](t, request(api, "POST", path, body, cookie, "Idempotency-Key", "analytics-expense"), 201)
	requireStatus(t, request(api, "POST", path, body, cookie, "Idempotency-Key", "analytics-expense"), 200)
	query := "?from=" + today + "&to=" + today + "&source=web"
	read := func() store.ProductAnalyticsResponse {
		t.Helper()
		w := request(api, "GET", adminPath+"/analytics"+query, "", cookie)
		if strings.Contains(w.Body.String(), "private garage contents") {
			t.Fatal("analytics leaked garage contents")
		}
		return response[store.ProductAnalyticsResponse](t, w, http.StatusOK)
	}
	got := read()
	if got.Current.Actions != 1 || got.Current.ContributingUsers != 1 || got.Current.ActiveUsers != 1 {
		t.Fatalf("replay inflated counters: %+v", got.Current)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, first.ID), "", cookie), 204)
	if got := read(); got.Current.Actions != 1 {
		t.Fatal("deleting a record erased observed activity")
	}
	requireStatus(t, request(api, "POST", path, body, cookie, "Idempotency-Key", "analytics-expense-second"), 201)
	if got := read(); got.Current.Actions != 2 {
		t.Fatalf("recreated record lost an action: %+v", got.Current)
	}
	other := response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics?from="+today+"&to="+today+"&source=telegram", "", cookie), 200)
	if other.Current.Actions != 0 || other.Current.ActiveUsers != 0 {
		t.Fatalf("channel leak: %+v", other.Current)
	}
}

func TestProductAnalyticsRollsBackWithBusinessWrite(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	cookie := devLogin(t, api)
	// Force a failure after the expense and its analytics event were inserted.
	_, err := db.DB.Exec(`CREATE TRIGGER reject_reading BEFORE INSERT ON odometer_readings
		BEGIN SELECT RAISE(ABORT, 'test rollback'); END`)
	if err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie), 500)
	var records, events int
	if err := db.DB.QueryRow(`SELECT (SELECT COUNT(*) FROM expenses), (SELECT COUNT(*) FROM product_analytics_events WHERE kind='useful')`).Scan(&records, &events); err != nil {
		t.Fatal(err)
	}
	if records != 0 || events != 0 {
		t.Fatalf("rollback left records=%d events=%d", records, events)
	}
}

func TestProductAnalyticsDoesNotCountDerivedServiceRecords(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	cookie := devLogin(t, api)
	const body = `{"title":"Замена масла","kind":"service","doneDate":"2026-12-10","amountKopecks":240001,"odometerKm":94000}`
	path := "/api/v1/cars/1/service-logs"
	requireStatus(t, request(api, "POST", path, body, cookie, "Idempotency-Key", "analytics-service"), 201)
	requireStatus(t, request(api, "POST", path, body, cookie, "Idempotency-Key", "analytics-service"), 200)
	var events int
	if err := db.DB.QueryRow(`SELECT COUNT(*) FROM product_analytics_events WHERE kind='useful'`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 1 {
		t.Fatalf("service + linked expense + derived mileage counted %d times, want 1", events)
	}
	const freeService = `{"title":"Проверка давления","kind":"service","doneDate":"2026-12-10"}`
	requireStatus(t, request(api, "POST", path, freeService, cookie, "Idempotency-Key", "analytics-free-service"), 201)
	if err := db.DB.QueryRow(`SELECT COUNT(*) FROM product_analytics_events WHERE kind='useful'`).Scan(&events); err != nil {
		t.Fatal(err)
	}
	if events != 2 {
		t.Fatalf("service without payment not counted: %d", events)
	}
}

func TestProductAnalyticsOnboardingFunnelAhaPathsAndTour(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	today := time.Now().UTC().Format(time.DateOnly)

	admin := devLogin(t, api)
	u2 := loginAs(t, api, 502)
	u3 := loginAs(t, api, 503)
	returning := loginAs(t, api, 504)
	yesterday := time.Now().UTC().AddDate(0, 0, -1).Format(time.DateOnly)
	if _, err := db.DB.Exec("UPDATE users SET created_at = ? WHERE telegram_id = 504", yesterday+"T12:00:00Z"); err != nil {
		t.Fatal(err)
	}

	for _, c := range []*http.Cookie{admin, u2, u3, returning} {
		requireStatus(t, request(api, "GET", "/api/v1/auth/session", "", c), http.StatusOK)
	}

	// Admin completes full onboarding funnel + receipt aha path + real useful expense + tour completed.
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"viewed"}`, admin), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"completed"}`, admin), http.StatusNoContent)
	adminCar := listCars(t, api, admin)[0]
	requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/%d/onboarding", carsPath, adminCar.ID), `{"name":"BMW M3"}`, admin), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"aha_prompt","outcome":"viewed"}`, admin), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"aha_prompt","outcome":"action_selected","detail":"receipt"}`, admin), http.StatusNoContent)
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/expenses", carsPath, adminCar.ID),
		fmt.Sprintf(`{"category":"fuel","amountKopecks":300000,"date":%q}`, today), admin, "Idempotency-Key", "onb-first-action"), http.StatusCreated)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"interface_tour","outcome":"viewed","detail":"tour_v1"}`, admin), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"interface_tour","outcome":"completed","detail":"tour_v1"}`, admin), http.StatusNoContent)

	// A repeat expense from a returning account must stay out of the onboarding funnel.
	expenseBody := fmt.Sprintf(`{"category":"fuel","amountKopecks":300000,"date":%q}`, today)
	returningCar := listCars(t, api, returning)[0]
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/expenses", carsPath, returningCar.ID),
		expenseBody, returning, "Idempotency-Key", "onb-returning"), http.StatusCreated)

	// u2 already saved a useful record before reaching the Aha prompt.
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"completed"}`, u2), http.StatusNoContent)
	u2Car := listCars(t, api, u2)[0]
	u2Expenses := fmt.Sprintf("%s/%d/expenses", carsPath, u2Car.ID)
	requireStatus(t, request(api, "POST", u2Expenses, expenseBody, u2, "Idempotency-Key", "onb-prior"), http.StatusCreated)
	if _, err := db.DB.Exec(`UPDATE product_analytics_events SET occurred_at = ?
		WHERE kind = 'useful' AND user_id = (SELECT id FROM users WHERE telegram_id = 502)`, yesterday+"T12:00:00Z"); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/%d/onboarding", carsPath, u2Car.ID), `{"skip":true}`, u2), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"aha_prompt","outcome":"action_selected","detail":"bank"}`, u2), http.StatusNoContent)
	requireStatus(t, request(api, "POST", u2Expenses, expenseBody, u2, "Idempotency-Key", "onb-repeat"), http.StatusCreated)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"interface_tour","outcome":"viewed","detail":"tour_v1"}`, u2), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"interface_tour","outcome":"dismissed","detail":"tour_v1"}`, u2), http.StatusNoContent)

	// u3 views welcome, abandons car_profile (and does not complete/skip it).
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"viewed"}`, u3), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"car_profile","outcome":"abandoned"}`, u3), http.StatusNoContent)

	report := response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics?from="+today+"&to="+today+"&source=web", "", admin), http.StatusOK)

	// Existing Funnel must stay intact.
	if len(report.Funnel) != 3 || report.Funnel[0].Key != "registered" || report.Funnel[0].Users != 4 || report.Funnel[1].Users != 3 {
		t.Fatalf("existing funnel broken: %+v", report.Funnel)
	}

	// OnboardingFunnel has 4 steps.
	if len(report.OnboardingFunnel) != 4 {
		t.Fatalf("onboardingFunnel len = %d, want 4", len(report.OnboardingFunnel))
	}
	welcome := report.OnboardingFunnel[0]
	if welcome.Step != "welcome" || welcome.Users != 3 || welcome.CompletedUsers != 2 || welcome.SkippedUsers != 0 || welcome.AbandonedUsers != 0 {
		t.Fatalf("welcome step = %+v", welcome)
	}
	profile := report.OnboardingFunnel[1]
	if profile.Step != "car_profile" || profile.Users != 3 || profile.CompletedUsers != 1 || profile.SkippedUsers != 1 || profile.AbandonedUsers != 1 {
		t.Fatalf("car_profile step = %+v", profile)
	}
	if profile.DropoffRate == nil || *profile.DropoffRate < 66.6 || *profile.DropoffRate > 66.7 {
		t.Fatalf("car_profile dropoffRate = %v, want ~66.67", profile.DropoffRate)
	}
	aha := report.OnboardingFunnel[2]
	if aha.Step != "aha_prompt" || aha.Users != 2 || aha.CompletedUsers != 2 || aha.SkippedUsers != 0 || aha.AbandonedUsers != 0 {
		t.Fatalf("aha_prompt step = %+v", aha)
	}
	first := report.OnboardingFunnel[3]
	if first.Step != "first_action" || first.Users != 1 || first.CompletedUsers != 1 {
		t.Fatalf("first_action step = %+v", first)
	}
	if first.ConversionRate == nil || *first.ConversionRate != 50 {
		t.Fatalf("first_action conversionRate = %v, want 50", first.ConversionRate)
	}

	// AhaPaths breakdown.
	wantAha := map[string]int{"receipt": 1, "last_order": 0, "bank": 1, "manual": 0}
	if len(report.AhaPaths) != 4 {
		t.Fatalf("ahaPaths = %+v", report.AhaPaths)
	}
	for _, p := range report.AhaPaths {
		if want, ok := wantAha[p.Key]; !ok || p.Users != want {
			t.Fatalf("aha path %+v, want users=%d", p, want)
		}
	}

	// InterfaceTour stats.
	if report.InterfaceTour.ViewedUsers != 2 || report.InterfaceTour.CompletedUsers != 1 || report.InterfaceTour.DismissedUsers != 1 {
		t.Fatalf("interfaceTour = %+v", report.InterfaceTour)
	}
}
