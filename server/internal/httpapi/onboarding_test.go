package httpapi_test

import (
	"fmt"
	"net/http"
	"path/filepath"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestFirstCarOnboarding(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 101)
	other := loginAs(t, api, 202)
	car := listCars(t, api, owner)[0]
	if !car.OnboardingPending {
		t.Fatal("missing setup for new account")
	}
	path := fmt.Sprintf("%s/%d", carsPath, car.ID)
	setup := path + "/onboarding"
	data := `{"name":"Civic","odometerKm":65200,"lastService":{"date":"2024-01-31","odometerKm":60000},"calendar":{"intervalMonths":1,"intervalKm":10000}}`
	requireStatus(t, request(api, "PUT", setup, data, nil), 401)
	requireStatus(t, request(api, "PUT", setup, data, other), 404)
	for _, bad := range []string{
		`{"name":"Test","odometerKm":500,"lastService":{"date":"2024-01-31","odometerKm":600}}`,
		`{"name":"Test","lastService":{"date":"2999-01-01"}}`,
		`{"name":"Test","odometerKm":500,"calendar":{"intervalMonths":12}}`,
		`{"name":"Test","odometerKm":500,"calendar":{"intervalMonths":0,"firstDueDate":"2027-01-01"}}`,
		`{"name":"Test","skip":true}`,
	} {
		requireStatus(t, request(api, "PUT", setup, bad, owner), 400)
	}
	if got := listCars(t, api, owner)[0]; got.Name != car.Name || !got.OnboardingPending {
		t.Fatalf("invalid setup changed car: %+v", got)
	}
	for range 2 {
		requireStatus(t, request(api, "PUT", setup, data, owner), 204)
	}
	requireStatus(t, request(api, "PUT", setup, `{"name":"Other"}`, owner), 409)
	if cars := listCars(t, api, loginAs(t, api, 101)); len(cars) != 1 || cars[0].OnboardingPending || cars[0].Name != "Civic" {
		t.Fatalf("cars after login: %+v", cars)
	}
	readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", path+"/odometer", "", owner), 200).Items
	if len(readings) != 2 || readings[0].OdometerKm != 65200 || readings[1].OdometerKm != 60000 {
		t.Fatalf("readings: %+v", readings)
	}
	plan := response[domain.MaintenanceOverview](t, request(api, "GET", path+"/maintenance", "", owner), 200)
	if len(plan.Items) != 1 || plan.OdometerKm != 65200 {
		t.Fatalf("plan: %+v", plan)
	}
	item := plan.Items[0]
	if item.DueDate == nil || *item.DueDate != "2024-02-29" || item.DueOdometerKm == nil || *item.DueOdometerKm != 70000 {
		t.Fatalf("wrong next service: %+v", item)
	}
	logs := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", path+"/service-logs", "", owner), 200).Items
	if len(logs) != 1 || logs[0].DoneDate != "2024-01-31" || logs[0].MaintenanceItemID == nil || *logs[0].MaintenanceItemID != item.ID || logs[0].ExpenseID != nil {
		t.Fatalf("logs: %+v", logs)
	}
}

func TestFirstCarSkipAndManualSchedule(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	for i, tc := range []struct {
		body      string
		wantItems int
	}{
		{`{"skip":true}`, 0},
		{`{"name":"Rio","calendar":{"intervalMonths":12,"firstDueDate":"2027-04-20"}}`, 1},
	} {
		cookie := loginAs(t, api, int64(301+i))
		car := listCars(t, api, cookie)[0]
		path := fmt.Sprintf("%s/%d", carsPath, car.ID)
		requireStatus(t, request(api, "PUT", path+"/onboarding", tc.body, cookie), 204)
		if got := listCars(t, api, cookie)[0]; got.OnboardingPending || (tc.wantItems == 0 && got.Name != car.Name) {
			t.Fatalf("unexpected car: %+v", got)
		}
		logs := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", path+"/service-logs", "", cookie), 200).Items
		plan := response[domain.MaintenanceOverview](t, request(api, "GET", path+"/maintenance", "", cookie), 200)
		if len(logs) != 0 || plan.OdometerKm != 0 || len(plan.Items) != tc.wantItems {
			t.Fatalf("unexpected records: %+v %+v", logs, plan)
		}
		if tc.wantItems == 1 && (plan.Items[0].LastDoneDate != nil || plan.Items[0].DueDate == nil || *plan.Items[0].DueDate != "2027-04-20") {
			t.Fatalf("unexpected plan: %+v", plan)
		}
	}
}

func TestOnboardingEventsAndInterfaceTour(t *testing.T) {
	t.Parallel()
	cfg := devConfig()
	cfg.BotUsername = "@checkin_demo_bot"
	garage := openGarage(t, t.TempDir(), cfg, "")
	api := garage.handler

	// Anonymous requests must be rejected.
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"viewed"}`, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", "/api/v1/onboarding/tour", `{"version":"tour_v1"}`, nil), http.StatusUnauthorized)

	cookie := loginAs(t, api, 401)
	sess := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
	if sess.BotUsername != "checkin_demo_bot" {
		t.Fatalf("botUsername = %q, want checkin_demo_bot", sess.BotUsername)
	}
	if sess.User == nil || sess.User.InterfaceTourVersion != "" {
		t.Fatalf("initial interfaceTourVersion = %+v", sess.User)
	}

	// Validation rejects unknown steps, outcomes, arbitrary details/PII, and invalid tour versions.
	for _, bad := range []string{
		`{"step":"unknown","outcome":"viewed"}`,
		`{"step":"welcome","outcome":"clicked"}`,
		`{"step":"aha_prompt","outcome":"action_selected","detail":"my secret VIN"}`,
		`{"step":"","outcome":"viewed"}`,
	} {
		requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", bad, cookie), http.StatusBadRequest)
	}
	for _, bad := range []string{
		`{"version":""}`,
		`{"version":"   "}`,
		`{"version":"Tour_V1"}`,
		`{"version":"tour v1"}`,
		`{"version":"a12345678901234567890123456789012"}`,
	} {
		requireStatus(t, request(api, "PUT", "/api/v1/onboarding/tour", bad, cookie), http.StatusBadRequest)
	}

	// Idempotent onboarding event recording.
	for range 2 {
		requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"welcome","outcome":"viewed","detail":"owner"}`, cookie), http.StatusNoContent)
	}
	var count int
	if err := garage.db.DB.QueryRow(`SELECT COUNT(*) FROM onboarding_events WHERE step='welcome' AND outcome='viewed' AND detail='owner'`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 1 {
		t.Fatalf("onboarding event duplicated: %d", count)
	}

	// FinishOnboarding records car_profile completed atomically and stays idempotent.
	car := listCars(t, api, cookie)[0]
	setupPath := fmt.Sprintf("%s/%d/onboarding", carsPath, car.ID)
	for range 2 {
		requireStatus(t, request(api, "PUT", setupPath, `{"name":"BMW 320d"}`, cookie), http.StatusNoContent)
	}
	var completedCount int
	if err := garage.db.DB.QueryRow(`SELECT COUNT(*) FROM onboarding_events WHERE step='car_profile' AND outcome='completed'`).Scan(&completedCount); err != nil {
		t.Fatal(err)
	}
	if completedCount != 1 {
		t.Fatalf("car_profile completed events = %d, want 1", completedCount)
	}

	// Skipping onboarding records car_profile skipped.
	skipper := loginAs(t, api, 402)
	skipCar := listCars(t, api, skipper)[0]
	requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/%d/onboarding", carsPath, skipCar.ID), `{"skip":true}`, skipper), http.StatusNoContent)
	var skippedCount int
	if err := garage.db.DB.QueryRow(`SELECT COUNT(*) FROM onboarding_events WHERE step='car_profile' AND outcome='skipped'`).Scan(&skippedCount); err != nil {
		t.Fatal(err)
	}
	if skippedCount != 1 {
		t.Fatalf("car_profile skipped events = %d, want 1", skippedCount)
	}

	// Read-only account can still save interface tour version and emit onboarding events.
	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	roSess := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
	if roSess.Access == nil || !roSess.Access.ReadOnly {
		t.Fatalf("expected read-only account, got %+v", roSess.Access)
	}
	requireStatus(t, request(api, "PUT", "/api/v1/onboarding/tour", `{"version":" tour_v1 "}`, cookie), http.StatusNoContent)
	requireStatus(t, request(api, "POST", "/api/v1/onboarding/events", `{"step":"interface_tour","outcome":"completed","detail":"tour_v1"}`, cookie), http.StatusNoContent)

	afterTour := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
	if afterTour.User == nil || afterTour.User.InterfaceTourVersion != "tour_v1" {
		t.Fatalf("interfaceTourVersion after save = %+v", afterTour.User)
	}
}

func TestSessionBotUsernameFromInvitations(t *testing.T) {
	t.Parallel()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	inv, err := store.NewInvitations(db, ownerID, "garage_invite_bot")
	if err != nil {
		t.Fatal(err)
	}
	cfg := devConfig()
	cfg.Invitations = inv
	garage := openGarage(t, t.TempDir(), cfg, "")
	sess := response[auth.Session](t, request(garage.handler, "GET", "/api/v1/auth/session", "", nil), http.StatusOK)
	if sess.BotUsername != "garage_invite_bot" {
		t.Fatalf("botUsername from invitations = %q, want garage_invite_bot", sess.BotUsername)
	}
}
