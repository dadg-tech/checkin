package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type issuedAutomationToken struct {
	Token string                `json:"token"`
	Item  store.AutomationToken `json:"item"`
}

type hookReceipt struct {
	ID      int64  `json:"id"`
	Created bool   `json:"created"`
	Message string `json:"message"`
}

func hookRequest(handler http.Handler, method, path, body, token string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, "https://garage.example"+path, strings.NewReader(body))
	if body != "" {
		r.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	if token != "" {
		r.Header.Set("Authorization", "Bearer "+token)
	}
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func TestAutomationTokenLifecycleAndIsolation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	other := loginAs(t, api, ownerID+1)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), http.StatusCreated).Car

	car1Tokens := fmt.Sprintf("%s/%d/automation-tokens", carsPath, car1.ID)
	car2Tokens := fmt.Sprintf("%s/%d/automation-tokens", carsPath, car2.ID)

	for _, method := range []string{"GET", "POST", "DELETE"} {
		path := car1Tokens
		if method == "DELETE" {
			path += "/1"
		}
		requireStatus(t, request(api, method, path, "", nil), http.StatusUnauthorized)
		requireStatus(t, request(api, method, path, "", other), http.StatusNotFound)
	}
	requireStatus(t, request(api, "POST", car1Tokens, `{"name":"foreign","scope":"fuel"}`, owner,
		"Origin", "https://other.example", "Sec-Fetch-Site", "cross-site"), http.StatusForbidden)

	for _, body := range []string{
		`{"name":"  ","scope":"fuel"}`,
		fmt.Sprintf(`{"name":%q,"scope":"fuel"}`, strings.Repeat("я", 81)),
		`{"name":"Home","scope":"admin"}`,
		`{"name":"Home","scope":""}`,
		`{"name":"Home","scope":"fuel","extra":true}`,
	} {
		requireStatus(t, request(api, "POST", car1Tokens, body, owner), http.StatusBadRequest)
	}

	fuelResp := request(api, "POST", car1Tokens, `{"name":"  iOS Заправка  ","scope":"fuel"}`, owner)
	fuelTok := response[issuedAutomationToken](t, fuelResp, http.StatusCreated)
	if fuelResp.Header().Get("Cache-Control") != "no-store" ||
		!strings.HasPrefix(fuelTok.Token, "cka_") || len(fuelTok.Token) != 68 ||
		fuelTok.Item.Name != "iOS Заправка" || fuelTok.Item.Scope != domain.AutomationFuel ||
		fuelTok.Item.ExpiresAt.Sub(fuelTok.Item.CreatedAt) != 90*24*time.Hour {
		t.Fatalf("unexpected issued fuel token metadata: %+v", fuelTok.Item)
	}
	odoTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"Home Assistant","scope":"odometer"}`, owner), http.StatusCreated)
	if odoTok.Item.Scope != domain.AutomationOdometer {
		t.Fatalf("unexpected odometer token scope: %+v", odoTok.Item)
	}

	listed := request(api, "GET", car1Tokens, "", owner)
	items := response[itemsResponse[store.AutomationToken]](t, listed, http.StatusOK).Items
	if len(items) != 2 || items[0].ID != odoTok.Item.ID || items[1].ID != fuelTok.Item.ID ||
		strings.Contains(listed.Body.String(), fuelTok.Token) || strings.Contains(listed.Body.String(), odoTok.Token) {
		t.Fatalf("unexpected token list: %s", listed.Body.String())
	}
	car2List := response[itemsResponse[store.AutomationToken]](t, request(api, "GET", car2Tokens, "", owner), http.StatusOK).Items
	if len(car2List) != 0 {
		t.Fatalf("car2 listed car1 tokens: %+v", car2List)
	}

	requireStatus(t, request(api, "GET", car1Tokens, "", nil, "Authorization", "Bearer "+fuelTok.Token), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", nil, "Authorization", "Bearer "+fuelTok.Token), http.StatusUnauthorized)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, fuelTok.Token), http.StatusUnauthorized)
	mcpTok := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"MCP"}`, owner), http.StatusCreated)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, mcpTok.Token, "Idempotency-Key", "k1"), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/hooks/unknown", "", nil), http.StatusUnauthorized)

	for _, method := range []string{"GET", "PUT", "DELETE"} {
		for _, path := range []string{"/api/v1/hooks/fuel", "/api/v1/hooks/odometer"} {
			w := hookRequest(api, method, path, "", odoTok.Token)
			requireStatus(t, w, http.StatusMethodNotAllowed)
			if w.Header().Get("Allow") != "POST" {
				t.Fatalf("Allow = %q, want POST", w.Header().Get("Allow"))
			}
		}
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, fuelTok.Token, "Origin", "https://garage.example"), http.StatusForbidden, "forbidden_origin", "")
	requireErrorCode(t, request(api, "POST", "/api/v1/hooks/fuel", `{}`, nil, "Authorization", "Bearer "+fuelTok.Token), http.StatusForbidden, "tls_required", "")

	loopbackReq := httptest.NewRequest("POST", "/api/v1/hooks/odometer", strings.NewReader(`{"odometerKm":"80000"}`))
	loopbackReq.RemoteAddr = "127.0.0.1:41234"
	loopbackReq.Header.Set("Content-Type", "application/json")
	loopbackReq.Header.Set("Authorization", "Bearer "+odoTok.Token)
	loopbackReq.Header.Set("Idempotency-Key", "loopback-ok")
	loopbackW := httptest.NewRecorder()
	api.ServeHTTP(loopbackW, loopbackReq)
	requireStatus(t, loopbackW, http.StatusCreated)

	for _, badTok := range []string{"", "invalid", "cka_" + strings.Repeat("0", 64)} {
		w := hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, badTok, "Idempotency-Key", "k1")
		requireErrorCode(t, w, http.StatusUnauthorized, "unauthorized", "")
		if !strings.HasPrefix(w.Header().Get("WWW-Authenticate"), "Bearer") {
			t.Fatal("missing Bearer challenge")
		}
	}
	cookieOnly := httptest.NewRequest("POST", "https://garage.example/api/v1/hooks/odometer", strings.NewReader(`{"odometerKm":"80001"}`))
	cookieOnly.AddCookie(owner)
	cookieOnly.Header.Set("Idempotency-Key", "cookie-only")
	cookieW := httptest.NewRecorder()
	api.ServeHTTP(cookieW, cookieOnly)
	requireStatus(t, cookieW, http.StatusUnauthorized)

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, odoTok.Token, "Idempotency-Key", "s1"), http.StatusForbidden, "insufficient_scope", "")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{}`, fuelTok.Token, "Idempotency-Key", "s2"), http.StatusForbidden, "insufficient_scope", "")

	requireStatus(t, request(api, "DELETE", car2Tokens+"/"+strconv.FormatInt(fuelTok.Item.ID, 10), "", owner), http.StatusNoContent)
	if len(response[itemsResponse[store.AutomationToken]](t, request(api, "GET", car1Tokens, "", owner), http.StatusOK).Items) != 2 {
		t.Fatal("deleting via car2 revoked car1 token")
	}
	revokeFuelPath := car1Tokens + "/" + strconv.FormatInt(fuelTok.Item.ID, 10)
	for range 2 {
		requireStatus(t, request(api, "DELETE", revokeFuelPath, "", owner), http.StatusNoContent)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{"amountRub":"1000","liters":"20","odometerKm":"80100","tank":"full"}`, fuelTok.Token, "Idempotency-Key", "revoked"), http.StatusUnauthorized)

	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/archive", carsPath, car1.ID), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", car1Tokens, `{"name":"iOS","scope":"fuel"}`, owner), http.StatusNotFound)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"80000"}`, odoTok.Token, "Idempotency-Key", "loopback-ok"), http.StatusUnauthorized)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"80200"}`, odoTok.Token, "Idempotency-Key", "archived"), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/unarchive", carsPath, car1.ID), "", owner), http.StatusNoContent)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"80200"}`, odoTok.Token, "Idempotency-Key", "unarchived"), http.StatusCreated)

	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE automation_tokens SET expires_at = ? WHERE id = ?`, time.Now().Unix(), odoTok.Item.ID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"80300"}`, odoTok.Token, "Idempotency-Key", "expired"), http.StatusUnauthorized)
	if remaining := response[itemsResponse[store.AutomationToken]](t, request(api, "GET", car1Tokens, "", owner), http.StatusOK).Items; len(remaining) != 0 {
		t.Fatalf("revoked or expired tokens still listed: %+v", remaining)
	}
}

func TestAutomationHooksValidationPersistenceAndGuard(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), http.StatusCreated).Car

	car1Tokens := fmt.Sprintf("%s/%d/automation-tokens", carsPath, car1.ID)
	fuelTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"Shortcut","scope":"fuel"}`, owner), http.StatusCreated).Token
	odoTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"HA","scope":"odometer"}`, owner), http.StatusCreated).Token

	today := domain.Today()
	twoDaysAgo := domain.AddCalendarDays(today, -2)
	future := domain.AddCalendarDays(today, 2)

	for _, key := range []string{"", "   ", strings.Repeat("k", 129)} {
		requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"84000"}`, odoTok, "Idempotency-Key", key), http.StatusBadRequest, "validation_error", "Idempotency-Key")
		requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{"amountRub":"100","liters":"2","odometerKm":"84000","tank":"full"}`, fuelTok, "Idempotency-Key", key), http.StatusBadRequest, "validation_error", "Idempotency-Key")
	}

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", fmt.Sprintf(`{"odometerKm":"%s"}`, strings.Repeat("1", 5000)), odoTok, "Idempotency-Key", "big"), http.StatusRequestEntityTooLarge, "body_too_large", "")
	for _, badJSON := range []string{
		``, `null`, `[]`, `{`, `{"odometerKm":"84000"}{"odometerKm":"84001"}`,
		`{"odometerKm":"84000","carId":1}`, `{"odometerKm":null}`, `{"odometerKm":84000}`,
	} {
		requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", badJSON, odoTok, "Idempotency-Key", "bad-json"), http.StatusBadRequest)
	}

	badFuelCases := []struct {
		body  string
		field string
	}{
		{`{"amountRub":"0","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"0.00","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"-100","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"92233720368547758.08","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"12.345","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"12.","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":".50","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"1,2.3","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"100₽","liters":"40","odometerKm":"84200","tank":"full"}`, "amountRub"},
		{`{"amountRub":"100","liters":"0","odometerKm":"84200","tank":"full"}`, "liters"},
		{`{"amountRub":"100","liters":"40.1234","odometerKm":"84200","tank":"full"}`, "liters"},
		{`{"amountRub":"100","liters":"40,","odometerKm":"84200","tank":"full"}`, "liters"},
		{`{"amountRub":"100","liters":"40","odometerKm":"84200.5","tank":"full"}`, "odometerKm"},
		{`{"amountRub":"100","liters":"40","odometerKm":"0","tank":"full"}`, "odometerKm"},
		{`{"amountRub":"100","liters":"40","odometerKm":"10000000","tank":"full"}`, "odometerKm"},
		{`{"amountRub":"100","liters":"40","odometerKm":"84200","tank":"empty"}`, "tank"},
		{`{"amountRub":"100","liters":"40","odometerKm":"84200","tank":"full","date":""}`, "date"},
		{fmt.Sprintf(`{"amountRub":"100","liters":"40","odometerKm":"84200","tank":"full","date":%q}`, future), "date"},
	}
	for _, tc := range badFuelCases {
		requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", tc.body, fuelTok, "Idempotency-Key", "bad-fuel"), http.StatusBadRequest, "validation_error", tc.field)
	}
	for _, badOdo := range []string{
		`{"odometerKm":"0"}`,
		`{"odometerKm":"84200.0"}`,
		`{"odometerKm":"84200,5"}`,
		`{"odometerKm":"84 200"}`,
		`{"odometerKm":"10000000"}`,
	} {
		requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", badOdo, odoTok, "Idempotency-Key", "bad-odo"), http.StatusBadRequest, "validation_error", "odometerKm")
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", fmt.Sprintf(`{"odometerKm":"84200","date":%q}`, future), odoTok, "Idempotency-Key", "future-odo"), http.StatusBadRequest, "validation_error", "date")

	partialBody := fmt.Sprintf(`{"amountRub":"1500.05","liters":"20.125","odometerKm":"84200","tank":"partial","date":%q}`, twoDaysAgo)
	partial := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/fuel", partialBody, fuelTok, "Idempotency-Key", "shared-op"), http.StatusCreated)
	if partial.ID <= 0 || !partial.Created || partial.Message == "" {
		t.Fatalf("unexpected partial fuel receipt: %+v", partial)
	}
	partialReplay := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/fuel",
		`{"amountRub":"1500.05","liters":"20.125","odometerKm":"84200","tank":"partial"}`, fuelTok, "Idempotency-Key", "shared-op"), http.StatusOK)
	if partialReplay.ID != partial.ID || partialReplay.Created {
		t.Fatalf("retry without a date must reuse the saved fuel expense: %+v", partialReplay)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel",
		fmt.Sprintf(`{"amountRub":"1500.05","liters":"20.125","odometerKm":"84200","tank":"partial","date":%q}`, today), fuelTok, "Idempotency-Key", "shared-op"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	earlyOdoBody := fmt.Sprintf(`{"odometerKm":"84200","date":%q}`, twoDaysAgo)
	earlyOdo := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/odometer",
		earlyOdoBody, odoTok, "Idempotency-Key", "early-reading"), http.StatusCreated)
	earlyOdoReplay := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/odometer",
		`{"odometerKm":"84200"}`, odoTok, "Idempotency-Key", "early-reading"), http.StatusOK)
	if earlyOdoReplay.ID != earlyOdo.ID || earlyOdoReplay.Created {
		t.Fatalf("retry without a date must reuse the saved reading: %+v", earlyOdoReplay)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer",
		fmt.Sprintf(`{"odometerKm":"84200","date":%q}`, today), odoTok, "Idempotency-Key", "early-reading"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	fullBody := `{"amountRub":"3200,50","liters":"42,5","odometerKm":"84500","tank":"full"}`
	full := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/fuel", fullBody, fuelTok, "Idempotency-Key", "fill-full"), http.StatusCreated)
	if full.ID <= 0 || !full.Created || full.Message == "" {
		t.Fatalf("unexpected full fuel receipt: %+v", full)
	}

	replayFuel := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/fuel", fullBody, fuelTok, "Idempotency-Key", "fill-full"), http.StatusOK)
	if replayFuel.ID != full.ID || replayFuel.Created || replayFuel.Message == "" {
		t.Fatalf("unexpected fuel replay: %+v", replayFuel)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel",
		`{"amountRub":"3200,51","liters":"42,5","odometerKm":"84500","tank":"full"}`, fuelTok, "Idempotency-Key", "fill-full"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel",
		`{"amountRub":"3200,50","liters":"42,5","odometerKm":"84500","tank":"partial"}`, fuelTok, "Idempotency-Key", "fill-full"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	odoBody := fmt.Sprintf(`{"odometerKm":"85000","date":%q}`, today)
	odo := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/odometer", odoBody, odoTok, "Idempotency-Key", "shared-op"), http.StatusCreated)
	if odo.ID <= 0 || !odo.Created || odo.Message == "" {
		t.Fatalf("unexpected odometer receipt: %+v", odo)
	}
	replayOdo := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/odometer", odoBody, odoTok, "Idempotency-Key", "shared-op"), http.StatusOK)
	if replayOdo.ID != odo.ID || replayOdo.Created || replayOdo.Message == "" {
		t.Fatalf("unexpected odometer replay: %+v", replayOdo)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer",
		fmt.Sprintf(`{"odometerKm":"85100","date":%q}`, today), odoTok, "Idempotency-Key", "shared-op"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer",
		fmt.Sprintf(`{"odometerKm":"84900","date":%q}`, today), odoTok, "Idempotency-Key", "guard-odo"),
		http.StatusBadRequest, "validation_error", "odometerKm")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel",
		fmt.Sprintf(`{"amountRub":"1000","liters":"15","odometerKm":"84900","tank":"full","date":%q}`, today), fuelTok, "Idempotency-Key", "guard-fuel"),
		http.StatusBadRequest, "validation_error", "odometerKm")

	expenses := response[expensesList](t, request(api, "GET", fmt.Sprintf("%s/%d/expenses", carsPath, car1.ID), "", owner), http.StatusOK).Items
	if len(expenses) != 2 {
		t.Fatalf("expected 2 expenses on car1, got %+v", expenses)
	}
	var sawFull, sawPartial bool
	for _, e := range expenses {
		switch e.ID {
		case full.ID:
			sawFull = e.Date == today && e.Category == domain.Fuel && e.Amount == 320050 &&
				e.Liters != nil && *e.Liters == 42.5 && e.OdometerKm != nil && *e.OdometerKm == 84500 &&
				e.IsFullTank && !e.MissedPrevious && e.Source == domain.Manual
		case partial.ID:
			sawPartial = e.Date == twoDaysAgo && e.Category == domain.Fuel && e.Amount == 150005 &&
				e.Liters != nil && *e.Liters == 20.125 && e.OdometerKm != nil && *e.OdometerKm == 84200 &&
				!e.IsFullTank && !e.MissedPrevious && e.Source == domain.Manual
		}
	}
	if !sawFull || !sawPartial {
		var encoded, _ = json.Marshal(expenses)
		t.Fatalf("unexpected persisted fuel expenses: %s", encoded)
	}

	car1State := response[testCar](t, request(api, "GET", fmt.Sprintf("%s/%d", carsPath, car1.ID), "", owner), http.StatusOK)
	if car1State.OdometerKm != 85000 {
		t.Fatalf("car1 odometer = %d, want 85000", car1State.OdometerKm)
	}
	car2Expenses := response[expensesList](t, request(api, "GET", fmt.Sprintf("%s/%d/expenses", carsPath, car2.ID), "", owner), http.StatusOK).Items
	car2State := response[testCar](t, request(api, "GET", fmt.Sprintf("%s/%d", carsPath, car2.ID), "", owner), http.StatusOK)
	if len(car2Expenses) != 0 || car2State.OdometerKm != 0 {
		t.Fatalf("car2 mutated: expenses=%+v car=%+v", car2Expenses, car2State)
	}
}

func TestHomeAssistantMileagePilot(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	other := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Other"}`, owner), http.StatusCreated).Car
	tokens := car + "/automation-tokens"
	issued := response[issuedAutomationToken](t, request(api, "POST", tokens, `{"name":"Home Assistant","scope":"odometer"}`, owner), http.StatusCreated)
	now := time.Now().UTC().Truncate(time.Second)
	if now.Hour() == 0 {
		now = now.In(time.FixedZone("pilot", 3600))
	}
	observedAt := now.Add(-time.Minute)
	post := func(km int, observed time.Time, key string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"odometerKm":"%d","observedAt":%q}`, km, observed.Format(time.RFC3339))
		return hookRequest(api, "POST", "/api/v1/hooks/odometer", body, issued.Token, "Idempotency-Key", key)
	}
	manual := func(km int, day time.Time) {
		t.Helper()
		body := fmt.Sprintf(`{"odometerKm":%d,"recordedDate":%q}`, km, day.Format(time.DateOnly))
		requireStatus(t, request(api, "POST", car+"/odometer", body, owner), http.StatusCreated)
	}
	readForecast := func() *domain.Forecast {
		t.Helper()
		return response[domain.Summary](t, request(api, "GET", car+"/summary", "", owner), http.StatusOK).Forecast
	}

	requireErrorCode(t, post(85000, observedAt, "needs-baseline"), http.StatusBadRequest, "validation_error", "odometerKm")
	manual(84000, observedAt.AddDate(0, 0, -7))
	requireStatus(t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"Oil","dueOdometerKm":85200,"expectedAmountKopecks":100000}`, owner), http.StatusCreated)
	before := readForecast()
	if before == nil || len(before.Entries) != 0 {
		t.Fatalf("forecast before second observation: %+v", before)
	}
	requireErrorCode(t, post(85000, now.Add(-25*time.Hour), "stale"), http.StatusBadRequest, "validation_error", "observedAt")
	requireErrorCode(t, post(85000, now.Add(time.Hour), "future"), http.StatusBadRequest, "validation_error", "observedAt")
	requireErrorCode(t, post(100000, observedAt, "jump"), http.StatusBadRequest, "validation_error", "odometerKm")
	saved := response[hookReceipt](t, post(85000, observedAt, "valid"), http.StatusCreated)
	replay := response[hookReceipt](t, post(85000, observedAt, "valid"), http.StatusOK)
	if replay.Created || replay.ID != saved.ID {
		t.Fatalf("replay: %+v, saved: %+v", replay, saved)
	}
	requireErrorCode(t, post(85000, now, "valid"), http.StatusConflict, "idempotency_conflict", "Idempotency-Key")
	requireErrorCode(t, post(85001, observedAt.Add(-time.Second), "out-of-order"), http.StatusBadRequest, "validation_error", "observedAt")

	const latest = "/telemetry/latest?source=home_assistant"
	event := response[domain.StoredTelemetryEvent](t, request(api, "GET", car+latest, "", owner), http.StatusOK)
	if event.Source != domain.TelemetryHomeAssistant || !event.ObservedAt.Equal(observedAt) || event.OdometerKm == nil || *event.OdometerKm != 85000 {
		t.Fatalf("observation provenance: %+v", event)
	}
	second := request(api, "GET", fmt.Sprintf("%s/%d%s", carsPath, other.ID, latest), "", owner)
	requireStatus(t, second, http.StatusOK)
	if strings.TrimSpace(second.Body.String()) != "null" {
		t.Fatalf("observation leaked to other vehicle: %s", second.Body.String())
	}
	after := readForecast()
	if after == nil || len(after.Entries) != 1 || after.Entries[0].Reason != "mileage" {
		t.Fatalf("forecast after capture: %+v", after)
	}

	journal := response[struct{ Items []domain.Reading }](t, request(api, "GET", car+"/odometer", "", owner), http.StatusOK).Items
	if len(journal) != 2 || journal[0].ID != saved.ID || journal[0].CaptureSource != domain.TelemetryHomeAssistant ||
		journal[0].ObservedAt == "" || journal[1].CaptureSource != "" {
		t.Fatalf("journal provenance: %+v", journal)
	}

	book := response[store.ServiceBook](t, request(api, "GET", car+"/service-book", "", owner), http.StatusOK)
	if len(book.Readings) != 2 || book.Readings[0].CaptureSource != domain.TelemetryHomeAssistant {
		t.Fatalf("service book provenance: %+v", book.Readings)
	}

	editor := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"Local correction","scopes":["edit_records"]}`, owner), http.StatusCreated)
	correction := garageRPC(t, api, editor.Token, "tools/call", map[string]any{
		"name": "update_odometer_reading",
		"arguments": map[string]any{
			"carId": carID, "readingId": saved.ID, "odometerKm": 84950, "idempotencyKey": "correct-sensor-value",
		},
	})
	if correction.Error != nil || correction.Result.IsError {
		t.Fatalf("correct mileage: %+v", correction)
	}
	journal = response[struct{ Items []domain.Reading }](t, request(api, "GET", car+"/odometer", "", owner), http.StatusOK).Items
	if journal[0].ID != saved.ID || journal[0].OdometerKm != 84950 || journal[0].CaptureSource != "" || journal[0].ObservedAt != "" {
		t.Fatalf("corrected journal reading: %+v", journal[0])
	}
	book = response[store.ServiceBook](t, request(api, "GET", car+"/service-book", "", owner), http.StatusOK)
	if book.Readings[0].ID != saved.ID || book.Readings[0].OdometerKm != 84950 ||
		book.Readings[0].CaptureSource != "" || book.Readings[0].ObservedAt != "" {
		t.Fatalf("corrected service book reading: %+v", book.Readings[0])
	}
	replay = response[hookReceipt](t, post(85000, observedAt.In(time.FixedZone("alternate", 14*3600)), "valid"), http.StatusOK)
	if replay.Created || replay.ID != saved.ID {
		t.Fatalf("original observation replay after correction: %+v", replay)
	}
	requireErrorCode(t, post(84950, observedAt, "valid"), http.StatusConflict, "idempotency_conflict", "Idempotency-Key")
	event = response[domain.StoredTelemetryEvent](t, request(api, "GET", car+latest, "", owner), http.StatusOK)
	if event.OdometerKm == nil || *event.OdometerKm != 85000 || !event.ObservedAt.Equal(observedAt) {
		t.Fatalf("original telemetry after correction and retry: %+v", event)
	}

	manual(85250, now)
	requireErrorCode(t, post(85400, now.Add(-30*time.Second), "same-day-after-manual"), http.StatusBadRequest, "validation_error", "observedAt")
	requireErrorCode(t, post(85100, now, "below-manual"), http.StatusBadRequest, "validation_error", "odometerKm")
	state := response[testCar](t, request(api, "GET", car, "", owner), http.StatusOK)
	if state.OdometerKm != 85250 {
		t.Fatalf("manual reading did not take precedence: %+v", state)
	}
	legacy := fmt.Sprintf(`{"odometerKm":"85300","date":%q}`, now.Format(time.DateOnly))
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", legacy, issued.Token, "Idempotency-Key", "legacy-client"), http.StatusCreated)
	journal = response[struct{ Items []domain.Reading }](t, request(api, "GET", car+"/odometer", "", owner), http.StatusOK).Items
	if len(journal) != 4 || journal[0].OdometerKm != 85300 || journal[0].CaptureSource != "" {
		t.Fatalf("legacy journal entry: %+v", journal)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokens, issued.Item.ID), "", owner), http.StatusNoContent)
	requireStatus(t, post(85300, now, "disconnected"), http.StatusUnauthorized)
}

func TestHomeAssistantDelayedMileageAcrossLocalDates(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car := carPath(listCars(t, api, owner)[0].ID)
	issued := response[issuedAutomationToken](t, request(api, "POST", car+"/automation-tokens", `{"name":"Home Assistant","scope":"odometer"}`, owner), http.StatusCreated)
	now := time.Now().UTC()
	manualZone := time.FixedZone("browser", -12*3600)
	sensorZone := time.FixedZone("sensor", 14*3600)
	post := func(km int, at time.Time, key string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"odometerKm":"%d","observedAt":%q}`, km, at.In(sensorZone).Format(time.RFC3339Nano))
		return hookRequest(api, "POST", "/api/v1/hooks/odometer", body, issued.Token, "Idempotency-Key", key)
	}
	manual := func(km int, at time.Time) {
		t.Helper()
		body := fmt.Sprintf(`{"odometerKm":%d,"recordedDate":%q}`, km, at.In(manualZone).Format(time.DateOnly))
		requireStatus(t, request(api, "POST", car+"/odometer", body, owner), http.StatusCreated)
	}
	delayed := now.Add(-time.Second)
	manual(84000, now.AddDate(0, 0, -3))
	requireStatus(t, post(84200, delayed.Add(-time.Second), "backdated-manual-does-not-block"), http.StatusCreated)
	manual(85000, now)
	if delayed.In(sensorZone).Format(time.DateOnly) == now.In(manualZone).Format(time.DateOnly) {
		t.Fatal("expected different calendar dates")
	}
	requireErrorCode(t, post(85100, delayed, "delayed-across-midnight"), http.StatusBadRequest, "validation_error", "observedAt")
	requireStatus(t, post(85100, time.Now().Add(time.Second), "newer-after-manual"), http.StatusCreated)
}

func mileageFixtureTime() time.Time {
	now := time.Now().UTC()
	return now.In(time.FixedZone("fixture", (12-now.Hour())*3600))
}

func mileageWebhook(t *testing.T, api http.Handler, car string, session *http.Cookie) func(int, time.Time, string) *httptest.ResponseRecorder {
	t.Helper()
	issued := response[issuedAutomationToken](t,
		request(api, "POST", car+"/automation-tokens", `{"name":"Home Assistant","scope":"odometer"}`, session), http.StatusCreated)
	return func(km int, at time.Time, key string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"odometerKm":"%d","observedAt":%q}`, km, at.Format(time.RFC3339Nano))
		return hookRequest(api, "POST", "/api/v1/hooks/odometer", body, issued.Token, "Idempotency-Key", key)
	}
}

func TestHomeAssistantMileageAfterSelectiveHandover(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	seller := devLogin(t, api)
	const buyerTelegramID = 901612001
	buyer := devLoginAs(t, api, buyerTelegramID)
	for _, telegramID := range []int64{ownerID, buyerTelegramID} {
		if err := garage.db.GrantWhitelist(t.Context(), telegramID); err != nil {
			t.Fatal(err)
		}
	}
	sellerCar := carPath(listCars(t, api, seller)[0].ID)
	now := mileageFixtureTime()
	baseline := fmt.Sprintf(`{"odometerKm":68000,"recordedDate":%q}`, now.AddDate(0, 0, -2).Format(time.DateOnly))
	requireStatus(t, request(api, "POST", sellerCar+"/odometer", baseline, seller), http.StatusCreated)
	sellerAt := now.Add(-2 * time.Minute)
	sellerPost := mileageWebhook(t, api, sellerCar, seller)
	captured := response[hookReceipt](t, sellerPost(68100, sellerAt, "seller-capture"), http.StatusCreated)

	buyerID := memberID(t, garage.db, buyerTelegramID)
	offer := fmt.Sprintf(`{"recipientId":%d,"readingIds":[%d]}`, buyerID, captured.ID)
	link := response[bookLinkResponse](t, request(api, "POST", sellerCar+"/service-book/transfer", offer, seller), http.StatusCreated)
	payload := fmt.Sprintf(`{"token":%q}`, strings.TrimPrefix(link.Path, "/#transfer="))
	accepted := response[struct{ Car domain.CarOption }](t,
		request(api, "POST", "/api/v1/history-transfers/accept", payload, buyer), http.StatusCreated)
	buyerCar := carPath(accepted.Car.ID)
	journal := func(cookie *http.Cookie, car string) []domain.Reading {
		t.Helper()
		return response[struct{ Items []domain.Reading }](t, request(api, "GET", car+"/odometer", "", cookie), http.StatusOK).Items
	}
	readings := journal(buyer, buyerCar)
	if len(readings) != 1 || readings[0].OdometerKm != 68100 || readings[0].ObservedAt != "" ||
		readings[0].CaptureSource != domain.TelemetryHomeAssistant {
		t.Fatalf("buyer journal before capture: %+v", readings)
	}
	importedID := readings[0].ID
	if _, err := time.Parse(time.DateOnly, readings[0].CreatedAt); err != nil {
		t.Fatalf("buyer must receive the calendar day without the seller's exact timestamp: %v", err)
	}

	buyerPost := mileageWebhook(t, api, buyerCar, buyer)
	requireStatus(t, buyerPost(68200, now.Add(-45*time.Second), "buyer-capture"), http.StatusCreated)
	editor := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"Buyer correction","scopes":["edit_records"]}`, buyer), http.StatusCreated)
	delayed := time.Now().In(now.Location()).Add(-time.Second)
	correction := garageRPC(t, api, editor.Token, "tools/call", map[string]any{
		"name": "update_odometer_reading",
		"arguments": map[string]any{
			"carId": accepted.Car.ID, "readingId": importedID, "odometerKm": 68300, "idempotencyKey": "buyer-correction",
		},
	})
	if correction.Error != nil || correction.Result.IsError {
		t.Fatalf("correct buyer mileage: %+v", correction)
	}
	requireErrorCode(t, buyerPost(68400, delayed, "delayed-after-buyer-correction"), http.StatusBadRequest, "validation_error", "observedAt")
	readings = journal(buyer, buyerCar)
	if len(readings) != 2 || readings[0].ID != importedID || readings[0].OdometerKm != 68300 ||
		readings[0].CaptureSource != "" || readings[0].ObservedAt != "" {
		t.Fatalf("buyer correction did not take precedence: %+v", readings)
	}
	sellerReadings := journal(seller, sellerCar)
	if len(sellerReadings) != 2 || sellerReadings[0].ID != captured.ID || sellerReadings[0].OdometerKm != 68100 {
		t.Fatalf("buyer correction affected seller readings: %+v", sellerReadings)
	}
}

func TestHomeAssistantMileageJournalPrecedence(t *testing.T) {
	for _, tc := range []struct {
		name, resource, body string
		historical, dateOnly bool
		staleRejected        bool
	}{
		{name: "fuel expense", resource: "/expenses", body: `{"category":"fuel","amountKopecks":150000,"liters":30,"odometerKm":68450,"date":%q}`, staleRejected: true},
		{name: "service", resource: "/service-logs", body: `{"kind":"service","title":"Inspection","odometerKm":68450,"doneDate":%q}`, staleRejected: true},
		{name: "historical backfill", resource: "/service-logs", body: `{"kind":"service","title":"Inspection","odometerKm":68450,"doneDate":%q}`, historical: true},
		{name: "legacy day only", resource: "/odometer", body: `{"odometerKm":68450,"recordedDate":%q}`, dateOnly: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			garage := openGarage(t, t.TempDir(), devConfig(), "")
			api := garage.handler
			owner := devLogin(t, api)
			if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
				t.Fatal(err)
			}
			carID := listCars(t, api, owner)[0].ID
			car := carPath(carID)
			now := mileageFixtureTime()
			day := now
			if tc.historical {
				day = day.AddDate(0, 0, -3)
			}
			requireStatus(t, request(api, "POST", car+tc.resource, fmt.Sprintf(tc.body, day.Format(time.DateOnly)), owner), http.StatusCreated)
			if tc.dateOnly {
				if _, err := garage.db.DB.ExecContext(t.Context(), "UPDATE odometer_readings SET created_at = recorded_date WHERE car_id = ?", carID); err != nil {
					t.Fatal(err)
				}
			}
			post := mileageWebhook(t, api, car, owner)
			delayed := post(68460, now.Add(-30*time.Second), "delayed")
			if tc.staleRejected {
				requireErrorCode(t, delayed, http.StatusBadRequest, "validation_error", "observedAt")
				state := response[testCar](t, request(api, "GET", car, "", owner), http.StatusOK)
				if state.OdometerKm != 68450 {
					t.Fatalf("delayed capture changed mileage: %+v", state)
				}
			} else {
				requireStatus(t, delayed, http.StatusCreated)
			}
			requireStatus(t, post(68470, time.Now().In(now.Location()).Add(time.Second), "fresh"), http.StatusCreated)
			state := response[testCar](t, request(api, "GET", car, "", owner), http.StatusOK)
			if state.OdometerKm != 68470 {
				t.Fatalf("fresh capture did not update mileage: %+v", state)
			}
		})
	}
}
