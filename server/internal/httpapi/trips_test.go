package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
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

func TestExplicitTripExpenseMembership(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 610), loginAs(t, api, 611)
	car, foreignCar := carPath(listCars(t, api, owner)[0].ID), carPath(listCars(t, api, other)[0].ID)
	const tripBody = `{"name":"Lake","odometerKm":1000,"budgetKopecks":4000}`
	trip := response[testTrip](t, request(api, "POST", car+"/trips", tripBody, owner, "Idempotency-Key", "trip"), 201)
	foreignTrip := response[testTrip](t, request(api, "POST", foreignCar+"/trips", tripBody, other, "Idempotency-Key", "trip"), 201)
	tripPath := fmt.Sprintf("%s/trips/%d", car, trip.ID)
	expenses := car + "/expenses"
	post := func(body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", expenses, body, owner, "Idempotency-Key", key)
	}
	expensePath := func(id int64) string { return fmt.Sprintf("%s/%d", expenses, id) }

	legacy := response[domain.Expense](t, post(`{"category":"parking","amountKopecks":1000}`, "legacy"), 201)
	if legacy.TripID != nil {
		t.Fatalf("legacy assignment = %v", legacy.TripID)
	}
	off := response[domain.Expense](t, post(`{"category":"parking","amountKopecks":200,"tripId":0}`, "off"), 201)
	if off.TripID == nil || *off.TripID != 0 {
		t.Fatalf("explicit opt-out not returned: %+v", off)
	}
	assigned := response[domain.Expense](t, request(api, "PATCH", expensePath(off.ID), fmt.Sprintf(`{"tripId":%d}`, trip.ID), owner), 200)
	if assigned.TripID == nil || *assigned.TripID != trip.ID {
		t.Fatalf("PATCH did not select the active trip: %+v", assigned)
	}
	requireStatus(t, request(api, "PATCH", expensePath(off.ID), `{"tripId":0}`, owner), 200)
	const selected = `{"category":"parking","amountKopecks":2500,"date":"2020-01-02","tripId":%d}`
	for _, invalid := range []int64{-1, foreignTrip.ID} {
		requireErrorCode(t, post(fmt.Sprintf(selected, invalid), "invalid"), 400, "validation_error", "tripId")
		requireErrorCode(t, request(api, "PATCH", expensePath(legacy.ID), fmt.Sprintf(`{"tripId":%d}`, invalid), owner), 400, "validation_error", "tripId")
	}
	body := fmt.Sprintf(selected, trip.ID)
	requireErrorCode(t, post(strings.Replace(body, fmt.Sprintf(`"tripId":%d`, trip.ID), `"tripId":null`, 1), "null"), 400, "validation_error", "tripId")
	member := response[domain.Expense](t, post(body, "member"), 201)
	requireErrorCode(t, post(fmt.Sprintf(selected, 0), "member"), 400, "validation_error", "Idempotency-Key")
	current := response[itemsResponse[domain.Expense]](t, request(api, "GET", expenses, "", owner), 200).Items
	if len(current) != 3 || current[2].ID != member.ID || current[2].TripID == nil || *current[2].TripID != trip.ID {
		t.Fatalf("expense list = %+v", current)
	}

	finish := response[testTrip](t, request(api, "POST", tripPath+"/finish", `{"odometerKm":1010}`, owner), 200)
	if finish.TotalKopecks != 3500 || finish.BudgetKopecks == nil || *finish.BudgetKopecks != 4000 || finish.EntryCount != 2 {
		t.Fatalf("finish = %+v", finish)
	}
	if replay := response[domain.Expense](t, post(body, "member"), 200); replay.ID != member.ID {
		t.Fatalf("expense replay = %+v", replay)
	}
	unchanged := response[domain.Expense](t, request(api, "PATCH", expensePath(member.ID), `{"comment":"kept"}`, owner), 200)
	if unchanged.TripID == nil || *unchanged.TripID != trip.ID {
		t.Fatalf("omitted PATCH lost the historical trip: %+v", unchanged)
	}
	refund := response[domain.Expense](t, post(fmt.Sprintf(`{"category":"parking","amountKopecks":500,"refundOfExpenseId":%d,"refundReason":"Отмена парковки"}`, member.ID), "refund"), 201)
	entries := response[itemsResponse[domain.Expense]](t, request(api, "GET", tripPath+"/expenses", "", owner), 200).Items
	if len(entries) != 3 || entries[0].ID != refund.ID || entries[1].ID != legacy.ID || entries[2].ID != member.ID {
		t.Fatalf("historical trip expenses = %+v", entries)
	}
	list := response[itemsResponse[testTrip]](t, request(api, "GET", car+"/trips", "", owner), 200).Items
	if len(list) != 1 || list[0].EntryCount != 3 || list[0].TotalKopecks != 3000 ||
		list[0].CostPerKmKopecks == nil || *list[0].CostPerKmKopecks != 300 || len(list[0].ByCategory) != 1 ||
		list[0].ByCategory[0].TotalKopecks == nil || list[0].ByCategory[0].TotalKopecks.Int64() != 3000 {
		t.Fatalf("trip totals after refund = %+v", list)
	}
	splitPath := tripPath + "/split"
	split := response[store.TripSplitReport](t, request(api, "GET", splitPath, "", owner), 200)
	if len(split.Expenses) != 2 || split.Expenses[1].ID != member.ID || split.Expenses[1].Amount != 2000 {
		t.Fatalf("historical split = %+v", split)
	}
	const splitInput = `{"revision":%q,"participants":["Jo","Al"],"payments":[{"expenseId":%d,"payer":1,"shares":[1,2]}]}`
	savedSplit := response[store.TripSplitReport](t, request(api, "PUT", splitPath, fmt.Sprintf(splitInput, split.Revision, legacy.ID), owner), 200)
	requireStatus(t, request(api, "PATCH", expensePath(legacy.ID), `{"tripId":0}`, owner), 200)
	requireErrorCode(t, request(api, "PUT", splitPath, fmt.Sprintf(splitInput, savedSplit.Revision, legacy.ID), owner), 409, "trip_split_conflict", "revision")
	remaining := response[store.TripSplitReport](t, request(api, "GET", splitPath, "", owner), 200)
	if len(remaining.Expenses) != 1 || len(remaining.Payments) != 0 || remaining.Expenses[0].ID != member.ID {
		t.Fatalf("split after opting an expense out = %+v", remaining)
	}

	requireStatus(t, request(api, "DELETE", expensePath(refund.ID), "", owner), 204)
	requireStatus(t, request(api, "DELETE", expensePath(member.ID), "", owner), 204)
	restored := response[domain.Expense](t, post(body, "undo"), 201)
	entries = response[itemsResponse[domain.Expense]](t, request(api, "GET", tripPath+"/expenses", "", owner), 200).Items
	if len(entries) != 1 || entries[0].ID != restored.ID || restored.ID == member.ID || restored.TripID == nil || *restored.TripID != trip.ID {
		t.Fatalf("recreated expense missing from finished trip: %+v", entries)
	}
	requireStatus(t, request(api, "PATCH", expensePath(off.ID), fmt.Sprintf(`{"tripId":%d}`, trip.ID), owner), 200)
	list = response[itemsResponse[testTrip]](t, request(api, "GET", car+"/trips", "", owner), 200).Items
	if len(list) != 1 || list[0].EntryCount != 2 || list[0].TotalKopecks != 2700 {
		t.Fatalf("reassigned journal entry missing from finished trip: %+v", list)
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
