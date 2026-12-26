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

func TestTripSplit(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 4301), loginAs(t, api, 4302)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	other := carPath(listCars(t, api, editor)[0].ID)
	grantCarEditor(t, f, carID, 4301, 4302)
	const expense = `{"category":"parking","amountKopecks":10001,"comment":"Вокзал"}`
	before := response[testExpense](t, request(api, "POST", car+"/expenses", expense, owner), 201)
	const start = `{"name":"Суздаль","odometerKm":81000}`
	trip := response[testTrip](t, request(api, "POST", car+"/trips", start, editor, "Idempotency-Key", "start"), 201)
	mine := response[testExpense](t, request(api, "POST", car+"/expenses", expense, owner), 201)
	foreign := response[testExpense](t, request(api, "POST", other+"/expenses", expense, editor), 201)
	path := fmt.Sprintf("/trips/%d/split", trip.ID)
	requireStatus(t, request(api, "GET", other+path, "", editor), 404)
	requireStatus(t, request(api, "PUT", other+path, "{}", editor), 404)
	requireStatus(t, request(api, "GET", car+path, "", nil), 401)

	read := func() store.TripSplitReport {
		return response[store.TripSplitReport](t, request(api, "GET", car+path, "", owner), 200)
	}
	write := func(rev, participants, payments string) *httptest.ResponseRecorder {
		input := fmt.Sprintf(`{"revision":"%s","participants":%s,"payments":%s}`, rev, participants, payments)
		return request(api, "PUT", car+path, input, editor)
	}
	first := read()
	if first.Participants == nil || first.Payments == nil || len(first.Expenses) != 1 || first.Expenses[0].ID != mine.ID || first.Revision == "" {
		t.Fatal(first)
	}
	const names = `[" Андрей ","Гость"]`
	item := fmt.Sprintf(`{"expenseId":%d,"payer":1,"shares":[2,1]}`, mine.ID)
	payments := "[" + item + "]"
	for _, invalid := range []string{
		"[" + item + "," + item + "]",
		strings.Replace(payments, "[2,1]", "[2,2]", 1),
		strings.Replace(payments, "[2,1]", "[]", 1),
		strings.Replace(payments, "[2,1]", "[3]", 1),
		strings.Replace(payments, `"payer":1`, `"payer":0`, 1),
		fmt.Sprintf(`[{"expenseId":%d,"payer":1,"shares":[1]}]`, before.ID),
		fmt.Sprintf(`[{"expenseId":%d,"payer":1,"shares":[1]}]`, foreign.ID),
	} {
		requireErrorCode(t, write(first.Revision, names, invalid), 400, "validation_error", "payments")
	}
	for _, invalid := range []string{`["Аня"]`, `["Я","я "]`, `["Ира"," "]`, `["Я","Он\nОна"]`} {
		requireErrorCode(t, write(first.Revision, invalid, payments), 400, "validation_error", "participants")
	}
	saved := response[store.TripSplitReport](t, write(first.Revision, names, payments), 200)
	if saved.Revision == first.Revision || saved.Participants[0] != "Андрей" || saved.Payments[0].Shares[0] != 1 || !reflect.DeepEqual(saved, read()) {
		t.Fatal(saved)
	}
	requireErrorCode(t, write(first.Revision, "[]", "[]"), 409, "trip_split_conflict", "revision")
	done := response[testTrip](t, request(api, "POST", fmt.Sprintf("%s/trips/%d/finish", car, trip.ID), `{"odometerKm":81000}`, owner), 200)
	if done.TotalKopecks != 10001 || done.EntryCount != 1 {
		t.Fatal(done)
	}
	// The editor only organised the trip, never gaining permission to edit the owner's receipt.
	journal := fmt.Sprintf("%s/expenses/%d", car, mine.ID)
	const change = `{"amountKopecks":999}`
	requireStatus(t, request(api, "PATCH", journal, change, editor), 403)
	requireStatus(t, request(api, "PATCH", journal, change, owner), 200)
	requireErrorCode(t, write(saved.Revision, names, payments), 409, "trip_split_conflict", "revision")
	updated := read()
	if updated.Expenses[0].Amount != 999 || len(updated.Payments) != 1 {
		t.Fatal(updated)
	}
	requireStatus(t, request(api, "DELETE", journal, "", owner), 204)
	removed := read()
	if removed.Expenses == nil || len(removed.Expenses) != 0 || removed.Payments == nil || len(removed.Payments) != 0 {
		t.Fatal(removed)
	}
	requireStatus(t, write(removed.Revision, "[]", "[]"), 200)
	owned := response[testTrip](t, request(api, "POST", car+"/trips", start, owner, "Idempotency-Key", "new"), 201)
	requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/trips/%d/split", car, owned.ID), "{}", editor), 403)
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), 204)
	requireStatus(t, request(api, "GET", car+path, "", owner), 200)
	requireStatus(t, request(api, "PUT", car+path, "{}", owner), 404)
}

func TestTripRefundsNetSummaryAndSplit(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trips := car + "/trips"
	trip := response[testTrip](t, request(api, "POST", trips, `{"name":"Тула","odometerKm":81000}`,
		owner, "Idempotency-Key", "refund-trip"), 201)
	expenses := car + "/expenses"
	original := response[domain.Expense](t, request(api, "POST", expenses,
		`{"category":"parking","amountKopecks":5000}`, owner), 201)
	split := fmt.Sprintf("%s/%d/split", trips, trip.ID)
	read := func() store.TripSplitReport {
		t.Helper()
		return response[store.TripSplitReport](t, request(api, "GET", split, "", owner), 200)
	}
	write := func(revision string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"revision":%q,"participants":["Аня","Ира"],"payments":[{"expenseId":%d,"payer":1,"shares":[1,2]}]}`,
			revision, original.ID)
		return request(api, "PUT", split, body, owner)
	}
	saved := response[store.TripSplitReport](t, write(read().Revision), 200)
	refund := func(amount int) domain.Expense {
		t.Helper()
		body := fmt.Sprintf(`{"category":"parking","amountKopecks":%d,"refundOfExpenseId":%d,"refundReason":"Отмена"}`, amount, original.ID)
		return response[domain.Expense](t, request(api, "POST", expenses, body, owner), 201)
	}
	partial := refund(2000)
	net := read()
	if len(net.Expenses) != 1 || net.Expenses[0].ID != original.ID || net.Expenses[0].Amount != 3000 ||
		len(net.Payments) != 1 || net.Revision == saved.Revision {
		t.Fatalf("partial refund split = %+v", net)
	}
	requireErrorCode(t, write(saved.Revision), 409, "trip_split_conflict", "revision")

	final := refund(3000)
	zero := read()
	if len(zero.Expenses) != 0 || len(zero.Payments) != 0 {
		t.Fatalf("full refund split = %+v", zero)
	}
	requireErrorCode(t, write(zero.Revision), 400, "validation_error", "payments")
	summary := requireSummary(t, request(api, "GET", car+"/summary?month="+original.Date[:7], "", owner), 0, 3, 0, 0)
	list := response[itemsResponse[testTrip]](t, request(api, "GET", trips, "", owner), 200).Items
	if len(list) != 1 || list[0].TotalKopecks != 0 || len(list[0].ByCategory) != 1 || list[0].ByCategory[0].SharePercent != 0 ||
		len(summary.ByCategory) != 1 || summary.ByCategory[0].SharePercent != 0 {
		t.Fatalf("full refund summary = %+v, trips = %+v", summary, list)
	}

	expensePath := func(id int64) string { return fmt.Sprintf("%s/%d", expenses, id) }
	requireErrorCode(t, request(api, "DELETE", expensePath(original.ID), "", owner), 400, "validation_error", "refundOfExpenseId")
	for _, id := range []int64{partial.ID, final.ID, original.ID} {
		requireStatus(t, request(api, "DELETE", expensePath(id), "", owner), 204)
	}
}

func TestTripSplitAssignedRefundWithoutOriginal(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trips, expenses := car+"/trips", car+"/expenses"
	trip := response[testTrip](t, request(api, "POST", trips, `{"name":"Тула","odometerKm":81000}`, owner,
		"Idempotency-Key", "standalone-refund"), 201)
	original := response[domain.Expense](t, request(api, "POST", expenses,
		`{"category":"parking","amountKopecks":500,"tripId":0}`, owner), 201)
	split := fmt.Sprintf("%s/%d/split", trips, trip.ID)
	read := func() store.TripSplitReport {
		t.Helper()
		return response[store.TripSplitReport](t, request(api, "GET", split, "", owner), 200)
	}
	before := read()
	body := fmt.Sprintf(`{"category":"parking","amountKopecks":101,"refundOfExpenseId":%d,"refundReason":"Отмена","tripId":%d}`,
		original.ID, trip.ID)
	credit := response[domain.Expense](t, request(api, "POST", expenses, body, owner), 201)
	write := func(revision string) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"revision":%q,"participants":["Аня","Ира"],"payments":[{"expenseId":%d,"payer":1,"shares":[1,2]}]}`,
			revision, credit.ID)
		return request(api, "PUT", split, body, owner)
	}
	requireErrorCode(t, write(before.Revision), 409, "trip_split_conflict", "revision")
	report := read()
	list := response[itemsResponse[testTrip]](t, request(api, "GET", trips, "", owner), 200).Items
	if len(list) != 1 || list[0].TotalKopecks != -101 || len(report.Expenses) != 1 ||
		report.Expenses[0].ID != credit.ID || report.Expenses[0].Amount != -101 {
		t.Fatalf("standalone refund split = %+v, trips = %+v", report, list)
	}
	saved := response[store.TripSplitReport](t, write(report.Revision), 200)
	if len(saved.Payments) != 1 || saved.Payments[0].ExpenseID != credit.ID || !reflect.DeepEqual(saved, read()) {
		t.Fatalf("saved refund split = %+v", saved)
	}

	// When the original joins the trip, the refund becomes part of that expense.
	body = fmt.Sprintf(`{"tripId":%d}`, trip.ID)
	requireStatus(t, request(api, "PATCH", fmt.Sprintf("%s/%d", expenses, original.ID), body, owner), 200)
	requireErrorCode(t, write(saved.Revision), 409, "trip_split_conflict", "revision")
	net := read()
	if len(net.Expenses) != 1 || net.Expenses[0].ID != original.ID || net.Expenses[0].Amount != 399 || len(net.Payments) != 0 {
		t.Fatalf("matched refund split = %+v", net)
	}
}

func TestTripRefundAfterFinishNetsTripAndSplit(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trips := car + "/trips"
	trip := response[testTrip](t, request(api, "POST", trips, `{"name":"Казань","odometerKm":82000}`,
		owner, "Idempotency-Key", "post-finish-refund-trip"), 201)
	expenses := car + "/expenses"
	original := response[domain.Expense](t, request(api, "POST", expenses,
		`{"category":"parking","amountKopecks":5000}`, owner), 201)
	requireStatus(t, request(api, "POST", fmt.Sprintf("%s/%d/finish", trips, trip.ID), `{"odometerKm":82300}`, owner), 200)

	// Refund created after the trip is finished (higher expense ID than through_expense_id).
	body := fmt.Sprintf(`{"category":"parking","amountKopecks":2000,"refundOfExpenseId":%d,"refundReason":"Отмена"}`, original.ID)
	requireStatus(t, request(api, "POST", expenses, body, owner), 201)

	list := response[itemsResponse[testTrip]](t, request(api, "GET", trips, "", owner), 200).Items
	if len(list) != 1 || list[0].TotalKopecks != 3000 {
		t.Fatalf("trip total after post-finish refund = %+v", list)
	}
	split := response[store.TripSplitReport](t, request(api, "GET", fmt.Sprintf("%s/%d/split", trips, trip.ID), "", owner), 200)
	if len(split.Expenses) != 1 || split.Expenses[0].ID != original.ID || split.Expenses[0].Amount != 3000 {
		t.Fatalf("trip split after post-finish refund = %+v", split)
	}
}
