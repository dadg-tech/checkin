package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/storetest"
)

const receiptExpenses = `{"items":[
	{"category":"fuel","comment":"АИ-95","amountKopecks":320001,"liters":48.5,"odometerKm":84200,"isFullTank":false,"date":"2026-12-11","source":"photo"},
	{"category":"other","comment":"Омывайка","amountKopecks":34999,"liters":null,"date":"2026-12-11","source":"photo"}
]}`

func TestReceiptExpensesReplayAndIsolation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	car := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	other := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	post := func(path string, cookie *http.Cookie, body string) *httptest.ResponseRecorder {
		return request(api, "POST", path+"/receipts/expenses", body, cookie, "Idempotency-Key", "split")
	}
	requireStatus(t, post(car, nil, receiptExpenses), http.StatusUnauthorized)
	requireStatus(t, post(car, bob, receiptExpenses), http.StatusNotFound)
	results := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { results <- post(car, alice, receiptExpenses) }()
	}
	first, replay := <-results, <-results
	if first.Code != http.StatusCreated {
		first, replay = replay, first
	}
	saved := response[expensesList](t, first, http.StatusCreated).Items
	if len(saved) != 2 || saved[0].Category != domain.Fuel || saved[0].Amount != 320001 ||
		saved[0].Liters == nil || *saved[0].Liters != 48.5 || saved[0].IsFullTank ||
		saved[1].Comment != "Омывайка" || saved[1].Category != domain.Other || saved[1].Amount != 34999 ||
		saved[1].Liters != nil || saved[1].Source != domain.Photo {
		t.Fatalf("unexpected receipt expenses: %+v", saved)
	}
	requireStatus(t, replay, http.StatusOK)
	if replay.Body.String() != first.Body.String() {
		t.Fatalf("retry returned different expenses: %s", replay.Body.String())
	}
	for _, changed := range []string{
		strings.Replace(receiptExpenses, "34999", "35000", 1),
		strings.Replace(receiptExpenses, "48.5", "48.6", 1),
		`{"items":[` + fuelExpense + `]}`,
	} {
		requireErrorCode(t, post(car, alice, changed), 400, "validation_error", "Idempotency-Key")
	}
	requireSummary(t, request(api, "GET", car+"/summary?month=2026-12", "", alice), 355000, 2, 1, 48.5)
	readings := response[struct{ Items []domain.Reading }](t, request(api, "GET", car+"/odometer", "", alice), http.StatusOK)
	if len(readings.Items) != 1 || readings.Items[0].ExpenseID == nil || *readings.Items[0].ExpenseID != saved[0].ID {
		t.Fatalf("unexpected odometer readings: %+v", readings.Items)
	}

	requireStatus(t, post(other, bob, `{"items":[`+fuelExpense+`]}`), http.StatusCreated)
	requireSummary(t, request(api, "GET", other+"/summary?month=2026-12", "", bob), 320000, 1, 1, 48.5)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/expenses/%d", car, saved[0].ID), "", alice), http.StatusNoContent)
	requireErrorCode(t, post(car, alice, receiptExpenses), 400, "validation_error", "Idempotency-Key")
	requireSummary(t, request(api, "GET", car+"/summary?month=2026-12", "", alice), 34999, 1, 0, 0)
}

func TestReceiptExpensesValidationAndRollback(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	post := func(key, body string) *httptest.ResponseRecorder {
		return request(api, "POST", "/api/v1/cars/1/receipts/expenses", body, cookie, "Idempotency-Key", key)
	}
	for _, key := range []string{"", "  ", strings.Repeat("x", 129)} {
		requireErrorCode(t, post(key, receiptExpenses), 400, "validation_error", "Idempotency-Key")
	}
	requireErrorCode(t, post("split", `{"items":[]}`), 400, "validation_error", "items")
	for _, amount := range []string{"0", "-1"} {
		body := strings.Replace(receiptExpenses, "34999", amount, 1)
		requireErrorCode(t, post("split", body), 400, "validation_error", "amountKopecks")
	}
	for _, body := range []string{
		`{"items":[` + strings.Repeat(fuelExpense+",", 50) + fuelExpense + `]}`,
		strings.Replace(receiptExpenses, "34999", "1.5", 1),
		strings.Replace(receiptExpenses, `"Омывайка"`, "null", 1),
		strings.Replace(receiptExpenses, `"other"`, `"personal"`, 1),
		strings.Replace(receiptExpenses, `"liters":null`, `"personal":true`, 1),
	} {
		requireStatus(t, post("split", body), http.StatusBadRequest)
	}

	// A database failure after the fuel entry must also roll back its linked reading.
	storetest.InstallAbortTrigger(t, garage.db, "fail_second", "BEFORE INSERT", "expenses", "NEW.category = 'other'", "second item failed")
	requireStatus(t, post("split", receiptExpenses), http.StatusInternalServerError)
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-12", "", cookie), 0, 0, 0, 0)
	car := response[testCar](t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
	if car.OdometerKm != 0 {
		t.Fatalf("odometer was not rolled back: %d", car.OdometerKm)
	}
	storetest.DropTrigger(t, garage.db, "fail_second", "expenses")
	requireStatus(t, post("split", receiptExpenses), http.StatusCreated)
}

func TestReceiptExpenseTripAssignmentsAreAtomic(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trip := response[testTrip](t, request(api, "POST", car+"/trips", `{"name":"Drive","odometerKm":10}`, owner, "Idempotency-Key", "trip"), 201)
	const batch = `{"items":[{"category":"other","date":"2020-01-01","amountKopecks":200,"tripId":%d},{"category":"wash","amountKopecks":300,"tripId":%d}]}`
	post := func(body string) *httptest.ResponseRecorder {
		return request(api, "POST", car+"/receipts/expenses", body, owner, "Idempotency-Key", "receipt")
	}
	requireErrorCode(t, post(fmt.Sprintf(batch, trip.ID, trip.ID+1)), 400, "validation_error", "tripId")
	if all := response[itemsResponse[domain.Expense]](t, request(api, "GET", car+"/expenses", "", owner), 200).Items; len(all) != 0 {
		t.Fatalf("partial receipt was saved: %+v", all)
	}
	body := fmt.Sprintf(batch, trip.ID, 0)
	saved := response[itemsResponse[domain.Expense]](t, post(body), 201).Items
	if len(saved) != 2 || saved[0].TripID == nil || *saved[0].TripID != trip.ID || saved[1].TripID == nil || *saved[1].TripID != 0 {
		t.Fatalf("receipt assignments = %+v", saved)
	}
	requireErrorCode(t, post(fmt.Sprintf(batch, trip.ID, trip.ID)), 400, "validation_error", "Idempotency-Key")
	done := response[testTrip](t, request(api, "POST", fmt.Sprintf("%s/trips/%d/finish", car, trip.ID), `{"odometerKm":20}`, owner), 200)
	if done.EntryCount != 1 || done.TotalKopecks != 200 {
		t.Fatalf("trip after split receipt = %+v", done)
	}
	again := response[itemsResponse[domain.Expense]](t, post(body), 200).Items
	if len(again) != 2 || again[0].ID != saved[0].ID || again[1].ID != saved[1].ID {
		t.Fatalf("receipt replay = %+v", again)
	}
	requireStatus(t, request(api, "POST", car+"/receipts/expenses", body, owner, "Idempotency-Key", "late-receipt"), 201)
	trips := response[itemsResponse[testTrip]](t, request(api, "GET", car+"/trips", "", owner), 200).Items
	if len(trips) != 1 || trips[0].EntryCount != 2 || trips[0].TotalKopecks != 400 {
		t.Fatalf("late receipt in finished trip: %+v", trips)
	}
}

func TestReceiptExpensesCannotReuseSingleExpenseKey(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	const car = "/api/v1/cars/1"
	post := func(path, key, body string) *httptest.ResponseRecorder {
		return request(api, "POST", car+path, body, cookie, "Idempotency-Key", key)
	}

	single := post("/expenses", "single-first", fuelExpense)
	requireStatus(t, single, http.StatusCreated)
	requireErrorCode(t, post("/receipts/expenses", "single-first", receiptExpenses), 400, "validation_error", "Idempotency-Key")
	replay := post("/expenses", "single-first", fuelExpense)
	requireStatus(t, replay, http.StatusOK)
	if replay.Body.String() != single.Body.String() {
		t.Fatalf("single expense retry returned a different record: %s", replay.Body.String())
	}

	batch := post("/receipts/expenses", "batch-first", receiptExpenses)
	requireStatus(t, batch, http.StatusCreated)
	requireErrorCode(t, post("/expenses", "batch-first", fuelExpense), 400, "validation_error", "Idempotency-Key")
	replay = post("/receipts/expenses", "batch-first", receiptExpenses)
	requireStatus(t, replay, http.StatusOK)
	if replay.Body.String() != batch.Body.String() {
		t.Fatalf("receipt retry returned different records: %s", replay.Body.String())
	}

	requireSummary(t, request(api, "GET", car+"/summary?month=2026-12", "", cookie), 675000, 3, 2, 97)
}
