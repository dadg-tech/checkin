package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestExistingWorkPayment(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 721), loginAs(t, api, 722)
	car, second := carPath(listCars(t, api, owner)[0].ID), carPath(listCars(t, api, other)[0].ID)
	post := func(path, body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", car+path, body, owner, "Idempotency-Key", key)
	}
	item := response[domain.MaintenanceItem](t, post("/maintenance", `{"kind":"service","title":"ТО","intervalMonths":6}`, ""), 201)
	issue := response[domain.CarIssue](t, post("/issues", `{"title":"Вибрации"}`, ""), 201)
	workPath := fmt.Sprintf("/maintenance/%d/complete", item.ID)
	issuePath := fmt.Sprintf("/issues/%d/resolve", issue.ID)
	for index, path := range []string{workPath, issuePath, "/service-logs"} {
		payment := response[domain.Expense](t, post("/expenses",
			`{"category":"service","date":"2026-10-01","amountKopecks":5099999,"odometerKm":18112}`, ""), 201)
		key := fmt.Sprintf("link-%d", index)
		fields := fmt.Sprintf(`"expenseId":%d,"doneDate":"2026-10-01","odometerKm":18112`, payment.ID)
		if path == "/service-logs" {
			fields += `,"title":"Регулировка"`
		}
		body := "{" + fields + "}"
		requireErrorCode(t, post(path, "{"+fields+`,"amountKopecks":10}`, key), 400, "validation_error", "expenseId")
		requireErrorCode(t, post(path, "{"+fields+`,"expenseCategory":"service"}`, key), 400, "validation_error", "expenseId")
		requireStatus(t, request(api, "POST", second+"/service-logs",
			fmt.Sprintf(`{"title":"Ошибка","expenseId":%d}`, payment.ID), other, "Idempotency-Key", key), 404)
		created := post(path, body, key)
		out := response[stage3Result](t, created, 201)
		if out.Expense != nil || out.Log.ExpenseID == nil || *out.Log.ExpenseID != payment.ID ||
			out.Log.Amount == nil || *out.Log.Amount != payment.Amount {
			t.Fatalf("linked payment for %s: %+v", path, out)
		}
		if path == workPath && (out.Item.LastAmountKopecks == nil || *out.Item.LastAmountKopecks != payment.Amount ||
			out.Item.DueDate == nil || *out.Item.DueDate != "2027-04-01") {
			t.Fatalf("maintenance = %+v", out.Item)
		}
		if path == issuePath && out.Issue.Status != domain.IssueResolved {
			t.Fatalf("issue = %+v", out.Issue)
		}
		replay := post(path, body, key)
		requireStatus(t, replay, 200)
		if replay.Body.String() != created.Body.String() {
			t.Fatalf("replay %s changed the response: %s", path, replay.Body.String())
		}
		requireStatus(t, post("/service-logs", fmt.Sprintf(`{"title":"Повтор","expenseId":%d}`, payment.ID), "repeat"), 404)
	}
	view := response[store.ServiceMap](t, request(api, "GET", car+"/service-map", "", owner), 200)
	if len(view.Logs) != 3 || len(view.Expenses) != 0 {
		t.Fatalf("payments left on the map: %+v", view)
	}
	for _, log := range view.Logs {
		if log.ExpenseID == nil || log.Amount == nil || *log.Amount != 5099999 {
			t.Fatalf("unlinked payment: %+v", log)
		}
	}
	readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", car+"/odometer", "", owner), 200)
	if len(readings.Items) != 3 {
		t.Fatalf("duplicated readings: %+v", readings)
	}
	requireSummary(t, request(api, "GET", car+"/summary?month=2026-10", "", owner), 3*5099999, 3, 0, 0)
	wash := response[domain.Expense](t, post("/expenses", `{"category":"wash","amountKopecks":15000}`, ""), 201)
	wrong := fmt.Sprintf(`{"title":"Регулировка","expenseId":%d}`, wash.ID)
	requireErrorCode(t, post("/service-logs", wrong, "link-2"), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, post("/service-logs", wrong, "other"), 404)
}

func TestWorkPaymentTripMembership(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	post := func(path, body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", car+path, body, owner, "Idempotency-Key", key)
	}
	trip := response[testTrip](t, post("/trips", `{"name":"Road trip","odometerKm":1000}`, "trip"), 201)
	item := response[domain.MaintenanceItem](t, post("/maintenance", `{"kind":"service","title":"Service","intervalMonths":6}`, ""), 201)
	issue := response[domain.CarIssue](t, post("/issues", `{"title":"Squeak"}`, ""), 201)
	const amount = 1800
	paths := []string{"/service-logs", fmt.Sprintf("/maintenance/%d/complete", item.ID), fmt.Sprintf("/issues/%d/resolve", issue.ID)}
	payloads := []string{
		fmt.Sprintf(`{"title":"New brakes","doneDate":"2020-01-02","amountKopecks":%d,"tripId":%d}`, amount, trip.ID),
		fmt.Sprintf(`{"doneDate":"2020-01-02","amountKopecks":%d,"tripId":%d}`, amount, trip.ID),
		fmt.Sprintf(`{"doneDate":"2020-01-02","amountKopecks":%d,"tripId":%d}`, amount, trip.ID),
	}
	saved := make([]int64, len(paths))
	for i, path := range paths {
		out := response[stage3Result](t, post(path, payloads[i], path), 201)
		if out.Expense == nil || out.Expense.TripID == nil || *out.Expense.TripID != trip.ID {
			t.Fatalf("work payment from %s = %+v", path, out.Expense)
		}
		saved[i] = out.Expense.ID
	}
	optedOut := response[stage3Result](t, post("/service-logs", `{"title":"Out of trip","amountKopecks":125,"tripId":0}`, "zero"), 201)
	if optedOut.Expense == nil || optedOut.Expense.TripID == nil || *optedOut.Expense.TripID != 0 {
		t.Fatalf("excluded payment = %+v", optedOut.Expense)
	}
	requireErrorCode(t, post("/service-logs", `{"title":"No payment","tripId":0}`, "unpaid"), 400, "validation_error", "tripId")
	payment := response[domain.Expense](t, post("/expenses", fmt.Sprintf(`{"category":"service","amountKopecks":2100,"date":"2020-01-02","tripId":%d}`, trip.ID), "pay"), 201)
	requireErrorCode(t, post("/service-logs", fmt.Sprintf(`{"title":"Linked","expenseId":%d,"tripId":0}`, payment.ID), "linked"), 400, "validation_error", "tripId")
	order := fmt.Sprintf(`{"expenseId":%d,"paidDate":"2020-01-02","paidKopecks":2100,"works":[{"title":"Visit"}]}`, payment.ID)
	requireStatus(t, post("/work-orders", order, "order"), 201)
	done := response[testTrip](t, post(fmt.Sprintf("/trips/%d/finish", trip.ID), `{"odometerKm":1010}`, ""), 200)
	if done.EntryCount != 4 || done.TotalKopecks != 3*amount+2100 {
		t.Fatalf("trip after paid work = %+v", done)
	}
	for i, path := range paths {
		again := response[stage3Result](t, post(path, payloads[i], path), 200)
		if again.Expense == nil || again.Expense.ID != saved[i] {
			t.Fatalf("work replay for %s = %+v", path, again)
		}
	}
	requireErrorCode(t, post("/service-logs", payloads[0], "new-after-finish"), 400, "validation_error", "tripId")
	requireErrorCode(t, post("/service-logs", `{"title":"New brakes","doneDate":"2020-01-02","amountKopecks":1800,"tripId":0}`, paths[0]), 400, "validation_error", "Idempotency-Key")
}

func TestWorkPaymentFamilyPermissions(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 723), loginAs(t, api, 724)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	grantCarEditor(t, f, carID, 723, 724)
	payment := func(cookie *http.Cookie) int64 {
		return response[domain.Expense](t, request(api, "POST", car+"/expenses",
			`{"category":"service","amountKopecks":120000}`, cookie), 201).ID
	}
	ownerID, editorID := payment(owner), payment(editor)
	item := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"ТО","intervalMonths":12}`, owner), 201)
	issue := response[domain.CarIssue](t, request(api, "POST", car+"/issues",
		fmt.Sprintf(`{"title":"Стук","maintenanceItemId":%d}`, item.ID), owner), 201)
	byEditor := func(path, body string) *httptest.ResponseRecorder {
		return request(api, "POST", car+path, body, editor, "Idempotency-Key", "linked")
	}
	requireStatus(t, byEditor("/issues", fmt.Sprintf(`{"title":"Стук","maintenanceItemId":%d}`, item.ID)), 403)
	create := func(id int64) string { return fmt.Sprintf(`{"title":"Стук","expenseId":%d}`, id) }
	own := fmt.Sprintf(`{"expenseId":%d}`, editorID)
	requireStatus(t, byEditor("/service-logs", create(ownerID)), 403)
	requireStatus(t, byEditor(fmt.Sprintf("/maintenance/%d/complete", item.ID), own), 403)
	requireStatus(t, byEditor(fmt.Sprintf("/issues/%d/resolve", issue.ID), own), 403)
	requireStatus(t, byEditor("/service-logs", fmt.Sprintf(`{"title":"Стук","expenseId":%d,"maintenanceItemId":%d}`, editorID, item.ID)), 403)
	requireStatus(t, request(api, "POST", car+"/service-logs", create(ownerID), owner, "Idempotency-Key", "linked"), 201)
	requireStatus(t, byEditor("/service-logs", create(ownerID)), 403)
	for _, status := range []int{201, 200} {
		requireStatus(t, request(api, "POST", car+"/service-logs", create(editorID), editor, "Idempotency-Key", "own"), status)
	}
}

func TestSharedWorkReadingFollowsRemainingJobs(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	payment := response[domain.Expense](t, request(api, "POST", car+"/expenses",
		`{"category":"service","amountKopecks":124500}`, owner), 201)
	body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":124500,"odometerKm":52500,
		"works":[{"title":"Проверка"},{"title":"Регулировка"}]}`, payment.ID, payment.Date)
	order := response[store.WorkOrderResult](t, request(api, "POST", car+"/work-orders", body, owner, "Idempotency-Key", "visit"), 201)
	if len(order.LogIDs) != 2 {
		t.Fatalf("unexpected jobs: %+v", order.LogIDs)
	}
	for _, id := range order.LogIDs {
		readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", car+"/odometer", "", owner), 200).Items
		if len(readings) != 1 || readings[0].ServiceLogID == nil || *readings[0].ServiceLogID != id || readings[0].OdometerKm != 52500 {
			t.Fatalf("reading before deleting job %d: %+v", id, readings)
		}
		requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/service-logs/%d", car, id), "", owner), 204)
	}
	if readings := response[itemsResponse[domain.Reading]](t, request(api, "GET", car+"/odometer", "", owner), 200); len(readings.Items) != 0 {
		t.Fatalf("orphaned reading: %+v", readings)
	}
	requireStatus(t, request(api, "POST", car+"/service-logs",
		fmt.Sprintf(`{"expenseId":%d,"title":"Повтор"}`, payment.ID), owner), 404)
}

func TestWorkPaymentZoneFallback(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	payment := func() domain.Expense {
		t.Helper()
		expense := response[domain.Expense](t, request(api, "POST", car+"/expenses",
			`{"category":"service","amountKopecks":220000}`, owner), 201)
		requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/service-map/expense/%d", car, expense.ID),
			`{"zones":["front","rear"]}`, owner), 204)
		return expense
	}
	first := payment()
	repair := response[stage3Result](t, request(api, "POST", car+"/service-logs",
		fmt.Sprintf(`{"expenseId":%d,"title":"Диагностика подвески"}`, first.ID), owner), 201)
	item := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"Замена масла","intervalMonths":12,"zones":["engine"]}`, owner), 201)
	second := payment()
	body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":220000,"works":[
		{"title":"Сход-развал"},{"title":"Проверка подвески"},
		{"title":"Замена масла","maintenanceItemId":%d},{"title":"Проверка тормозов","zones":["brakes"]}]}`,
		second.ID, second.Date, item.ID)
	order := response[store.WorkOrderResult](t, request(api, "POST", car+"/work-orders", body, owner, "Idempotency-Key", "zones"), 201)
	view := response[store.ServiceMap](t, request(api, "GET", car+"/service-map", "", owner), 200)
	if len(view.Expenses) != 0 || len(order.LogIDs) != 4 {
		t.Fatalf("unexpected jobs or payments: %+v", view)
	}
	for _, id := range []int64{repair.Log.ID, order.LogIDs[0], order.LogIDs[1]} {
		checkZones(t, view, "log", id, "front", "rear")
	}
	checkZones(t, view, "log", order.LogIDs[2], "engine")
	checkZones(t, view, "log", order.LogIDs[3], "brakes")
}
