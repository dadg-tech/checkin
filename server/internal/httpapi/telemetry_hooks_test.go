package httpapi_test

import (
	"bytes"
	"compress/gzip"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func gzipTestBody(t *testing.T, raw string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := gzip.NewWriter(&buf)
	if _, err := writer.Write([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func obdTripPayload(id, startedAt, secondAt, endedAt string) string {
	return fmt.Sprintf(`{
  "id": "%s",
  "startedAt": "%s",
  "endedAt": "%s",
  "vin": "WBA00000000000000",
  "adapterName": "Vgate iCar Pro",
  "isAutoDetected": false,
  "durationSeconds": 900,
  "samples": [
    {"timestamp": "%s", "rpm": 900, "speedKmh": 18, "engineLoadPercent": 22.5, "throttlePercent": 10.5, "coolantTempC": 76, "fuelLevelPercent": 62, "moduleVoltage": 13.9, "intakeAirTempC": 24, "mapKPa": 35, "mafGramsPerSec": 3.8, "acceleratorPedalPercent": 9.5, "oilTempC": 82, "barometricPressureKPa": 101, "latitude": 55.75, "longitude": 37.62, "rawHex": {"010C": "1AF8", "010D": "12"}},
    {"timestamp": "%s", "rpm": 3150, "speedKmh": 94, "engineLoadPercent": 48.5, "throttlePercent": 31.5, "coolantTempC": 91, "fuelLevelPercent": 61.5, "moduleVoltage": 14.2, "intakeAirTempC": 26, "mapKPa": 88, "mafGramsPerSec": 12.4, "acceleratorPedalPercent": 28.5, "oilTempC": 95, "barometricPressureKPa": 101, "latitude": 55.76, "longitude": 37.64, "rawHex": {"010C": "3136", "010D": "5E"}}
  ],
  "dtcSnapshots": [
    {"timestamp": "%s", "milOn": true, "dtcCount": 2, "codes": ["P0171", "U0100"], "rawHex": "43010171020000", "capturedBeforeTripStart": true}
  ]
}`, id, startedAt, endedAt, startedAt, secondAt, startedAt)
}

func TestTelemetryTokenScopeAndTransportRules(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car1 := listCars(t, api, owner)[0]
	_ = response[struct{ Car domain.CarOption }](t,
		request(api, "POST", carsPath, `{"name":"Second"}`, owner), http.StatusCreated)
	car1Tokens := fmt.Sprintf("%s/%d/automation-tokens", carsPath, car1.ID)

	issued := response[issuedAutomationToken](t,
		request(api, "POST", car1Tokens, `{"name":"OBD logger","scope":"telemetry"}`, owner), http.StatusCreated)
	if issued.Item.Scope != domain.AutomationTelemetry || !strings.HasPrefix(issued.Token, "cka_") || len(issued.Token) != 68 {
		t.Fatalf("issued telemetry token = %+v", issued)
	}
	fuelTok := response[issuedAutomationToken](t,
		request(api, "POST", car1Tokens, `{"name":"Fuel","scope":"fuel"}`, owner), http.StatusCreated).Token

	listed := request(api, "GET", car1Tokens, "", owner)
	items := response[itemsResponse[store.AutomationToken]](t, listed, http.StatusOK).Items
	sawTelemetry := false
	for _, item := range items {
		if item.Scope == domain.AutomationTelemetry && item.ID == issued.Item.ID {
			sawTelemetry = true
		}
	}
	if len(items) != 2 || !sawTelemetry || strings.Contains(listed.Body.String(), issued.Token) {
		t.Fatalf("telemetry token list = %s", listed.Body.String())
	}

	telemetryBody := `{"source":"obd2","observedAt":"2026-12-20T10:00:00Z","externalId":"scope-check"}`
	tripBody := obdTripPayload("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", "2026-12-20T10:00:00Z", "2026-12-20T10:00:30Z", "2026-12-20T10:15:00Z")
	for _, path := range []string{"/api/v1/hooks/telemetry", "/api/v1/hooks/obd-trips"} {
		requireErrorCode(t, hookRequest(api, "POST", path, telemetryBody, fuelTok), http.StatusForbidden, "insufficient_scope", "")
		requireErrorCode(t, hookRequest(api, "POST", path, telemetryBody, issued.Token, "Origin", "https://garage.example"), http.StatusForbidden, "forbidden_origin", "")
		requireErrorCode(t, request(api, "POST", path, telemetryBody, nil, "Authorization", "Bearer "+issued.Token), http.StatusForbidden, "tls_required", "")
		requireErrorCode(t, hookRequest(api, "POST", path, telemetryBody, "cka_"+strings.Repeat("0", 64)), http.StatusUnauthorized, "unauthorized", "")
		requireStatus(t, hookRequest(api, "POST", path, telemetryBody, ""), http.StatusUnauthorized)

		cookieOnly := httptest.NewRequest("POST", "https://garage.example"+path, strings.NewReader(telemetryBody))
		cookieOnly.AddCookie(owner)
		cookieW := httptest.NewRecorder()
		api.ServeHTTP(cookieW, cookieOnly)
		requireStatus(t, cookieW, http.StatusUnauthorized)

		wrongMethod := hookRequest(api, "PUT", path, "", issued.Token)
		requireStatus(t, wrongMethod, http.StatusMethodNotAllowed)
		if wrongMethod.Header().Get("Allow") != "POST" {
			t.Fatalf("%s Allow = %q", path, wrongMethod.Header().Get("Allow"))
		}
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", `{}`, issued.Token, "Idempotency-Key", "k1"),
		http.StatusForbidden, "insufficient_scope", "")
	requireErrorCode(t, hookRequest(api, "GET", "/api/v1/hooks/widget-summary", "", issued.Token),
		http.StatusForbidden, "insufficient_scope", "")
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/%d", carsPath, car1.ID), "", nil,
		"Authorization", "Bearer "+issued.Token), http.StatusUnauthorized)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/mcp", `{"jsonrpc":"2.0","id":1,"method":"ping"}`, issued.Token), http.StatusUnauthorized)

	revokePath := fmt.Sprintf("%s/%d", car1Tokens, issued.Item.ID)
	requireStatus(t, request(api, "DELETE", revokePath, "", owner), http.StatusNoContent)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/telemetry", telemetryBody, issued.Token), http.StatusUnauthorized)
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips", tripBody, issued.Token), http.StatusUnauthorized)
}

func TestTelemetrySnapshotHook(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	actor := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", owner), http.StatusOK).User
	car := listCars(t, api, owner)[0]
	carPathValue := carPath(car.ID)
	tokens := carPathValue + "/automation-tokens"
	token := response[issuedAutomationToken](t,
		request(api, "POST", tokens, `{"name":"Snapshot","scope":"telemetry"}`, owner), http.StatusCreated).Token

	body := `{"source":"obd2","observedAt":"2026-12-20T18:00:00+03:00","odometerKm":800,"batteryV":12.6,"fuelPct":55,"dtcCodes":["p0171"],"externalId":"snap-1"}`
	created := response[domain.StoredTelemetryEvent](t,
		hookRequest(api, "POST", "/api/v1/hooks/telemetry", body, token), http.StatusCreated)
	if created.ID <= 0 || created.Source != domain.TelemetryOBD2 || created.ExternalID != "snap-1" ||
		created.OdometerKm == nil || *created.OdometerKm != 800 || created.BatteryV == nil || *created.BatteryV != 12.6 ||
		created.FuelPct == nil || *created.FuelPct != 55 || len(created.DTCCodes) != 1 || created.DTCCodes[0] != "P0171" ||
		created.CreatedBy == nil || created.CreatedBy.ID != actor.ID {
		t.Fatalf("created snapshot = %+v", created)
	}
	replay := response[domain.StoredTelemetryEvent](t,
		hookRequest(api, "POST", "/api/v1/hooks/telemetry", body, token), http.StatusOK)
	if replay.ID != created.ID || replay.CreatedBy == nil || replay.CreatedBy.ID != actor.ID {
		t.Fatalf("replay snapshot = %+v", replay)
	}
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/telemetry",
		strings.Replace(body, `"odometerKm":800`, `"odometerKm":-1`, 1), token),
		http.StatusBadRequest, "validation_error", "odometerKm")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/telemetry",
		`{"source":"obd2","observedAt":"2026-12-20T10:00:00Z","externalId":"`+strings.Repeat("a", 16<<10)+`"}`, token),
		http.StatusRequestEntityTooLarge, "body_too_large", "")

	drafts := response[itemsResponse[domain.DTCDraft]](t,
		request(api, "GET", carPathValue+"/dtc-drafts", "", owner), http.StatusOK).Items
	if len(drafts) != 1 || drafts[0].DTCCode != "P0171" || drafts[0].Status != domain.DTCDraftOpen {
		t.Fatalf("dtc drafts = %+v", drafts)
	}
	readings := response[itemsResponse[domain.Reading]](t,
		request(api, "GET", carPathValue+"/odometer", "", owner), http.StatusOK).Items
	if len(readings) != 1 || readings[0].OdometerKm != 800 {
		t.Fatalf("odometer readings = %+v", readings)
	}
}

func TestOBDTripHookAndReadEndpoints(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	actor := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", owner), http.StatusOK).User
	car1 := listCars(t, api, owner)[0]
	car2 := response[struct{ Car domain.CarOption }](t,
		request(api, "POST", carsPath, `{"name":"Second"}`, owner), http.StatusCreated).Car
	car1Path := carPath(car1.ID)
	car2Path := carPath(car2.ID)
	token := response[issuedAutomationToken](t,
		request(api, "POST", car1Path+"/automation-tokens", `{"name":"OBD","scope":"telemetry"}`, owner), http.StatusCreated).Token

	const firstID = "11111111-2222-3333-4444-555555555555"
	firstBody := obdTripPayload(firstID, "2026-12-20T10:00:00Z", "2026-12-20T10:00:30Z", "2026-12-20T10:15:00Z")
	created := response[domain.StoredOBDTrip](t,
		hookRequest(api, "POST", "/api/v1/hooks/obd-trips", firstBody, token), http.StatusCreated)
	if created.ID <= 0 || created.CarID != car1.ID || created.ExternalID != firstID ||
		created.VIN != "WBA00000000000000" || created.AdapterName != "Vgate iCar Pro" ||
		created.IsAutoDetected || created.DurationSeconds != 900 || created.SampleCount != 2 ||
		created.DTCCount != 2 || created.MaxRPM == nil || *created.MaxRPM != 3150 ||
		created.MaxSpeedKmh == nil || *created.MaxSpeedKmh != 94 || created.MaxCoolantC == nil || *created.MaxCoolantC != 91 ||
		created.MinCoolantC == nil || *created.MinCoolantC != 76 || created.AvgVoltage == nil ||
		math.Abs(*created.AvgVoltage-14.05) > 1e-9 || created.OdometerKm != nil ||
		created.TelemetryEventID == nil || created.CreatedBy == nil || created.CreatedBy.ID != actor.ID {
		t.Fatalf("created trip = %+v", created)
	}

	latest := response[domain.StoredTelemetryEvent](t,
		request(api, "GET", car1Path+"/telemetry/latest", "", owner), http.StatusOK)
	if latest.Source != domain.TelemetryOBD2 || latest.ExternalID != firstID ||
		latest.BatteryV == nil || *latest.BatteryV != 14.2 || latest.FuelPct == nil || *latest.FuelPct != 61.5 ||
		latest.OdometerKm != nil || len(latest.DTCCodes) != 2 || latest.DTCCodes[0] != "P0171" || latest.DTCCodes[1] != "U0100" {
		t.Fatalf("summary telemetry = %+v", latest)
	}
	if drafts := response[itemsResponse[domain.DTCDraft]](t,
		request(api, "GET", car1Path+"/dtc-drafts", "", owner), http.StatusOK).Items; len(drafts) != 2 {
		t.Fatalf("dtc drafts = %+v", drafts)
	}

	var compressed []byte
	if err := garage.db.DB.QueryRowContext(t.Context(), `SELECT payload_gzip FROM car_obd_trips WHERE id = ?`, created.ID).Scan(&compressed); err != nil {
		t.Fatal(err)
	}
	reader, err := gzip.NewReader(bytes.NewReader(compressed))
	if err != nil {
		t.Fatalf("stored payload is not gzip: %v", err)
	}
	var storedPayload domain.OBDTripIngest
	if err := json.NewDecoder(reader).Decode(&storedPayload); err != nil {
		t.Fatal(err)
	}
	_ = reader.Close()
	if storedPayload.ID != firstID || len(storedPayload.Samples) != 2 ||
		storedPayload.Samples[0].RawHex["010C"] != "1AF8" ||
		len(storedPayload.DTCSnapshots) != 1 || storedPayload.DTCSnapshots[0].RawHex != "43010171020000" ||
		!storedPayload.DTCSnapshots[0].CapturedBeforeTripStart {
		t.Fatalf("stored trip payload = %+v", storedPayload)
	}

	replay := response[domain.StoredOBDTrip](t,
		hookRequest(api, "POST", "/api/v1/hooks/obd-trips", firstBody, token), http.StatusOK)
	if replay.ID != created.ID || replay.ExternalID != firstID {
		t.Fatalf("replay trip = %+v", replay)
	}
	if count := migrationCount(t, garage.db, "SELECT COUNT(*) FROM car_obd_trips WHERE car_id = ?", car1.ID); count != 1 {
		t.Fatalf("trip rows after replay = %d", count)
	}
	if count := migrationCount(t, garage.db, "SELECT COUNT(*) FROM car_telemetry_events WHERE car_id = ?", car1.ID); count != 1 {
		t.Fatalf("telemetry rows after replay = %d", count)
	}
	if count := migrationCount(t, garage.db, "SELECT COUNT(*) FROM dtc_symptom_drafts WHERE car_id = ?", car1.ID); count != 2 {
		t.Fatalf("dtc draft rows after replay = %d", count)
	}

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips",
		strings.Replace(firstBody, `"endedAt": "2026-12-20T10:15:00Z"`, `"endedAt": "2026-12-20T09:00:00Z"`, 1), token),
		http.StatusBadRequest, "validation_error", "endedAt")

	const conflictID = "44444444-5555-6666-7777-888888888888"
	requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/telemetry",
		`{"source":"obd2","observedAt":"2020-01-01T00:00:00Z","externalId":"`+conflictID+`"}`, token), http.StatusCreated)
	conflictBody := obdTripPayload(conflictID, "2026-12-22T10:00:00Z", "2026-12-22T10:00:30Z", "2026-12-22T10:15:00Z")
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips", conflictBody, token),
		http.StatusConflict, "idempotency_conflict", "id")
	if count := migrationCount(t, garage.db, "SELECT COUNT(*) FROM car_obd_trips WHERE car_id = ?", car1.ID); count != 1 {
		t.Fatalf("trip rows after conflict = %d", count)
	}

	const secondID = "22222222-3333-4444-5555-666666666666"
	secondBody := strings.Replace(
		obdTripPayload(secondID, "2026-12-21T10:00:00Z", "2026-12-21T10:00:30Z", "2026-12-21T10:15:00Z"),
		`"durationSeconds": 900,`, `"durationSeconds": 900, "odometerKm": 43210.6,`, 1)
	second := response[domain.StoredOBDTrip](t,
		hookRequest(api, "POST", "/api/v1/hooks/obd-trips", string(gzipTestBody(t, secondBody)), token,
			"Content-Encoding", "gzip"), http.StatusCreated)
	if second.ExternalID != secondID || second.OdometerKm == nil || *second.OdometerKm != 43211 {
		t.Fatalf("gzip trip = %+v", second)
	}
	readings := response[itemsResponse[domain.Reading]](t,
		request(api, "GET", car1Path+"/odometer", "", owner), http.StatusOK).Items
	if len(readings) != 1 || readings[0].OdometerKm != 43211 {
		t.Fatalf("odometer readings after gzip trip = %+v", readings)
	}

	listed := response[itemsResponse[domain.StoredOBDTrip]](t,
		request(api, "GET", car1Path+"/obd-trips", "", owner), http.StatusOK).Items
	if len(listed) != 2 || listed[0].ID != second.ID || listed[1].ID != created.ID {
		t.Fatalf("trip list = %+v", listed)
	}
	limited := response[itemsResponse[domain.StoredOBDTrip]](t,
		request(api, "GET", car1Path+"/obd-trips?limit=1", "", owner), http.StatusOK).Items
	if len(limited) != 1 || limited[0].ID != second.ID {
		t.Fatalf("limited trip list = %+v", limited)
	}
	requireErrorCode(t, request(api, "GET", car1Path+"/obd-trips?limit=0", "", owner),
		http.StatusBadRequest, "validation_error", "limit")

	detail := response[domain.StoredOBDTripDetail](t,
		request(api, "GET", fmt.Sprintf("%s/obd-trips/%d", car1Path, created.ID), "", owner), http.StatusOK)
	if detail.ID != created.ID || len(detail.Samples) != 2 || len(detail.DTCSnapshots) != 1 ||
		detail.Samples[1].RPM == nil || *detail.Samples[1].RPM != 3150 ||
		detail.Samples[1].SpeedKmh == nil || *detail.Samples[1].SpeedKmh != 94 ||
		detail.DTCSnapshots[0].Codes[0] != "P0171" || detail.DTCSnapshots[0].RawHex != "43010171020000" {
		t.Fatalf("trip detail = %+v", detail)
	}

	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips",
		`{"id":"`+strings.Repeat("a", 5<<20+1024)+`"}`, token),
		http.StatusRequestEntityTooLarge, "body_too_large", "")
	fatBody := `{"id":"x","adapterName":"` + strings.Repeat("a", 10<<20+1024) + `"}`
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips",
		string(gzipTestBody(t, fatBody)), token, "Content-Encoding", "gzip"),
		http.StatusRequestEntityTooLarge, "body_too_large", "")

	var oversizedSamples strings.Builder
	oversizedSamples.WriteString(`{"id":"oversized-samples","startedAt":"2026-12-20T10:00:00Z","adapterName":"A","durationSeconds":1,"samples":[`)
	for i := 0; i <= 50000; i++ {
		if i > 0 {
			oversizedSamples.WriteByte(',')
		}
		oversizedSamples.WriteString(`{"timestamp":"2026-12-20T10:00:00Z"}`)
	}
	oversizedSamples.WriteString(`],"dtcSnapshots":[]}`)
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips", oversizedSamples.String(), token),
		http.StatusBadRequest, "invalid_json", "")

	var oversizedSnapshots strings.Builder
	oversizedSnapshots.WriteString(`{"id":"oversized-snapshots","startedAt":"2026-12-20T10:00:00Z","adapterName":"A","durationSeconds":1,"samples":[],"dtcSnapshots":[`)
	for i := 0; i <= 500; i++ {
		if i > 0 {
			oversizedSnapshots.WriteByte(',')
		}
		oversizedSnapshots.WriteString(`{"timestamp":"2026-12-20T10:00:00Z","milOn":false,"dtcCount":0,"codes":[],"rawHex":""}`)
	}
	oversizedSnapshots.WriteString(`]}`)
	requireErrorCode(t, hookRequest(api, "POST", "/api/v1/hooks/obd-trips", oversizedSnapshots.String(), token),
		http.StatusBadRequest, "invalid_json", "")

	if foreign := response[itemsResponse[domain.StoredOBDTrip]](t,
		request(api, "GET", car2Path+"/obd-trips", "", owner), http.StatusOK).Items; len(foreign) != 0 {
		t.Fatalf("foreign car trips = %+v", foreign)
	}
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/obd-trips/%d", car2Path, created.ID), "", owner), http.StatusNotFound)
	if foreign := response[itemsResponse[domain.DTCDraft]](t,
		request(api, "GET", car2Path+"/dtc-drafts", "", owner), http.StatusOK).Items; len(foreign) != 0 {
		t.Fatalf("foreign car drafts = %+v", foreign)
	}
	if foreign := response[itemsResponse[domain.Reading]](t,
		request(api, "GET", car2Path+"/odometer", "", owner), http.StatusOK).Items; len(foreign) != 0 {
		t.Fatalf("foreign car readings = %+v", foreign)
	}
	if count := migrationCount(t, garage.db, "SELECT COUNT(*) FROM car_obd_trips WHERE car_id = ?", car2.ID); count != 0 {
		t.Fatalf("foreign car trip rows = %d", count)
	}
}

func migrationCount(t *testing.T, db *store.Store, query string, args ...any) int {
	t.Helper()
	var count int
	if err := db.DB.QueryRowContext(t.Context(), query, args...).Scan(&count); err != nil {
		t.Fatal(err)
	}
	return count
}
