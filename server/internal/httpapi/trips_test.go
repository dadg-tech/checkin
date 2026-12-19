package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

type testTrip struct {
	ID               int64                    `json:"id"`
	Name             string                   `json:"name"`
	StartDate        string                   `json:"startDate"`
	EndDate          *string                  `json:"endDate"`
	StartOdometerKm  int64                    `json:"startOdometerKm"`
	EndOdometerKm    *int64                   `json:"endOdometerKm"`
	DistanceKm       int64                    `json:"distanceKm"`
	BudgetKopecks    *int64                   `json:"budgetKopecks"`
	TotalKopecks     int64                    `json:"totalKopecks"`
	CostPerKmKopecks *int64                   `json:"costPerKmKopecks"`
	EntryCount       int64                    `json:"entryCount"`
	FuelCount        int64                    `json:"fuelCount"`
	TotalLiters      float64                  `json:"totalLiters"`
	ByCategory       []domain.CategorySummary `json:"byCategory"`
	CreatedBy        *domain.RecordAuthor     `json:"createdBy"`
}

func TestTripLifecycle(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/trips"
	start := func(body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", path, body, owner, "Idempotency-Key", key)
	}
	list := func(query string) []testTrip {
		return response[itemsResponse[testTrip]](t, request(api, "GET", path+query, "", owner), 200).Items
	}
	const input = `{"name":"  На море  ","odometerKm":81000,"budgetKopecks":500000}`
	requireErrorCode(t, request(api, "GET", path+"?active=2", "", owner), 400, "validation_error", "active")
	requireErrorCode(t, request(api, "POST", path, input, owner), 400, "validation_error", "Idempotency-Key")
	for _, invalid := range []string{
		`{"name":"  ","odometerKm":1}`, `{"name":"` + strings.Repeat("Я", 81) + `","odometerKm":1}`,
		`{"name":"Тула","odometerKm":0}`, `{"name":"Тула","odometerKm":10000000}`,
		`{"name":"Тула","odometerKm":1.5}`, `{"name":"Тула","odometerKm":1,"budgetKopecks":1.5}`,
		`{"name":"Тула","odometerKm":1,"budgetKopecks":0}`, `{"name":"Тула","odometerKm":1,"budgetKopecks":10000000001}`,
	} {
		requireStatus(t, start(invalid, "trip"), 400)
	}
	trip := response[testTrip](t, start(input, "trip"), 201)
	if trip.ID == 0 || trip.Name != "На море" || trip.StartDate == "" || trip.EndDate != nil ||
		trip.StartOdometerKm != 81000 || trip.EndOdometerKm != nil || trip.DistanceKm != 0 ||
		trip.BudgetKopecks == nil || *trip.BudgetKopecks != 500000 || trip.CostPerKmKopecks != nil ||
		trip.ByCategory == nil || trip.CreatedBy == nil {
		t.Fatalf("started trip = %+v", trip)
	}
	if again := response[testTrip](t, start(input, "trip"), 200); !reflect.DeepEqual(trip, again) {
		t.Fatalf("replayed trip = %+v", again)
	}
	requireErrorCode(t, start(strings.Replace(input, "500000", "500001", 1), "trip"), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, start(input, "another"), 409, "trip_conflict", "")

	requireStatus(t, request(api, "POST", car+"/expenses",
		`{"category":"fuel","amountKopecks":10005,"liters":2.5,"odometerKm":81005}`, owner), 201)
	active := list("?active=1")
	if len(active) != 1 || active[0].ID != trip.ID || active[0].DistanceKm != 5 || active[0].TotalKopecks != 10005 ||
		active[0].FuelCount != 1 || active[0].TotalLiters != 2.5 || active[0].EntryCount != 1 ||
		len(active[0].ByCategory) != 1 || active[0].ByCategory[0].Category != domain.Fuel {
		t.Fatalf("active trips = %+v", active)
	}
	details := fmt.Sprintf("%s/%d/expenses", path, trip.ID)
	entries := response[expensesList](t, request(api, "GET", details, "", owner), 200).Items
	if len(entries) != 1 || entries[0].Amount != 10005 || entries[0].Liters == nil || *entries[0].Liters != 2.5 {
		t.Fatalf("trip expenses = %+v", entries)
	}
	finish := func(km int) *httptest.ResponseRecorder {
		return request(api, "POST", fmt.Sprintf("%s/%d/finish", path, trip.ID), fmt.Sprintf(`{"odometerKm":%d}`, km), owner)
	}
	requireErrorCode(t, finish(81004), 400, "validation_error", "odometerKm")
	done := response[testTrip](t, finish(81010), 200)
	if done.EndDate == nil || *done.EndDate < trip.StartDate || done.EndOdometerKm == nil || *done.EndOdometerKm != 81010 ||
		done.DistanceKm != 10 || done.CostPerKmKopecks == nil || *done.CostPerKmKopecks != 1001 {
		t.Fatalf("finished trip = %+v", done)
	}
	requireErrorCode(t, finish(81011), 409, "trip_conflict", "")
	requireErrorCode(t, start(input, "another"), 400, "validation_error", "odometerKm")
	if items := list("?active=1"); items == nil || len(items) != 0 {
		t.Fatalf("expected empty active list, got %#v", items)
	}
	next := response[testTrip](t, start(`{"name":"Домой","odometerKm":81010}`, "another"), 201)
	if again := response[testTrip](t, start(input, "trip"), 200); !reflect.DeepEqual(again, done) {
		t.Fatalf("start replay after finish = %+v", again)
	}
	if again := response[testTrip](t, finish(81010), 200); !reflect.DeepEqual(again, done) {
		t.Fatalf("finish replay = %+v", again)
	}
	if items := list(""); !reflect.DeepEqual(items, []testTrip{next, done}) {
		t.Fatalf("trip history = %+v", items)
	}
	readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", car+"/odometer", "", owner), 200).Items
	if len(readings) != 3 || readings[0].OdometerKm != 81010 || readings[1].OdometerKm != 81005 || readings[2].OdometerKm != 81000 {
		t.Fatalf("readings = %+v", readings)
	}
}

func TestTripUTCOffset(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/trips"
	start := func(offset string) *httptest.ResponseRecorder {
		body := `{"name":"Побережье","odometerKm":1000,"utcOffsetMinutes":` + offset + `}`
		return request(api, "POST", path, body, owner, "Idempotency-Key", "travel")
	}
	invalid := []string{"-721", "841", "1.5", "null"}
	for _, offset := range invalid {
		requireErrorCode(t, start(offset), 400, "validation_error", "utcOffsetMinutes")
	}
	trip := response[testTrip](t, start("-720"), 201)
	if again := response[testTrip](t, start("840"), 200); !reflect.DeepEqual(trip, again) {
		t.Fatalf("changed offset on start replay = %+v", again)
	}
	finish := func(offset string) *httptest.ResponseRecorder {
		body := `{"odometerKm":1200,"utcOffsetMinutes":` + offset + `}`
		return request(api, "POST", fmt.Sprintf("%s/%d/finish", path, trip.ID), body, owner)
	}
	for _, offset := range invalid {
		requireErrorCode(t, finish(offset), 400, "validation_error", "utcOffsetMinutes")
	}
	done := response[testTrip](t, finish("840"), 200)
	if again := response[testTrip](t, finish("-720"), 200); !reflect.DeepEqual(done, again) {
		t.Fatalf("changed offset on finish replay = %+v", again)
	}
}

func TestTripAccess(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 421), loginAs(t, api, 422)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	second := carPath(listCars(t, api, editor)[0].ID)
	for _, endpoint := range []struct{ method, path string }{
		{"GET", "/trips"}, {"GET", "/trips/1/expenses"}, {"POST", "/trips"}, {"POST", "/trips/1/finish"},
	} {
		requireStatus(t, request(api, endpoint.method, car+endpoint.path, "", nil), 401)
		requireStatus(t, request(api, endpoint.method, car+endpoint.path, "", editor), 404)
	}
	const input = `{"name":"Выходные","odometerKm":15000}`
	const finish = `{"odometerKm":15200}`
	first := response[testTrip](t, request(api, "POST", car+"/trips", input, owner, "Idempotency-Key", "start"), 201)
	requireStatus(t, request(api, "POST", second+"/trips", input, editor, "Idempotency-Key", "start"), 201)
	end := fmt.Sprintf("/trips/%d/finish", first.ID)
	requireStatus(t, request(api, "POST", second+end, finish, editor), 404)
	details := fmt.Sprintf("/trips/%d/expenses", first.ID)
	requireStatus(t, request(api, "GET", second+details, "", editor), 404)

	member := memberID(t, f.db, 422)
	grantCarEditor(t, f, carID, 421, 422)
	requireStatus(t, request(api, "GET", car+"/trips", "", editor), 200)
	requireStatus(t, request(api, "GET", car+details, "", editor), 200)
	requireStatus(t, request(api, "POST", car+"/trips", input, editor, "Idempotency-Key", "start"), 403)
	requireStatus(t, request(api, "POST", car+end, finish, editor), 403)
	requireStatus(t, request(api, "POST", car+"/expenses", `{"category":"parking","amountKopecks":12050}`, editor), 201)
	if done := response[testTrip](t, request(api, "POST", car+end, finish, owner), 200); done.TotalKopecks != 12050 {
		t.Fatalf("family expenses = %+v", done)
	}
	own := response[testTrip](t, request(api, "POST", car+"/trips", `{"name":"Домой","odometerKm":15200}`, editor, "Idempotency-Key", "home"), 201)
	if own.CreatedBy == nil || own.CreatedBy.ID != member {
		t.Fatalf("trip author = %+v", own.CreatedBy)
	}
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/trips/%d/finish", car, own.ID), finish, editor), 200)
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), 204)
	requireStatus(t, request(api, "POST", car+"/trips", input, owner, "Idempotency-Key", "archived"), 404)
	requireStatus(t, request(api, "GET", car+"/trips", "", owner), 200)
	requireStatus(t, request(api, "POST", car+"/unarchive", "", owner), 204)
	if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = ?", memberID(t, f.db, 421)); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", car+"/trips", input, editor, "Idempotency-Key", "blocked"), 403, "READ_ONLY", "")
	requireStatus(t, request(api, "GET", car+"/trips", "", editor), 200)
}
