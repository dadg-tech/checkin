package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

type watchParseResult struct {
	CarName        string              `json:"carName"`
	Kind           domain.WatchKind    `json:"kind"`
	Date           string              `json:"date"`
	IdempotencyKey string              `json:"idempotencyKey"`
	Fields         []domain.WatchField `json:"fields"`
}

type watchPendingResult struct {
	Pending *store.WatchPending `json:"pending"`
}

func watchFieldValues(fields []domain.WatchField) map[string]string {
	out := map[string]string{
		"category":   "",
		"amountRub":  "",
		"liters":     "",
		"odometerKm": "",
		"tank":       "",
		"text":       "",
	}
	for _, f := range fields {
		out[f.Key] = f.Value
	}
	return out
}

func marshalWatchPrepare(t *testing.T, kind domain.WatchKind, date string, fields map[string]string) string {
	t.Helper()
	raw, err := json.Marshal(map[string]any{
		"kind":   kind,
		"date":   date,
		"fields": fields,
	})
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestWatchTokenLifecycleAndScopeIsolation(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	invites, err := store.NewInvitations(garage.db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	api := httpapi.New(garage.db, auth.New(garage.db, auth.Config{DevBypass: true, Invitations: invites}), httpapi.Config{
		DataDir: dir, Invitations: invites,
	})
	owner := devLogin(t, api)
	other := loginAs(t, api, ownerID+1)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car1Tokens := fmt.Sprintf("%s/%d/automation-tokens", carsPath, car1.ID)

	watchTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"Apple Watch","scope":"watch"}`, owner), http.StatusCreated)
	if watchTok.Item.Scope != domain.AutomationWatch || !strings.HasPrefix(watchTok.Token, "cka_") {
		t.Fatalf("unexpected watch token: %+v", watchTok.Item)
	}
	fuelTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"Fuel","scope":"fuel"}`, owner), http.StatusCreated).Token
	odoTok := response[issuedAutomationToken](t, request(api, "POST", car1Tokens, `{"name":"Odo","scope":"odometer"}`, owner), http.StatusCreated).Token
	mcpTok := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"MCP"}`, owner), http.StatusCreated).Token

	// Family editor cannot issue, list, or revoke watch tokens.
	invite := issueFamily(t, api, owner, car1.ID, "watch-fam-1")
	code := invite.URL[strings.LastIndex(invite.URL, "start=fam_")+len("start=fam_"):]
	requireStatus(t, request(api, "POST", "/api/v1/family/redeem", fmt.Sprintf(`{"code":%q}`, code), other), http.StatusNoContent)
	requireStatus(t, request(api, "POST", car1Tokens, `{"name":"Watch","scope":"watch"}`, other), http.StatusForbidden)
	requireStatus(t, request(api, "GET", car1Tokens, "", other), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", car1Tokens+"/"+strconv.FormatInt(watchTok.Item.ID, 10), "", other), http.StatusForbidden)

	// Old scopes have zero access to watch hooks; watch token has zero access to legacy hooks, garage API, or MCP.
	watchRoutes := []struct {
		method, path, body, allow string
	}{
		{"POST", "/api/v1/hooks/watch/parse", `{"text":"Мойка шестьсот"}`, "POST"},
		{"GET", "/api/v1/hooks/watch/pending", "", "GET, HEAD"},
		{"POST", "/api/v1/hooks/watch/prepare", `{}`, "POST"},
		{"POST", "/api/v1/hooks/watch/confirm", `{}`, "POST"},
		{"POST", "/api/v1/hooks/watch/close", `{}`, "POST"},
	}
	for _, rt := range watchRoutes {
		for _, oldTok := range []string{fuelTok, odoTok} {
			requireErrorCode(t, hookRequest(api, rt.method, rt.path, rt.body, oldTok, "Idempotency-Key", "k1"),
				http.StatusForbidden, "insufficient_scope", "")
		}
		requireErrorCode(t, hookRequest(api, rt.method, rt.path, rt.body, mcpTok, "Idempotency-Key", "k1"),
			http.StatusUnauthorized, "unauthorized", "")
		requireErrorCode(t, hookRequest(api, rt.method, rt.path, rt.body, watchTok.Token, "Origin", "https://garage.example", "Idempotency-Key", "k1"),
			http.StatusForbidden, "forbidden_origin", "")
		requireErrorCode(t, request(api, rt.method, rt.path, rt.body, nil, "Authorization", "Bearer "+watchTok.Token, "Idempotency-Key", "k1"),
			http.StatusForbidden, "tls_required", "")

		cookieReq := httptest.NewRequest(rt.method, "https://garage.example"+rt.path, strings.NewReader(rt.body))
		cookieReq.AddCookie(owner)
		cookieReq.Header.Set("Idempotency-Key", "k1")
		cookieW := httptest.NewRecorder()
		api.ServeHTTP(cookieW, cookieReq)
		requireStatus(t, cookieW, http.StatusUnauthorized)

		wrongMethod := "PUT"
		w := hookRequest(api, wrongMethod, rt.path, "", watchTok.Token)
		requireStatus(t, w, http.StatusMethodNotAllowed)
		if w.Header().Get("Allow") != rt.allow {
			t.Fatalf("%s Allow = %q, want %q", rt.path, w.Header().Get("Allow"), rt.allow)
		}
	}

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, watchTok.Token, "Idempotency-Key", "s1"),
		http.StatusForbidden, "insufficient_scope", "")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/odometer", `{}`, watchTok.Token, "Idempotency-Key", "s2"),
		http.StatusForbidden, "insufficient_scope", "")
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/%d", carsPath, car1.ID), "", nil, "Authorization", "Bearer "+watchTok.Token), http.StatusUnauthorized)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, watchTok.Token), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/hooks/watch/unknown", "", nil), http.StatusUnauthorized)
}

func TestWatchAcceptanceFourCasesAndCorrection(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	carPath := fmt.Sprintf("%s/%d", carsPath, car.ID)
	requireStatus(t, request(api, "PATCH", carPath, `{"name":"BMW 320d"}`, owner), http.StatusOK)

	tok := response[issuedAutomationToken](t, request(api, "POST", carPath+"/automation-tokens", `{"name":"Apple Watch","scope":"watch"}`, owner), http.StatusCreated).Token
	today := domain.Today()

	// Initially no pending row; pending key is omitted.
	pendingW := hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok)
	requireStatus(t, pendingW, http.StatusOK)
	if strings.Contains(pendingW.Body.String(), `"pending"`) {
		t.Fatalf("expected pending omitted when empty, got %s", pendingW.Body.String())
	}

	// Case 1: «Мойка шестьсот» -> expense «Мойка», 600 ₽.
	washParse := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Мойка шестьсот"}`, tok), http.StatusOK)
	if washParse.CarName != "BMW 320d" || washParse.Kind != domain.WatchExpense || washParse.Date != today || washParse.IdempotencyKey == "" {
		t.Fatalf("unexpected wash parse: %+v", washParse)
	}
	washFields := watchFieldValues(washParse.Fields)
	if washFields["category"] != "Мойка" || washFields["amountRub"] != "600" {
		t.Fatalf("unexpected wash fields: %+v", washParse.Fields)
	}
	// Parse must not write anything to journal or pending.
	if items := response[expensesList](t, request(api, "GET", carPath+"/expenses", "", owner), http.StatusOK).Items; len(items) != 0 {
		t.Fatalf("parse persisted expense: %+v", items)
	}
	if p := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); p.Pending != nil {
		t.Fatalf("parse staged pending: %+v", p.Pending)
	}

	// Prepare accepts fixed dictionary with unused well-known keys as empty strings.
	washPrep := response[watchPendingResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, washParse.Kind, washParse.Date, washFields), tok, "Idempotency-Key", washParse.IdempotencyKey), http.StatusOK)
	if washPrep.Pending == nil || washPrep.Pending.IdempotencyKey != washParse.IdempotencyKey || washPrep.Pending.Saved ||
		!strings.Contains(washPrep.Pending.Summary, "BMW 320d") || !strings.Contains(washPrep.Pending.Summary, "Мойка") {
		t.Fatalf("unexpected wash prepare: %+v", washPrep)
	}
	washConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", washParse.IdempotencyKey), http.StatusCreated)
	if washConfirm.ID <= 0 || !washConfirm.Created || washConfirm.Message != "Записано" {
		t.Fatalf("unexpected wash confirm: %+v", washConfirm)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", washParse.IdempotencyKey), http.StatusOK)

	// Correction case: parse «Мойка шестьсот», user corrects amount to 750, confirm with empty body (no `{}`).
	editParse := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Мойка шестьсот"}`, tok), http.StatusOK)
	if editParse.IdempotencyKey == washParse.IdempotencyKey {
		t.Fatal("separate parse calls reused the same idempotencyKey")
	}
	editFields := watchFieldValues(editParse.Fields)
	editFields["amountRub"] = "750"
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, editParse.Kind, editParse.Date, editFields), tok, "Idempotency-Key", editParse.IdempotencyKey), http.StatusOK)
	editConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", "", tok, "Idempotency-Key", editParse.IdempotencyKey), http.StatusCreated)
	if editConfirm.ID == washConfirm.ID || !editConfirm.Created || editConfirm.Message != "Записано" {
		t.Fatalf("unexpected edited confirm: %+v", editConfirm)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", "", tok, "Idempotency-Key", editParse.IdempotencyKey), http.StatusOK)

	// Case 3: «Пробег 84 720» -> odometer reading + monotonic guard.
	odoParse := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Пробег 84 720"}`, tok), http.StatusOK)
	if odoParse.Kind != domain.WatchOdometer {
		t.Fatalf("unexpected odometer parse: %+v", odoParse)
	}
	odoFields := watchFieldValues(odoParse.Fields)
	if odoFields["odometerKm"] != "84720" {
		t.Fatalf("unexpected odometer fields: %+v", odoParse.Fields)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, odoParse.Kind, odoParse.Date, odoFields), tok, "Idempotency-Key", odoParse.IdempotencyKey), http.StatusOK)
	odoConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", odoParse.IdempotencyKey), http.StatusCreated)
	if odoConfirm.ID <= 0 || !odoConfirm.Created || odoConfirm.Message != "Записано" {
		t.Fatalf("unexpected odometer confirm: %+v", odoConfirm)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", odoParse.IdempotencyKey), http.StatusOK)

	// Lower odometer must be rejected by monotonic guard.
	lowerFields := watchFieldValues(nil)
	lowerFields["odometerKm"] = "84000"
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, domain.WatchOdometer, today, lowerFields), tok, "Idempotency-Key", "lower-odo"),
		http.StatusBadRequest, "validation_error", "odometerKm")

	// Case 2: «Залил 45 литров на 2800, пробег 91 200» -> fuel with blank tank and exact Russian prompt.
	fuelParse := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Залил 45 литров на 2800, пробег 91 200"}`, tok), http.StatusOK)
	if fuelParse.Kind != domain.WatchFuel || len(fuelParse.Fields) != 4 {
		t.Fatalf("unexpected fuel parse: %+v", fuelParse)
	}
	var tankField domain.WatchField
	for _, f := range fuelParse.Fields {
		if f.Key == "tank" {
			tankField = f
		}
	}
	if tankField.Value != "" || tankField.Prompt != "Полный бак или частичная заправка?" ||
		!slices.Equal(tankField.Choices, []string{"Полный бак", "Частичная заправка"}) {
		t.Fatalf("unexpected tank field: %+v", tankField)
	}
	fuelFields := watchFieldValues(fuelParse.Fields)
	if fuelFields["amountRub"] != "2800" || fuelFields["liters"] != "45" || fuelFields["odometerKm"] != "91200" {
		t.Fatalf("unexpected fuel values: %+v", fuelFields)
	}
	// Missing tank fails prepare validation.
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, fuelParse.Kind, fuelParse.Date, fuelFields), tok, "Idempotency-Key", fuelParse.IdempotencyKey),
		http.StatusBadRequest, "validation_error", "tank")

	// User picks «Полный бак» and confirms.
	fuelFields["tank"] = "Полный бак"
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, fuelParse.Kind, fuelParse.Date, fuelFields), tok, "Idempotency-Key", fuelParse.IdempotencyKey), http.StatusOK)
	fuelConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", fuelParse.IdempotencyKey), http.StatusCreated)
	if fuelConfirm.ID <= 0 || !fuelConfirm.Created || fuelConfirm.Message != "Записано" {
		t.Fatalf("unexpected fuel confirm: %+v", fuelConfirm)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", fuelParse.IdempotencyKey), http.StatusOK)

	// Partial tank also persists accurately.
	partialFields := watchFieldValues(nil)
	partialFields["amountRub"] = "1400"
	partialFields["liters"] = "22,5"
	partialFields["odometerKm"] = "91500"
	partialFields["tank"] = "Частичная заправка"
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, domain.WatchFuel, today, partialFields), tok, "Idempotency-Key", "partial-fuel"), http.StatusOK)
	partialConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", "partial-fuel"), http.StatusCreated)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", "partial-fuel"), http.StatusOK)

	// Case 4: «Справа стучит на кочках» -> symptom diary note capturing current odometer.
	symParse := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Справа стучит на кочках"}`, tok), http.StatusOK)
	if symParse.Kind != domain.WatchSymptom {
		t.Fatalf("unexpected symptom parse: %+v", symParse)
	}
	symFields := watchFieldValues(symParse.Fields)
	if symFields["text"] != "Справа стучит на кочках" {
		t.Fatalf("unexpected symptom fields: %+v", symParse.Fields)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, symParse.Kind, symParse.Date, symFields), tok, "Idempotency-Key", symParse.IdempotencyKey), http.StatusOK)
	symConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", symParse.IdempotencyKey), http.StatusCreated)
	if symConfirm.ID <= 0 || !symConfirm.Created || symConfirm.Message != "Записано" {
		t.Fatalf("unexpected symptom confirm: %+v", symConfirm)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", symParse.IdempotencyKey), http.StatusOK)

	// Verify readbacks via real garage endpoints.
	expenses := response[expensesList](t, request(api, "GET", carPath+"/expenses", "", owner), http.StatusOK).Items
	if len(expenses) != 4 {
		t.Fatalf("expected 4 expenses, got %+v", expenses)
	}
	var sawWash, sawEdited, sawFull, sawPartial bool
	for _, e := range expenses {
		switch e.ID {
		case washConfirm.ID:
			sawWash = e.Category == domain.Wash && e.Amount == 60000 && e.Date == today
		case editConfirm.ID:
			sawEdited = e.Category == domain.Wash && e.Amount == 75000 && e.Date == today
		case fuelConfirm.ID:
			sawFull = e.Category == domain.Fuel && e.Amount == 280000 && e.Liters != nil && *e.Liters == 45 &&
				e.OdometerKm != nil && *e.OdometerKm == 91200 && e.IsFullTank
		case partialConfirm.ID:
			sawPartial = e.Category == domain.Fuel && e.Amount == 140000 && e.Liters != nil && *e.Liters == 22.5 &&
				e.OdometerKm != nil && *e.OdometerKm == 91500 && !e.IsFullTank
		}
	}
	if !sawWash || !sawEdited || !sawFull || !sawPartial {
		t.Fatalf("garage expenses readback mismatch: %+v", expenses)
	}

	readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", carPath+"/odometer", "", owner), http.StatusOK).Items
	var sawManualOdo bool
	for _, r := range readings {
		if r.ID == odoConfirm.ID && r.OdometerKm == 84720 && r.RecordedDate == today && r.Source == "manual" {
			sawManualOdo = true
		}
	}
	if !sawManualOdo {
		t.Fatalf("garage odometer readback missing %d: %+v", odoConfirm.ID, readings)
	}

	carState := response[testCar](t, request(api, "GET", carPath, "", owner), http.StatusOK)
	if carState.OdometerKm != 91500 {
		t.Fatalf("car odometer = %d, want 91500", carState.OdometerKm)
	}

	symptoms := response[itemsResponse[testSymptom]](t, request(api, "GET", carPath+"/symptoms", "", owner), http.StatusOK).Items
	if len(symptoms) != 1 || symptoms[0].ID != symConfirm.ID || symptoms[0].Note != "Справа стучит на кочках" ||
		symptoms[0].OdometerKm == nil || *symptoms[0].OdometerKm != 91500 || symptoms[0].Date != today {
		t.Fatalf("garage symptoms readback mismatch: %+v", symptoms)
	}
}

func TestWatchCancelMissingFieldsAndValidation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	carPath := fmt.Sprintf("%s/%d", carsPath, car.ID)
	tok := response[issuedAutomationToken](t, request(api, "POST", carPath+"/automation-tokens", `{"name":"Watch","scope":"watch"}`, owner), http.StatusCreated).Token
	today := domain.Today()
	future := domain.AddCalendarDays(today, 2)

	// No-prepare cancel: parse only, never prepare -> no records and no pending.
	parsed := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"Мойка шестьсот"}`, tok), http.StatusOK)
	if p := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); p.Pending != nil {
		t.Fatalf("unexpected pending after parse only: %+v", p.Pending)
	}
	if items := response[expensesList](t, request(api, "GET", carPath+"/expenses", "", owner), http.StatusOK).Items; len(items) != 0 {
		t.Fatalf("unexpected expense after no-prepare cancel: %+v", items)
	}

	// Cancel after prepare: tombstones key without retaining draft data, blocks delayed prepare and confirm.
	fields := watchFieldValues(parsed.Fields)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, parsed.Kind, parsed.Date, fields), tok, "Idempotency-Key", parsed.IdempotencyKey), http.StatusOK)
	pending := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK)
	if pending.Pending == nil || pending.Pending.Saved || pending.Pending.IdempotencyKey != parsed.IdempotencyKey {
		t.Fatalf("unexpected pending before cancel: %+v", pending)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", parsed.IdempotencyKey), http.StatusOK)
	// Repeated close is idempotent.
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", "", tok, "Idempotency-Key", parsed.IdempotencyKey), http.StatusOK)
	if p := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); p.Pending != nil {
		t.Fatalf("pending remained after cancel: %+v", p.Pending)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", parsed.IdempotencyKey),
		http.StatusNotFound, "not_found", "")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare",
		marshalWatchPrepare(t, parsed.Kind, parsed.Date, fields), tok, "Idempotency-Key", parsed.IdempotencyKey),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	var status, payloadJSON, summary string
	var hashLen int
	if err := garage.db.DB.QueryRowContext(t.Context(), `
		SELECT status, payload_json, summary, length(payload_hash)
		FROM watch_submissions WHERE idempotency_key = ?`, parsed.IdempotencyKey).
		Scan(&status, &payloadJSON, &summary, &hashLen); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" || payloadJSON != "" || summary != "" || hashLen != 0 {
		t.Fatalf("cancelled row retained draft data: status=%q payload=%q summary=%q hashLen=%d", status, payloadJSON, summary, hashLen)
	}

	// Missing fields in parse return blank strings only for missing inputs.
	for _, tc := range []struct {
		text    string
		kind    domain.WatchKind
		missing string
		filled  string
	}{
		{"Мойка", domain.WatchExpense, "amountRub", "category"},
		{"600", domain.WatchExpense, "category", "amountRub"},
		{"Залил 45 литров на 2800", domain.WatchFuel, "odometerKm", "liters"},
		{"Пробег", domain.WatchOdometer, "odometerKm", ""},
		{"Симптом", domain.WatchSymptom, "text", ""},
	} {
		got := response[watchParseResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", fmt.Sprintf(`{"text":%q}`, tc.text), tok), http.StatusOK)
		vals := watchFieldValues(got.Fields)
		if got.Kind != tc.kind || vals[tc.missing] != "" || (tc.filled != "" && vals[tc.filled] == "") {
			t.Fatalf("parse(%q) = %+v", tc.text, got)
		}
	}

	// Parse input validation.
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", `{"text":"   "}`, tok), http.StatusBadRequest, "validation_error", "text")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/parse", fmt.Sprintf(`{"text":%q}`, strings.Repeat("а", 501)), tok), http.StatusBadRequest, "validation_error", "text")

	// Prepare validation: unused nonempty keys, unknown keys, fuel category on expense, invalid values, future date, headers, unknown confirm/close fields.
	badPrepares := []struct {
		body  string
		field string
	}{
		{marshalWatchPrepare(t, "unknown", today, map[string]string{}), "kind"},
		{marshalWatchPrepare(t, domain.WatchExpense, future, map[string]string{"category": "Мойка", "amountRub": "600"}), "date"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Топливо", "amountRub": "600"}), "category"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "", "amountRub": "600"}), "category"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Мойка", "amountRub": ""}), "amountRub"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Мойка", "amountRub": "0"}), "amountRub"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Мойка", "amountRub": "600", "liters": "10"}), "liters"},
		{marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Мойка", "amountRub": "600", "extra": ""}), "extra"},
		{marshalWatchPrepare(t, domain.WatchFuel, today, map[string]string{"amountRub": "2800", "liters": "45", "odometerKm": "91200", "tank": "full"}), "tank"},
		{marshalWatchPrepare(t, domain.WatchFuel, today, map[string]string{"amountRub": "2800", "liters": "45", "odometerKm": "91200", "tank": "Полный бак", "text": "note"}), "text"},
		{marshalWatchPrepare(t, domain.WatchOdometer, today, map[string]string{"odometerKm": "0"}), "odometerKm"},
		{marshalWatchPrepare(t, domain.WatchSymptom, today, map[string]string{"text": "   "}), "text"},
	}
	for _, tc := range badPrepares {
		requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", tc.body, tok, "Idempotency-Key", "bad-prep"),
			http.StatusBadRequest, "validation_error", tc.field)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", `{"kind":"odometer","date":"2026-12-14","fields":{"odometerKm":"100"}}`, tok),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{"extra":1}`, tok, "Idempotency-Key", "k1"),
		http.StatusBadRequest, "invalid_json", "")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{"extra":1}`, tok, "Idempotency-Key", "k1"),
		http.StatusBadRequest, "invalid_json", "")
}

func TestWatchReplayConflictAndDuplicateSeparateKeys(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	car := listCars(t, api, owner)[0]
	carPath := fmt.Sprintf("%s/%d", carsPath, car.ID)
	tok := response[issuedAutomationToken](t, request(api, "POST", carPath+"/automation-tokens", `{"name":"Watch","scope":"watch"}`, owner), http.StatusCreated).Token
	today := domain.Today()

	symptomBody := marshalWatchPrepare(t, domain.WatchSymptom, today, map[string]string{
		"category": "", "amountRub": "", "liters": "", "odometerKm": "", "tank": "", "text": "Секретная заметка для СТО",
	})
	otherBody := marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{
		"category": "Мойка", "amountRub": "600", "liters": "", "odometerKm": "", "tank": "", "text": "",
	})

	// Stage K1; second key K2 conflicts rather than overwriting K1.
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", symptomBody, tok, "Idempotency-Key", "k1"), http.StatusOK)
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", otherBody, tok, "Idempotency-Key", "k2"),
		http.StatusConflict, "watch_pending_conflict", "Idempotency-Key")
	// Re-preparing K1 with same payload is idempotent; with changed payload conflicts.
	prepReplay := response[watchPendingResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", symptomBody, tok, "Idempotency-Key", "k1"), http.StatusOK)
	if prepReplay.Pending == nil || prepReplay.Pending.Saved {
		t.Fatalf("unexpected pending replay: %+v", prepReplay)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", otherBody, tok, "Idempotency-Key", "k1"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")

	// Confirm K1 and simulate lost response: GET /pending reports saved=true; K2 still conflicts; retry confirm returns 200 created=false.
	first := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", "k1"), http.StatusCreated)
	savedPending := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK)
	if savedPending.Pending == nil || !savedPending.Pending.Saved || savedPending.Pending.IdempotencyKey != "k1" {
		t.Fatalf("expected unacknowledged saved pending, got %+v", savedPending)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", otherBody, tok, "Idempotency-Key", "k2"),
		http.StatusConflict, "watch_pending_conflict", "Idempotency-Key")
	// Closing unrelated key K2 must not affect K1.
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", "k2"), http.StatusOK)
	if still := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); still.Pending == nil || still.Pending.IdempotencyKey != "k1" {
		t.Fatalf("closing k2 cleared k1: %+v", still)
	}
	retry := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", "k1"), http.StatusOK)
	if retry.ID != first.ID || retry.Created || retry.Message != "Записано" {
		t.Fatalf("unexpected confirm replay: %+v", retry)
	}

	// Acknowledge via close: pending clears, copied note/payload/summary are wiped, receipt survives for replay.
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", "k1"), http.StatusOK)
	if cleared := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); cleared.Pending != nil {
		t.Fatalf("pending remained after close: %+v", cleared.Pending)
	}
	var payloadJSON, summary string
	var hashLen int
	if err := garage.db.DB.QueryRowContext(t.Context(), `
		SELECT payload_json, summary, length(payload_hash)
		FROM watch_submissions WHERE idempotency_key = 'k1'`).Scan(&payloadJSON, &summary, &hashLen); err != nil {
		t.Fatal(err)
	}
	if payloadJSON != "" || summary != "" || hashLen != 32 {
		t.Fatalf("acknowledged receipt retained sensitive text: payload=%q summary=%q hashLen=%d", payloadJSON, summary, hashLen)
	}

	// Late replay after close still returns saved receipt without duplicating and checks payload hash.
	lateConfirm := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", "k1"), http.StatusOK)
	if lateConfirm.ID != first.ID || lateConfirm.Created || lateConfirm.Message != "Записано" {
		t.Fatalf("unexpected late confirm replay: %+v", lateConfirm)
	}
	latePrep := response[watchPendingResult](t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", symptomBody, tok, "Idempotency-Key", "k1"), http.StatusOK)
	if latePrep.Pending == nil || !latePrep.Pending.Saved {
		t.Fatalf("unexpected late prepare replay: %+v", latePrep)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", otherBody, tok, "Idempotency-Key", "k1"),
		http.StatusConflict, "idempotency_conflict", "Idempotency-Key")
	if stillCleared := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", tok), http.StatusOK); stillCleared.Pending != nil {
		t.Fatalf("late replay reopened closed receipt: %+v", stillCleared.Pending)
	}

	// Two separate identical expenses with separate keys create two distinct garage records.
	for i, key := range []string{"wash-1", "wash-2"} {
		requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", otherBody, tok, "Idempotency-Key", key), http.StatusOK)
		res := response[hookReceipt](t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, tok, "Idempotency-Key", key), http.StatusCreated)
		if !res.Created || res.ID <= 0 {
			t.Fatalf("identical expense #%d not created: %+v", i+1, res)
		}
		requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/close", `{}`, tok, "Idempotency-Key", key), http.StatusOK)
	}
	expenses := response[expensesList](t, request(api, "GET", carPath+"/expenses", "", owner), http.StatusOK).Items
	if len(expenses) != 2 || expenses[0].ID == expenses[1].ID || expenses[0].Amount != 60000 || expenses[1].Amount != 60000 {
		t.Fatalf("expected 2 separate identical wash expenses, got %+v", expenses)
	}
	symptoms := response[itemsResponse[testSymptom]](t, request(api, "GET", carPath+"/symptoms", "", owner), http.StatusOK).Items
	if len(symptoms) != 1 || symptoms[0].ID != first.ID {
		t.Fatalf("expected 1 symptom after replays, got %+v", symptoms)
	}
}

func TestWatchRevokedExpiredArchivedAndReadOnlyPermissions(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), http.StatusCreated).Car
	car1Path := fmt.Sprintf("%s/%d", carsPath, car1.ID)
	car2Path := fmt.Sprintf("%s/%d", carsPath, car2.ID)
	today := domain.Today()

	tok1 := response[issuedAutomationToken](t, request(api, "POST", car1Path+"/automation-tokens", `{"name":"Watch 1","scope":"watch"}`, owner), http.StatusCreated)
	tok2 := response[issuedAutomationToken](t, request(api, "POST", car1Path+"/automation-tokens", `{"name":"Watch 2","scope":"watch"}`, owner), http.StatusCreated)
	car2Tok := response[issuedAutomationToken](t, request(api, "POST", car2Path+"/automation-tokens", `{"name":"Car 2","scope":"watch"}`, owner), http.StatusCreated)

	washBody := marshalWatchPrepare(t, domain.WatchExpense, today, map[string]string{"category": "Мойка", "amountRub": "600"})
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", washBody, tok1.Token, "Idempotency-Key", "k-active"), http.StatusOK)

	// Car2 token is completely isolated from Car1 pending state.
	if p := response[watchPendingResult](t, hookRequest(api, "GET", "/api/v1/hooks/watch/pending", "", car2Tok.Token), http.StatusOK); p.Pending != nil {
		t.Fatalf("car2 saw car1 pending: %+v", p.Pending)
	}
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/confirm", `{}`, car2Tok.Token, "Idempotency-Key", "k-active"), http.StatusNotFound)

	assertAllWatchStatus := func(token string, want int, code string) {
		t.Helper()
		for _, req := range []struct{ method, path, body string }{
			{"POST", "/api/v1/hooks/watch/parse", `{"text":"Мойка шестьсот"}`},
			{"GET", "/api/v1/hooks/watch/pending", ""},
			{"POST", "/api/v1/hooks/watch/prepare", washBody},
			{"POST", "/api/v1/hooks/watch/confirm", `{}`},
			{"POST", "/api/v1/hooks/watch/close", `{}`},
		} {
			requireErrorCode(t, hookRequest(api, req.method, req.path, req.body, token, "Idempotency-Key", "k-active"), want, code, "")
		}
	}

	// Revoked token is blocked on every endpoint and cascades its staged row.
	requireStatus(t, request(api, "DELETE", car1Path+"/automation-tokens/"+strconv.FormatInt(tok1.Item.ID, 10), "", owner), http.StatusNoContent)
	assertAllWatchStatus(tok1.Token, http.StatusUnauthorized, "unauthorized")
	var remainingRows int
	if err := garage.db.DB.QueryRowContext(t.Context(), `SELECT COUNT(*) FROM watch_submissions WHERE token_id = ?`, tok1.Item.ID).Scan(&remainingRows); err != nil {
		t.Fatal(err)
	}
	if remainingRows != 0 {
		t.Fatalf("revoked token left %d watch_submissions rows", remainingRows)
	}

	// Stage on tok2, then test archived car, read-only permissions, and expiry.
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/watch/prepare", washBody, tok2.Token, "Idempotency-Key", "k-active"), http.StatusOK)

	requireStatus(t, request(api, "POST", car1Path+"/archive", "", owner), http.StatusNoContent)
	assertAllWatchStatus(tok2.Token, http.StatusUnauthorized, "unauthorized")
	requireStatus(t, request(api, "POST", car1Path+"/unarchive", "", owner), http.StatusNoContent)

	// Downgrade owner to read-only (no whitelist, no channel membership, no active guest invite).
	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE users SET whitelisted = 0, channel_member = 0, has_joined_channel = 1 WHERE telegram_id = ?`, ownerID); err != nil {
		t.Fatal(err)
	}
	assertAllWatchStatus(tok2.Token, http.StatusForbidden, "READ_ONLY")

	// Restore write access, then expire token.
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE automation_tokens SET expires_at = ? WHERE id = ?`, time.Now().Unix(), tok2.Item.ID); err != nil {
		t.Fatal(err)
	}
	assertAllWatchStatus(tok2.Token, http.StatusUnauthorized, "unauthorized")

	// Car1 and Car2 have zero persisted records from blocked calls.
	if items := response[expensesList](t, request(api, "GET", car1Path+"/expenses", "", owner), http.StatusOK).Items; len(items) != 0 {
		t.Fatalf("blocked watch calls mutated car1: %+v", items)
	}
	if items := response[expensesList](t, request(api, "GET", car2Path+"/expenses", "", owner), http.StatusOK).Items; len(items) != 0 {
		t.Fatalf("car2 mutated: %+v", items)
	}
}
