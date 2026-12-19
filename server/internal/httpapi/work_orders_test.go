package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestAgreedEstimateLinksAndReplay(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 411), loginAs(t, api, 412)
	car, second := carPath(listCars(t, api, owner)[0].ID), carPath(listCars(t, api, other)[0].ID)
	for _, endpoint := range []struct{ method, path string }{
		{"GET", "/estimates"}, {"POST", "/estimates"}, {"GET", "/work-orders/1"}, {"POST", "/work-orders"},
	} {
		requireStatus(t, request(api, endpoint.method, car+endpoint.path, "", nil), 401)
		requireStatus(t, request(api, endpoint.method, car+endpoint.path, "", other), 404)
	}
	post := func(body string) *httptest.ResponseRecorder {
		return request(api, "POST", car+"/estimates", body, owner, "Idempotency-Key", "agreed")
	}
	requireErrorCode(t, request(api, "POST", car+"/estimates", "{}", owner), 400, "validation_error", "Idempotency-Key")
	for _, body := range []string{
		`{"text":" "}`, `{"text":"\u0000"}`, `{"text":"` + strings.Repeat("Я", 20001) + `"}`,
		`{"text":"Шаровая 1200","maintenanceItemId":1,"issueId":1}`, `{"text":"ТО","amountKopecks":2000}`,
	} {
		requireStatus(t, post(body), 400)
	}
	item := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"Масло","intervalMonths":12,"dueDate":"2026-10-01"}`, owner), 201)
	body := fmt.Sprintf(`{"text":"Замена масла 1 200\nИтого 1 200","maintenanceItemId":%d}`, item.ID)
	requireStatus(t, request(api, "POST", second+"/estimates", body, other, "Idempotency-Key", "agreed"), 404)
	saved := response[store.AgreedEstimate](t, post(body), 201)
	if saved.Text != "Замена масла 1 200\nИтого 1 200" || saved.MaintenanceItemID == nil || *saved.MaintenanceItemID != item.ID ||
		saved.CreatedBy == nil || saved.ID == 0 || saved.ExpenseID != nil || saved.CreatedAt == "" {
		t.Fatalf("saved estimate = %+v", saved)
	}
	if again := response[store.AgreedEstimate](t, post(body), 200); !reflect.DeepEqual(again, saved) {
		t.Fatalf("replayed estimate = %+v", again)
	}
	requireErrorCode(t, post(`{"text":"Другая смета"}`), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, request(api, "POST", second+"/estimates", `{"text":"Другая смета"}`, other, "Idempotency-Key", "agreed"), 201)
	estimates := response[itemsResponse[store.AgreedEstimate]](t, request(api, "GET", car+"/estimates", "", owner), 200)
	if !reflect.DeepEqual(estimates.Items, []store.AgreedEstimate{saved}) {
		t.Fatalf("unexpected estimates = %+v", estimates.Items)
	}
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 0, 0, 0, 0)
	logs := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", car+"/service-logs", "", owner), 200)
	if len(logs.Items) != 0 {
		t.Fatalf("estimate created service logs: %+v", logs.Items)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/maintenance/%d", car, item.ID), "", owner), 204)
	if again := response[store.AgreedEstimate](t, post(body), 200); again.ID != saved.ID || again.MaintenanceItemID != nil {
		t.Fatalf("deleted task changed estimate identity: %+v", again)
	}
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), 204)
	requireStatus(t, post(body), 404)
	requireStatus(t, request(api, "GET", car+"/estimates", "", owner), 200)
}

func TestWorkOrderFromEstimate(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 413), loginAs(t, api, 414)
	car, second := carPath(listCars(t, api, owner)[0].ID), carPath(listCars(t, api, other)[0].ID)
	issue := response[domain.CarIssue](t, request(api, "POST", car+"/issues", `{"title":"Течь"}`, owner), 201)
	quote := fmt.Sprintf(`{"text":"Ремонт 5000","issueId":%d}`, issue.ID)
	estimate := response[store.AgreedEstimate](t, request(api, "POST", car+"/estimates", quote, owner, "Idempotency-Key", "quote"), 201)
	expense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":512300}`, owner), 201)
	body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":512300,"estimateId":%d,"text":"Ремонт 5123","works":[{"title":"Ремонт","issueId":%d}]}`,
		expense.ID, expense.Date, estimate.ID, issue.ID)
	post := func(body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", car+"/work-orders", body, owner, "Idempotency-Key", key)
	}
	path := fmt.Sprintf("/work-orders/%d", expense.ID)
	requireStatus(t, request(api, "GET", car+path, "", owner), 404)
	requireErrorCode(t, post(body, ""), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, post(strings.Replace(body, "512300", "512299", 1), "order"), 409, "work_order_conflict", "")
	committed := response[store.WorkOrderResult](t, post(body, "order"), 201)
	if committed.ExpenseID != expense.ID || len(committed.LogIDs) != 1 {
		t.Fatalf("committed = %+v", committed)
	}
	if replay := response[store.WorkOrderResult](t, post(body, "order"), 200); !reflect.DeepEqual(committed, replay) {
		t.Fatalf("replay = %+v", replay)
	}
	requireErrorCode(t, post(body, "different"), 409, "work_order_conflict", "")
	requireStatus(t, request(api, "GET", second+path, "", other), 404)
	got := response[store.WorkOrderRecord](t, request(api, "GET", car+path, "", owner), 200)
	if !reflect.DeepEqual(got.WorkOrderResult, committed) || got.EstimateID == nil || *got.EstimateID != estimate.ID || got.Text != "Ремонт 5123" || got.CreatedAt == "" {
		t.Fatalf("order record = %+v", got)
	}
	list := response[itemsResponse[store.AgreedEstimate]](t, request(api, "GET", car+"/estimates", "", owner), 200)
	if len(list.Items) != 1 || list.Items[0].ExpenseID == nil || *list.Items[0].ExpenseID != expense.ID || list.Items[0].Text != "Ремонт 5000" {
		t.Fatalf("linked estimate = %+v", list.Items)
	}
	requireStatus(t, request(api, "POST", car+"/estimates", quote, owner, "Idempotency-Key", "quote"), 200)
	requireStatus(t, request(api, "POST", car+"/estimates", quote, owner, "Idempotency-Key", "closed"), 409)
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 512300, 1, 0, 0)
}

func TestEstimateAndWorkOrderFamilyPermissions(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 415), loginAs(t, api, 416)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	grantCarEditor(t, f, carID, 415, 416)
	maintenance := response[domain.MaintenanceItem](t, request(api, "POST", car+"/maintenance",
		`{"kind":"service","title":"Свечи","intervalMonths":12,"dueDate":"2026-10-01"}`, owner), 201)
	issue := response[domain.CarIssue](t, request(api, "POST", car+"/issues", `{"title":"Рывки"}`, editor), 201)
	link := fmt.Sprintf(`{"maintenanceItemId":%d}`, maintenance.ID)
	requireStatus(t, request(api, "PATCH", fmt.Sprintf("%s/issues/%d", car, issue.ID), link, owner), 200)
	for _, body := range []string{
		fmt.Sprintf(`{"text":"Свечи 1000","maintenanceItemId":%d}`, maintenance.ID),
		fmt.Sprintf(`{"text":"Свечи 1000","issueId":%d}`, issue.ID),
	} {
		requireStatus(t, request(api, "POST", car+"/estimates", body, editor, "Idempotency-Key", "editor"), 403)
	}
	const quote = `{"text":"Свечи 1000"}`
	estimate := response[store.AgreedEstimate](t, request(api, "POST", car+"/estimates", quote, owner, "Idempotency-Key", "owner"), 201)
	requireStatus(t, request(api, "POST", car+"/estimates", quote, editor, "Idempotency-Key", "owner"), 403)
	own := response[store.AgreedEstimate](t, request(api, "POST", car+"/estimates", quote, editor, "Idempotency-Key", "editor"), 201)
	if own.CreatedBy == nil || own.CreatedBy.ID != memberID(t, f.db, 416) {
		t.Fatalf("editor estimate author = %+v", own.CreatedBy)
	}
	requireErrorCode(t, request(api, "POST", car+"/estimates", quote, owner, "Idempotency-Key", "editor"), 400, "validation_error", "Idempotency-Key")
	pay := func(cookie *http.Cookie) domain.Expense {
		return response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":100000}`, cookie), 201)
	}
	ownerPayment, payment := pay(owner), pay(editor)
	commit := func(e domain.Expense, estimateID int64) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":100000,"estimateId":%d,"works":[{"title":"Свечи"}]}`, e.ID, e.Date, estimateID)
		return request(api, "POST", car+"/work-orders", body, editor, "Idempotency-Key", "editor-order")
	}
	requireStatus(t, commit(ownerPayment, own.ID), 403)
	requireStatus(t, commit(payment, estimate.ID), 403)
	requireStatus(t, commit(payment, own.ID), 201)
}
