package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type odometerResponse struct {
	Reading domain.Reading `json:"reading"`
}

func TestOdometerIdempotency(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	post := func(body, key string) *httptest.ResponseRecorder {
		if key == "" {
			return request(api, "POST", "/api/v1/cars/1/odometer", body, cookie)
		}
		return request(api, "POST", "/api/v1/cars/1/odometer", body, cookie, "Idempotency-Key", key)
	}

	// Existing callers without a key keep creating readings on every request.
	requireStatus(t, post(`{"odometerKm":81001}`, ""), http.StatusCreated)
	requireStatus(t, post(`{"odometerKm":81002}`, ""), http.StatusCreated)

	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			results <- post(`{"odometerKm":82000,"recordedDate":"2026-12-09"}`, "offline-odo")
		}()
	}
	first, second := <-results, <-results
	if first.Code == http.StatusOK {
		first, second = second, first
	}
	created := response[odometerResponse](t, first, http.StatusCreated)
	replayed := response[odometerResponse](t, second, http.StatusOK)
	if created.Reading.ID == 0 || created.Reading.ID != replayed.Reading.ID ||
		created.Reading.OdometerKm != 82000 || created.Reading.RecordedDate != "2026-12-09" {
		t.Fatalf("odometer replay = %+v / %+v", created.Reading, replayed.Reading)
	}
	requireErrorCode(t, post(`{"odometerKm":82001,"recordedDate":"2026-12-09"}`, "offline-odo"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, post(`{"odometerKm":82000,"recordedDate":"2026-12-10"}`, "offline-odo"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, request(api, "POST", "/api/v1/cars/1/odometer", `{"odometerKm":83000}`, cookie,
		"Idempotency-Key", strings.Repeat("k", 129)), http.StatusBadRequest, "validation_error", "Idempotency-Key")

	// Omitting recordedDate uses today, and the same omitted shape replays.
	implicit := response[odometerResponse](t, post(`{"odometerKm":83000}`, "implicit-date"), http.StatusCreated)
	implicitReplay := response[odometerResponse](t, post(`{"odometerKm":83000}`, "implicit-date"), http.StatusOK)
	if implicitReplay.Reading.ID != implicit.Reading.ID || implicit.Reading.RecordedDate != domain.Today() {
		t.Fatalf("implicit date replay = %+v / %+v", implicit.Reading, implicitReplay.Reading)
	}

	readings := response[struct{ Items []domain.Reading }](t, request(api, "GET", "/api/v1/cars/1/odometer", "", cookie), http.StatusOK)
	if len(readings.Items) != 4 {
		t.Fatalf("readings after duplicate requests = %d, want 4", len(readings.Items))
	}
}

func TestOdometerRejectsFutureDateAndArchivedCar(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	post := func(km int, date, key string) *httptest.ResponseRecorder {
		return request(api, "POST", "/api/v1/cars/1/odometer",
			fmt.Sprintf(`{"odometerKm":%d,"recordedDate":%q}`, km, date), cookie, "Idempotency-Key", key)
	}

	// The last calendar day that exists somewhere on Earth is still accepted.
	future := time.Now().UTC().AddDate(0, 0, 2).Format(time.DateOnly)
	requireErrorCode(t, post(90000, future, "future"), http.StatusBadRequest, "validation_error", "recordedDate")
	saved := response[odometerResponse](t, post(82000, domain.MaxClientToday(), "latest-day"), http.StatusCreated)

	requireStatus(t, request(api, "POST", "/api/v1/cars/1/archive", "", cookie), http.StatusNoContent)
	requireStatus(t, post(83000, "2026-12-09", "archived"), http.StatusNotFound)
	replayed := response[odometerResponse](t, post(82000, domain.MaxClientToday(), "latest-day"), http.StatusOK)
	if replayed.Reading.ID != saved.Reading.ID {
		t.Fatalf("archived replay = %+v, want %+v", replayed.Reading, saved.Reading)
	}
}

func TestSymptomOfflineDateAndOdometerReplay(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	send := func(key string, fields []struct{ k, v string }) *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, "/api/v1/cars/1/symptoms", cookie, fields, nil,
			"Idempotency-Key", key)
	}
	symptomFields := func(date, odometer, note string, zones ...string) []struct{ k, v string } {
		fields := []struct{ k, v string }{{"note", note}}
		if date != "" {
			fields = append(fields, struct{ k, v string }{"date", date})
		}
		if odometer != "" {
			fields = append(fields, struct{ k, v string }{"odometerKm", odometer})
		}
		for _, zone := range zones {
			fields = append(fields, struct{ k, v string }{"zone", zone})
		}
		return fields
	}

	first := response[testSymptom](t, send("offline-symptom", symptomFields("2026-11-05", "77000", "Стук спереди", "engine", "brakes")), http.StatusCreated)
	if first.Date != "2026-11-05" || first.OdometerKm == nil || *first.OdometerKm != 77000 {
		t.Fatalf("offline symptom did not keep date/odometer: %+v", first)
	}
	// A later odometer reading must not rewrite the captured values.
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/odometer", `{"odometerKm":80000,"recordedDate":"2026-12-01"}`, cookie), http.StatusCreated)
	// Zone order does not change the request identity.
	replay := response[testSymptom](t, send("offline-symptom", symptomFields("2026-11-05", "77000", "Стук спереди", "brakes", "engine")), http.StatusOK)
	if replay.ID != first.ID || replay.Date != first.Date || replay.OdometerKm == nil || *replay.OdometerKm != 77000 {
		t.Fatalf("offline symptom replay changed: %+v vs %+v", first, replay)
	}
	requireErrorCode(t, send("offline-symptom", symptomFields("2026-11-06", "77000", "Стук спереди", "engine", "brakes")),
		http.StatusConflict, "symptom_already_saved", "Idempotency-Key")
	requireErrorCode(t, send("offline-symptom", symptomFields("2026-11-05", "77001", "Стук спереди", "engine", "brakes")),
		http.StatusConflict, "symptom_already_saved", "Idempotency-Key")
	requireErrorCode(t, send("offline-symptom", symptomFields("2026-11-05", "77000", "Другой текст", "engine", "brakes")),
		http.StatusConflict, "symptom_already_saved", "Idempotency-Key")
	requireErrorCode(t, send("offline-symptom", symptomFields("2026-11-05", "77000", "Стук спереди", "engine")),
		http.StatusConflict, "symptom_already_saved", "Idempotency-Key")

	// Omitting date and odometer keeps the previous server behavior.
	implicit := response[testSymptom](t, send("implicit-symptom", symptomFields("", "", "Шум сзади")), http.StatusCreated)
	if implicit.Date != domain.Today() || implicit.OdometerKm == nil || *implicit.OdometerKm != 80000 {
		t.Fatalf("implicit symptom values = %+v", implicit)
	}
	requireErrorCode(t, send("bad-odometer", symptomFields("", "abc", "Шум")),
		http.StatusBadRequest, "validation_error", "odometerKm")

	entries := response[itemsResponse[testSymptom]](t, request(api, "GET", "/api/v1/cars/1/symptoms", "", cookie), http.StatusOK).Items
	if len(entries) != 2 || entries[0].Note != "Шум сзади" {
		t.Fatalf("symptom list after replay = %+v", entries)
	}
}

func TestIdempotencyIsScopedPerCar(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	if err := garage.db.GrantWhitelist(t.Context(), 101); err != nil {
		t.Fatal(err)
	}
	api := garage.handler
	cookie := loginAs(t, api, 101)
	request(api, "POST", carsPath, `{"name":"Вторая"}`, cookie)
	cars := listCars(t, api, cookie)
	if len(cars) != 2 {
		t.Fatalf("cars = %+v", cars)
	}
	first := fmt.Sprintf("%s/%d", carsPath, cars[0].ID)
	second := fmt.Sprintf("%s/%d", carsPath, cars[1].ID)

	x := response[testExpense](t, request(api, "POST", first+"/expenses", fuelExpense, cookie, "Idempotency-Key", "shared"), http.StatusCreated)
	y := response[testExpense](t, request(api, "POST", second+"/expenses", fuelExpense, cookie, "Idempotency-Key", "shared"), http.StatusCreated)
	if x.ID == y.ID {
		t.Fatalf("same expense across cars: %+v", x)
	}
	odoX := response[odometerResponse](t, request(api, "POST", first+"/odometer", `{"odometerKm":84000,"recordedDate":"2026-12-01"}`, cookie, "Idempotency-Key", "shared"), http.StatusCreated)
	odoY := response[odometerResponse](t, request(api, "POST", second+"/odometer", `{"odometerKm":84000,"recordedDate":"2026-12-01"}`, cookie, "Idempotency-Key", "shared"), http.StatusCreated)
	if odoX.Reading.ID == odoY.Reading.ID {
		t.Fatalf("same reading across cars: %+v", odoX)
	}
	fields := []struct{ k, v string }{{"note", "Заметка"}, {"date", "2026-12-01"}, {"odometerKm", "84000"}}
	symX := response[testSymptom](t, multipartCompleteRequest(t, api, first+"/symptoms", cookie, fields, nil, "Idempotency-Key", "shared"), http.StatusCreated)
	symY := response[testSymptom](t, multipartCompleteRequest(t, api, second+"/symptoms", cookie, fields, nil, "Idempotency-Key", "shared"), http.StatusCreated)
	if symX.ID == symY.ID {
		t.Fatalf("same symptom across cars: %+v", symX)
	}
}

func TestOfflineExpenseReplayAfterServerRestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	const requestID = "9a680f51-4a5c-4e20-b527-e16ff61f2832"
	for i, status := range []int{http.StatusCreated, http.StatusOK} {
		g := openGarage(t, dir, devConfig(), "")
		if err := g.db.EnableSummaryReaders(t.Context()); err != nil {
			t.Fatal(err)
		}
		cookie := devLogin(t, g.handler)
		car := carPath(listCars(t, g.handler, cookie)[0].ID)
		// The client loses the first response and sends the same persisted request after login.
		requireStatus(t, request(g.handler, "POST", car+"/expenses", fuelExpense, cookie, "Idempotency-Key", requestID), status)
		if i == 1 {
			requireSummary(t, request(g.handler, "GET", car+"/summary?month=2026-12", "", cookie), 320000, 1, 1, 48.5)
		}
		g.close()
	}
}
