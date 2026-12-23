package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestSupplyPurchaseAndServiceLog(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, carsPath+"/1"+path, body, cookie, headers...)
	}
	stock := func() []domain.Supply {
		return response[itemsResponse[domain.Supply]](t, call("GET", "/supplies", ""), 200).Items
	}
	purchase := func(status int) domain.Supply {
		t.Helper()
		return response[domain.Supply](t, call("POST", "/supplies", `{
			"name":"  Масло  ","location":"garage","unit":"ml","quantity":4000,
			"purchaseDate":"2025-03-01","amountKopecks":321099
		}`, "Idempotency-Key", "oil"), status)
	}
	oil := purchase(201)
	if oil.Name != "Масло" || oil.Quantity != 4000 || oil.ExpenseID == nil || purchase(200).ID != oil.ID {
		t.Fatalf("unexpected purchase %+v", oil)
	}
	filter := response[domain.Supply](t, call("POST", "/supplies",
		`{"name":"Фильтр","location":"trunk","unit":"pcs","quantity":1}`, "Idempotency-Key", "filter"), 201)
	if filter.ExpenseID != nil || filter.PurchaseDate != domain.Today() {
		t.Fatalf("unexpected unpriced lot %+v", filter)
	}
	expenses := response[expensesList](t, call("GET", "/expenses", ""), 200).Items
	if len(expenses) != 1 || expenses[0].ID != *oil.ExpenseID || expenses[0].Category != domain.Service || expenses[0].Date != "2025-03-01" {
		t.Fatalf("purchase expenses %+v", expenses)
	}
	summary := requireSummary(t, call("GET", "/summary?month=2025-03", ""), 321099, 1, 0, 0)
	if summary.ServiceVisitCount != 0 {
		t.Fatalf("purchase counted as a visit: %+v", summary)
	}

	work := fmt.Sprintf(`{"title":"Oil change","doneDate":"2025-03-10","supplies":[
		{"supplyId":%d,"quantity":1},{"supplyId":%d,"quantity":3500}]}`, filter.ID, oil.ID)
	want := []domain.UsedSupply{
		{SupplyUse: domain.SupplyUse{SupplyID: filter.ID, Quantity: 1}, Name: "Фильтр", Location: "trunk", Unit: "pcs"},
		{SupplyUse: domain.SupplyUse{SupplyID: oil.ID, Quantity: 3500}, Name: "Масло", Location: "garage", Unit: "ml"},
	}
	var logID int64
	for _, status := range []int{201, 200} {
		result := response[stage3Result](t, call("POST", "/service-logs", work, "Idempotency-Key", "change"), status)
		if result.Expense != nil || result.Log.Amount != nil || !slices.Equal(result.Log.Supplies, want) {
			t.Fatalf("work response %+v", result)
		}
		logID = result.Log.ID
	}
	history := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", ""), 200).Items
	search := response[domain.SearchResult](t, call("GET", "/search?type=service_logs&q="+url.QueryEscape("фильтр"), ""), 200)
	for _, logs := range [][]domain.ServiceLog{history, search.ServiceLogs} {
		if len(logs) != 1 || logs[0].ID != logID || !slices.Equal(logs[0].Supplies, want) {
			t.Fatalf("wrong supplies in logs %+v", logs)
		}
	}
	book := response[store.ServiceBook](t, call("GET", "/service-book", ""), 200)
	if len(book.Works) != 1 || !slices.Equal(book.Works[0].Supplies, want) {
		t.Fatalf("wrong supplies in service book %+v", book.Works)
	}
	if items := stock(); len(items) != 1 || items[0].ID != oil.ID || items[0].Quantity != 500 {
		t.Fatalf("remaining stock %+v", items)
	}
	overdraw := fmt.Sprintf(`{"title":"Top up","amountKopecks":400,"supplies":[{"supplyId":%d,"quantity":501}]}`, oil.ID)
	requireErrorCode(t, call("POST", "/service-logs", overdraw), 400, "validation_error", "supplies")
	summary = requireSummary(t, call("GET", "/summary?month=2025-03", ""), 321099, 1, 0, 0)
	if summary.ServiceVisitCount != 1 {
		t.Fatalf("wrong visit count %+v", summary)
	}
	requireStatus(t, call("DELETE", fmt.Sprintf("/expenses/%d", *oil.ExpenseID), ""), 204)
	if replay := purchase(200); replay.ExpenseID != nil || replay.Quantity != 500 {
		t.Fatalf("replay after expense deletion %+v", replay)
	}
	requireStatus(t, call("DELETE", fmt.Sprintf("/service-logs/%d", logID), ""), 204)
	if items := stock(); len(items) != 2 || items[0].ID != filter.ID || items[0].Quantity != 1 ||
		items[1].ID != oil.ID || items[1].Quantity != 4000 || items[1].ExpenseID != nil {
		t.Fatalf("restored stock %+v", items)
	}
	requireSummary(t, call("GET", "/summary?month=2025-03", ""), 0, 0, 0, 0)
}

func TestSupplyUseAtomicityAndCarScope(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	for _, method := range []string{"GET", "POST"} {
		requireStatus(t, request(api, method, a+"/supplies", "", nil), 401)
		requireStatus(t, request(api, method, a+"/supplies", "", bob), 404)
	}
	const lot = `{"name":"Свечи","location":"trunk","unit":"pcs","quantity":4,"amountKopecks":null}`
	mine := response[domain.Supply](t, request(api, "POST", a+"/supplies", lot, alice, "Idempotency-Key", "same"), 201)
	other := response[domain.Supply](t, request(api, "POST", b+"/supplies", lot, bob, "Idempotency-Key", "same"), 201)
	if mine.ID == other.ID {
		t.Fatal("key was shared across cars")
	}
	post := func(path, body string) *httptest.ResponseRecorder {
		return request(api, "POST", a+path, body, alice)
	}
	item := response[domain.MaintenanceItem](t, post("/maintenance", `{"kind":"service","title":"Замена","intervalMonths":6,"dueDate":"2025-03-01"}`), 201)
	issue := response[domain.CarIssue](t, post("/issues", `{"title":"Пропуски зажигания"}`), 201)
	resolve := fmt.Sprintf("/issues/%d/resolve", issue.ID)
	use := fmt.Sprintf(`{"supplyId":%d,"quantity":1}`, mine.ID)
	for _, bad := range []string{
		use, fmt.Sprintf(`{"supplyId":%d,"quantity":1}`, other.ID),
		`{"supplyId":999999,"quantity":1}`, `{"supplyId":0,"quantity":1}`,
	} {
		body := fmt.Sprintf(`{"maintenanceItemId":%d,"amountKopecks":5000,"supplies":[%s,%s]}`, item.ID, use, bad)
		requireErrorCode(t, post(resolve, body), 400, "validation_error", "supplies")
	}
	for _, quantity := range []int{0, -1, 5, 10000000} {
		body := fmt.Sprintf(`{"title":"ТО","amountKopecks":100,"supplies":[{"supplyId":%d,"quantity":%d}]}`, mine.ID, quantity)
		requireErrorCode(t, post("/service-logs", body), 400, "validation_error", "supplies")
	}
	doc := response[domain.MaintenanceItem](t, post("/maintenance", `{"kind":"document","title":"ОСАГО","intervalMonths":12}`), 201)
	requireStatus(t, post("/service-logs", `{"title":"ТО","supplies":[{"supplyId":1,"quantity":0.5}]}`), 400)
	requireErrorCode(t, post("/service-logs", fmt.Sprintf(`{"title":"ОСАГО","maintenanceItemId":%d,"supplies":[%s]}`, doc.ID, use)), 400, "validation_error", "supplies")
	requireErrorCode(t, post("/service-logs", `{"kind":"document","title":"ОСАГО","supplies":[`+use+`]}`), 400, "validation_error", "supplies")
	requireErrorCode(t, post(fmt.Sprintf("/maintenance/%d/complete", doc.ID), `{"supplies":[`+use+`]}`), 400, "validation_error", "supplies")
	get := func(path string) *httptest.ResponseRecorder { return request(api, "GET", a+path, "", alice) }
	for _, task := range response[domain.MaintenanceOverview](t, get("/maintenance"), 200).Items {
		if task.LastDoneDate != nil || (task.ID == item.ID && (task.DueDate == nil || *task.DueDate != "2025-03-01")) {
			t.Fatalf("failed use changed the schedule %+v", task)
		}
	}
	if logs := response[itemsResponse[domain.ServiceLog]](t, get("/service-logs"), 200).Items; len(logs) != 0 {
		t.Fatalf("failed use left logs %+v", logs)
	}
	if stock := response[itemsResponse[domain.Supply]](t, get("/supplies"), 200).Items; len(stock) != 1 || stock[0].Quantity != 4 {
		t.Fatalf("failed use changed stock %+v", stock)
	}
	requireSummary(t, get("/summary?period=all"), 0, 0, 0, 0)

	payload := `{"amountKopecks":5000,"supplies":[` + use + `]}`
	path := fmt.Sprintf("%s/maintenance/%d/complete", a, item.ID)
	for _, status := range []int{201, 200} {
		w := multipartCompleteRequest(t, api, path, alice, []struct{ k, v string }{{"payload", payload}},
			[]multipartFile{{"file", "order.pdf", []byte("%PDF-1.4\norder\n")}}, "Idempotency-Key", "complete")
		result := response[stage3Result](t, w, status)
		if result.Expense == nil || result.Expense.Amount != 5000 || result.Log.AttachmentCount != 1 || len(result.Log.Supplies) != 1 {
			t.Fatalf("multipart completion %+v", result)
		}
	}
	repair := fmt.Sprintf(`{"supplies":[{"supplyId":%d,"quantity":3}]}`, mine.ID)
	for _, status := range []int{201, 200} {
		result := response[stage3Result](t, request(api, "POST", a+resolve, repair, alice, "Idempotency-Key", "repair"), status)
		if result.Issue.Status != domain.IssueResolved || result.Expense != nil || len(result.Log.Supplies) != 1 || result.Log.Supplies[0].Quantity != 3 {
			t.Fatalf("resolved issue %+v", result)
		}
	}
	if stock := response[itemsResponse[domain.Supply]](t, get("/supplies"), 200).Items; stock == nil || len(stock) != 0 {
		t.Fatalf("empty stock %+v", stock)
	}
	replay := response[domain.Supply](t, request(api, "POST", a+"/supplies", lot, alice, "Idempotency-Key", "same"), 200)
	if replay.ID != mine.ID || replay.Quantity != 0 {
		t.Fatalf("replay of depleted lot %+v", replay)
	}
	requireSummary(t, get("/summary?period=all"), 5000, 1, 0, 0)
}

func TestSupplyValidation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	post := func(body, key string) *httptest.ResponseRecorder {
		return request(api, "POST", carsPath+"/1/supplies", body, cookie, "Idempotency-Key", key)
	}
	const lot = `{"name":"Oil","location":"garage","unit":"ml","quantity":1,"amountKopecks":100,"purchaseDate":"2025-01-01"}`
	for _, key := range []string{"", " ", strings.Repeat("a", 129)} {
		requireErrorCode(t, post(lot, key), 400, "validation_error", "Idempotency-Key")
	}
	for _, tc := range []struct{ from, to, field string }{
		{"Oil", "  ", "name"}, {"Oil", strings.Repeat("Ж", 121), "name"},
		{"garage", "home", "location"}, {"ml", "l", "unit"},
		{":1,", ":0,", "quantity"}, {":1,", ":10000000,", "quantity"}, {":1,", ":1.5,", "quantity"},
		{":100,", ":-1,", "amountKopecks"}, {":100,", ":0,", "amountKopecks"}, {":100,", ":1.5,", "amountKopecks"},
		{"2025-01-01", "2025-02-30", "purchaseDate"}, {"2025-01-01", "9999-12-31", "purchaseDate"},
	} {
		requireErrorCode(t, post(strings.Replace(lot, tc.from, tc.to, 1), "retry"), 400, "validation_error", tc.field)
	}
	requireStatus(t, post(lot, "retry"), 201)
}

func TestOnlyOneWorkCanUseLastSupply(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	firstGarage := openGarage(t, dir, devConfig(), "")
	first := firstGarage.handler
	cookie := devLogin(t, first)
	second := reopenGarage(t, firstGarage, dir, devConfig(), "").handler
	const car = carsPath + "/1"
	lot := response[domain.Supply](t, request(first, "POST", car+"/supplies",
		`{"name":"Шайба","location":"trunk","unit":"pcs","quantity":1}`, cookie, "Idempotency-Key", "washer"), 201)
	body := fmt.Sprintf(`{"title":"Замена масла","amountKopecks":15000,"supplies":[{"supplyId":%d,"quantity":1}]}`, lot.ID)

	results := make(chan *httptest.ResponseRecorder, 2)
	for index, api := range []http.Handler{first, second} {
		go func() {
			results <- request(api, "POST", car+"/service-logs", body, cookie, "Idempotency-Key", fmt.Sprintf("work-%d", index))
		}()
	}
	winner, rejected := <-results, <-results
	if winner.Code != 201 {
		winner, rejected = rejected, winner
	}
	requireStatus(t, winner, 201)
	requireErrorCode(t, rejected, 400, "validation_error", "supplies")
	requireSummary(t, request(first, "GET", car+"/summary", "", cookie), 15000, 1, 0, 0)
	logs := response[itemsResponse[domain.ServiceLog]](t, request(first, "GET", car+"/service-logs", "", cookie), 200)
	if len(logs.Items) != 1 || len(logs.Items[0].Supplies) != 1 {
		t.Fatalf("service logs after competing requests = %+v", logs.Items)
	}
}

func TestSupplyPurchaseAcceptsLatestClientDate(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/supplies"
	const body = `{"name":"Масло","location":"garage","unit":"ml","quantity":1000,"purchaseDate":%q}`
	latest := domain.MaxClientToday()
	requireErrorCode(t, request(api, "POST", path, fmt.Sprintf(body, domain.AddCalendarDays(domain.Today(), 2)),
		owner, "Idempotency-Key", "future"), 400, "validation_error", "purchaseDate")
	got := response[domain.Supply](t, request(api, "POST", path, fmt.Sprintf(body, latest),
		owner, "Idempotency-Key", "today"), 201)
	if got.PurchaseDate != latest {
		t.Fatalf("purchase date = %q, want %q", got.PurchaseDate, latest)
	}
}
