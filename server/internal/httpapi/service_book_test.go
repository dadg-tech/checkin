package httpapi_test

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func assertExactKeys(t *testing.T, obj map[string]any, want ...string) {
	t.Helper()
	got := slices.Sorted(maps.Keys(obj))
	slices.Sort(want)
	if !slices.Equal(got, want) {
		t.Fatalf("JSON keys = %v, want %v", got, want)
	}
}

func TestServiceBook(t *testing.T) {
	t.Parallel()
	t.Run("unauthenticated", func(t *testing.T) {
		t.Parallel()
		api := openGarage(t, t.TempDir(), devConfig(), "").handler
		w := request(api, http.MethodGet, "/api/v1/cars/1/service-book", "", nil)
		requireStatus(t, w, http.StatusUnauthorized)
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", got)
		}
	})

	t.Run("empty lists and compact projection", func(t *testing.T) {
		t.Parallel()
		api := openGarage(t, t.TempDir(), devConfig(), "").handler
		cookie := devLogin(t, api)

		requireStatus(t, request(api, http.MethodPatch, "/api/v1/cars/1",
			`{"name":"Skoda Octavia","spec":"1.8 TSI","plate":"А123ВС77"}`, cookie), http.StatusOK)

		w := request(api, http.MethodGet, "/api/v1/cars/1/service-book", "", cookie)
		if got := w.Header().Get("Cache-Control"); got != "no-store" {
			t.Fatalf("Cache-Control = %q, want no-store", got)
		}

		raw := response[map[string]any](t, w, http.StatusOK)
		assertExactKeys(t, raw, "car", "readings", "works")

		carObj, ok := raw["car"].(map[string]any)
		if !ok {
			t.Fatalf("car is %T, want object", raw["car"])
		}
		assertExactKeys(t, carObj, "name", "odometerKm", "odometerUpdatedAt", "plate", "spec",
			"vin", "bodyCode", "coverCatalogId", "coverSource", "coverUrl", "coverShareUrl")
		if val, exists := carObj["odometerUpdatedAt"]; !exists || val != nil {
			t.Fatalf("odometerUpdatedAt = %v (exists=%v), want null", val, exists)
		}

		var rawArrays struct {
			Works    json.RawMessage `json:"works"`
			Readings json.RawMessage `json:"readings"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &rawArrays); err != nil {
			t.Fatal(err)
		}
		if string(rawArrays.Works) != "[]" || string(rawArrays.Readings) != "[]" {
			t.Fatalf("empty arrays = works:%s readings:%s, want []", rawArrays.Works, rawArrays.Readings)
		}

		book := response[store.ServiceBook](t, w, http.StatusOK)
		if book.Car.Name != "Skoda Octavia" || book.Car.Spec != "1.8 TSI" || book.Car.Plate != "А123ВС77" ||
			book.Car.OdometerKm != 0 || book.Car.OdometerUpdatedAt != nil {
			t.Fatalf("car = %+v", book.Car)
		}
	})

	t.Run("full history beyond 100", func(t *testing.T) {
		t.Parallel()
		api := openGarage(t, t.TempDir(), devConfig(), "").handler
		cookie := devLogin(t, api)

		const totalWorks = 105
		baseDate := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
		for i := range totalWorks {
			kind := "service"
			if i%2 == 1 {
				kind = "repair"
			}
			body := fmt.Sprintf(`{"kind":%q,"title":%q,"doneDate":%q}`,
				kind, fmt.Sprintf("Работа #%03d", i+1), baseDate.AddDate(0, 0, i).Format(time.DateOnly))
			requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/service-logs", body, cookie), http.StatusCreated)
		}
		requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/service-logs",
			`{"kind":"document","title":"ОСАГО","doneDate":"2026-12-01"}`, cookie), http.StatusCreated)

		logs := response[itemsResponse[domain.ServiceLog]](t, request(api, http.MethodGet, "/api/v1/cars/1/service-logs", "", cookie), http.StatusOK)
		if len(logs.Items) != 100 {
			t.Fatalf("GET /service-logs count = %d, want 100", len(logs.Items))
		}

		book := response[store.ServiceBook](t, request(api, http.MethodGet, "/api/v1/cars/1/service-book", "", cookie), http.StatusOK)
		if len(book.Works) != totalWorks {
			t.Fatalf("service book works count = %d, want %d", len(book.Works), totalWorks)
		}
		if book.Works[0].Title != "Работа #105" || book.Works[totalWorks-1].Title != "Работа #001" {
			t.Fatalf("first/last work = %q / %q", book.Works[0].Title, book.Works[totalWorks-1].Title)
		}
		for _, work := range book.Works {
			if work.Kind != domain.LogService && work.Kind != domain.LogRepair {
				t.Fatalf("unexpected work kind in service book: %+v", work)
			}
		}
	})

	t.Run("order and nullable price and odometer", func(t *testing.T) {
		t.Parallel()
		api := openGarage(t, t.TempDir(), devConfig(), "").handler
		cookie := devLogin(t, api)
		call := func(method, path, body string) *httptest.ResponseRecorder {
			return request(api, method, "/api/v1/cars/1"+path, body, cookie)
		}

		r1 := response[struct {
			Reading domain.Reading `json:"reading"`
		}](t, call(http.MethodPost, "/odometer", `{"odometerKm":50000,"recordedDate":"2026-10-01"}`), http.StatusCreated).Reading

		e2 := response[domain.Expense](t, call(http.MethodPost, "/expenses", `{
			"date":"2026-10-10","category":"fuel","amountKopecks":200000,"odometerKm":51000,"comment":"АЗС"
		}`), http.StatusCreated)

		w1 := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"service","title":"Диагностика","doneDate":"2026-10-10","odometerKm":51000,"amountKopecks":null,"comment":"Без оплаты"
		}`), http.StatusCreated).Log

		r4 := response[struct {
			Reading domain.Reading `json:"reading"`
		}](t, call(http.MethodPost, "/odometer", `{"odometerKm":52000,"recordedDate":"2026-10-10"}`), http.StatusCreated).Reading

		w2 := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"repair","title":"Регулировка фары","doneDate":"2026-10-10","odometerKm":null,"amountKopecks":null,"comment":"Сам"
		}`), http.StatusCreated).Log

		w3 := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"repair","title":"Тормозные колодки","doneDate":"2026-10-11","odometerKm":52100,"amountKopecks":450000,"comment":"Передние"
		}`), http.StatusCreated).Log

		w4 := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"service","title":"Щётки стеклоочистителя","doneDate":"2026-10-10","odometerKm":null,"amountKopecks":250000,"comment":"Bosch"
		}`), http.StatusCreated).Log

		requireStatus(t, call(http.MethodPost, "/service-logs", `{
			"kind":"document","title":"Техосмотр","doneDate":"2026-10-12","odometerKm":null,"amountKopecks":null
		}`), http.StatusCreated)

		readingsBefore := response[itemsResponse[domain.Reading]](t, call(http.MethodGet, "/odometer", ""), http.StatusOK).Items
		var r2ID, r3ID, r5ID int64
		for _, rd := range readingsBefore {
			switch {
			case rd.ExpenseID != nil && *rd.ExpenseID == e2.ID:
				r2ID = rd.ID
			case rd.ServiceLogID != nil && *rd.ServiceLogID == w1.ID:
				r3ID = rd.ID
			case rd.ExpenseID != nil && w3.ExpenseID != nil && *rd.ExpenseID == *w3.ExpenseID:
				r5ID = rd.ID
			}
		}
		if r2ID == 0 || r3ID == 0 || r5ID == 0 {
			t.Fatalf("missing expected reading IDs in %+v", readingsBefore)
		}

		res := call(http.MethodGet, "/service-book", "")
		raw := response[map[string]any](t, res, http.StatusOK)
		book := response[store.ServiceBook](t, res, http.StatusOK)

		wantWorkIDs := []int64{w3.ID, w4.ID, w2.ID, w1.ID}
		if len(book.Works) != len(wantWorkIDs) {
			t.Fatalf("works count = %d, want %d: %+v", len(book.Works), len(wantWorkIDs), book.Works)
		}
		for i, wantID := range wantWorkIDs {
			if book.Works[i].ID != wantID {
				t.Fatalf("work[%d].ID = %d, want %d", i, book.Works[i].ID, wantID)
			}
		}
		if book.Works[0].OdometerKm == nil || *book.Works[0].OdometerKm != 52100 ||
			book.Works[0].AmountKopecks == nil || *book.Works[0].AmountKopecks != 450000 {
			t.Fatalf("work[0] = %+v", book.Works[0])
		}
		if book.Works[2].OdometerKm != nil || book.Works[2].AmountKopecks != nil || book.Works[2].Kind != domain.LogRepair {
			t.Fatalf("nullable work[2] = %+v", book.Works[2])
		}
		if book.Works[3].OdometerKm == nil || *book.Works[3].OdometerKm != 51000 || book.Works[3].AmountKopecks != nil {
			t.Fatalf("nullable price work[3] = %+v", book.Works[3])
		}

		rawWorks := raw["works"].([]any)
		nullableWorkObj := rawWorks[2].(map[string]any)
		assertExactKeys(t, nullableWorkObj, "amountKopecks", "archived", "attachments", "comment", "doneDate", "evidence", "handoverEligible", "id", "kind", "odometerKm", "parts", "title")
		if book.Works[2].Evidence != "none" || book.Works[2].Parts == nil || len(book.Works[2].Parts) != 0 {
			t.Fatalf("work without files or parts = %+v", book.Works[2])
		}
		if nullableWorkObj["odometerKm"] != nil || nullableWorkObj["amountKopecks"] != nil {
			t.Fatalf("nullable work fields should be null: %+v", nullableWorkObj)
		}
		if atts, ok := nullableWorkObj["attachments"].([]any); !ok || atts == nil || len(atts) != 0 {
			t.Fatalf("work attachments = %#v, want []", nullableWorkObj["attachments"])
		}

		wantReadings := []store.ServiceBookReading{
			{ID: r5ID, OdometerKm: 52100, RecordedDate: "2026-10-11", Source: "expense"},
			{ID: r4.ID, OdometerKm: 52000, RecordedDate: "2026-10-10", Source: "manual"},
			{ID: r3ID, OdometerKm: 51000, RecordedDate: "2026-10-10", Source: "service"},
			{ID: r2ID, OdometerKm: 51000, RecordedDate: "2026-10-10", Source: "expense"},
			{ID: r1.ID, OdometerKm: 50000, RecordedDate: "2026-10-01", Source: "manual"},
		}
		for i := range wantReadings {
			stamp, err := time.Parse(time.RFC3339Nano, readingsBefore[i].CreatedAt)
			if err != nil {
				t.Fatal(err)
			}
			created := stamp.Local().Format(time.DateOnly)
			recorded := wantReadings[i].RecordedDate
			wantReadings[i].Archived = recorded > created || domain.AddCalendarDays(recorded, 30) < created
		}
		if !slices.Equal(book.Readings, wantReadings) {
			t.Fatalf("readings = %+v, want %+v", book.Readings, wantReadings)
		}

		rawReadings := raw["readings"].([]any)
		assertExactKeys(t, rawReadings[0].(map[string]any), "archived", "id", "odometerKm", "recordedDate", "source")

		if book.Car.OdometerKm != 52100 || book.Car.OdometerUpdatedAt == nil || *book.Car.OdometerUpdatedAt != "2026-10-11" {
			t.Fatalf("car = %+v", book.Car)
		}
	})

	t.Run("attachments direct and linked and exclusions", func(t *testing.T) {
		t.Parallel()
		api := openGarage(t, t.TempDir(), devConfig(), "").handler
		cookie := devLogin(t, api)
		call := func(method, path, body string) *httptest.ResponseRecorder {
			return request(api, method, "/api/v1/cars/1"+path, body, cookie)
		}

		svcWork := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"service","title":"Большое ТО","doneDate":"2026-11-10","odometerKm":60000,"amountKopecks":800000
		}`), http.StatusCreated)
		repWork := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"repair","title":"Замена ремня","doneDate":"2026-11-05","amountKopecks":null
		}`), http.StatusCreated)
		docWork := response[stage3Result](t, call(http.MethodPost, "/service-logs", `{
			"kind":"document","title":"Каско","doneDate":"2026-11-12","amountKopecks":500000
		}`), http.StatusCreated)

		maintDoc := response[domain.MaintenanceItem](t, call(http.MethodPost, "/maintenance", `{
			"kind":"document","title":"ОСАГО","dueDate":"2027-11-12"
		}`), http.StatusCreated)

		jpegBytes := attachmentJPEG(t)
		pdfBytes := []byte("%PDF-1.4\nservice-book-test\n")

		requireStatus(t, multipartRequest(t, api, fmt.Sprintf("/api/v1/cars/1/maintenance/%d/complete", maintDoc.ID), cookie,
			"file", "maint-doc.pdf", pdfBytes, map[string]string{
				"payload": `{"doneDate":"2026-11-12","amountKopecks":200000}`,
			}), http.StatusCreated)

		unrelatedExp := response[domain.Expense](t, call(http.MethodPost, "/expenses", `{
			"date":"2026-11-11","category":"service","amountKopecks":300000,"comment":"Не связанный расход"
		}`), http.StatusCreated)

		type attID struct {
			ID int64 `json:"id"`
		}
		uploadAtt := func(field, idStr, name string, content []byte) int64 {
			return response[attID](t, multipartRequest(t, api, "/api/v1/cars/1/attachments", cookie, "file", name, content, map[string]string{
				field: idStr,
			}), http.StatusCreated).ID
		}

		att1 := uploadAtt("expenseId", fmt.Sprintf("%d", *svcWork.Log.ExpenseID), "linked-first.jpg", jpegBytes)
		att2 := uploadAtt("serviceLogId", fmt.Sprintf("%d", svcWork.Log.ID), "direct-second.pdf", pdfBytes)
		att3 := uploadAtt("expenseId", fmt.Sprintf("%d", *svcWork.Log.ExpenseID), "linked-third.jpg", jpegBytes)
		att4 := uploadAtt("serviceLogId", fmt.Sprintf("%d", repWork.Log.ID), "repair-order.pdf", pdfBytes)
		_ = uploadAtt("serviceLogId", fmt.Sprintf("%d", docWork.Log.ID), "doc-direct.pdf", pdfBytes)
		_ = uploadAtt("expenseId", fmt.Sprintf("%d", *docWork.Log.ExpenseID), "doc-linked.jpg", jpegBytes)
		_ = uploadAtt("expenseId", fmt.Sprintf("%d", unrelatedExp.ID), "unrelated-expense.jpg", jpegBytes)

		res := call(http.MethodGet, "/service-book", "")
		raw := response[map[string]any](t, res, http.StatusOK)
		book := response[store.ServiceBook](t, res, http.StatusOK)

		if len(book.Works) != 2 {
			t.Fatalf("works count = %d, want 2: %+v", len(book.Works), book.Works)
		}
		wantSvcAtts := []store.ServiceBookAttachment{
			{ID: att3, OriginalName: "linked-third.jpg"},
			{ID: att2, OriginalName: "direct-second.pdf"},
			{ID: att1, OriginalName: "linked-first.jpg"},
		}
		if !slices.Equal(book.Works[0].Attachments, wantSvcAtts) {
			t.Fatalf("service work attachments = %+v, want %+v", book.Works[0].Attachments, wantSvcAtts)
		}
		wantRepAtts := []store.ServiceBookAttachment{
			{ID: att4, OriginalName: "repair-order.pdf"},
		}
		if !slices.Equal(book.Works[1].Attachments, wantRepAtts) {
			t.Fatalf("repair work attachments = %+v, want %+v", book.Works[1].Attachments, wantRepAtts)
		}
		for _, work := range book.Works {
			if work.Evidence != "attachment" {
				t.Fatalf("plain uploads must not qualify as receipts: %+v", work)
			}
		}

		rawWorks := raw["works"].([]any)
		rawAtts := rawWorks[0].(map[string]any)["attachments"].([]any)
		assertExactKeys(t, rawAtts[0].(map[string]any), "id", "originalName")
	})
}

func TestMaintenanceServiceHistory(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	const car = "/api/v1/cars/1"
	createTask := func(carPath string, cookie *http.Cookie, kind string) domain.MaintenanceItem {
		body := fmt.Sprintf(`{"kind":%q,"title":"Scheduled work","dueDate":"2025-06-01"}`, kind)
		return response[domain.MaintenanceItem](t, request(api, "POST", carPath+"/maintenance", body, cookie), http.StatusCreated)
	}
	logWork := func(carPath string, cookie *http.Cookie, fields string) domain.ServiceLog {
		body := `{"title":"Completed work",` + fields + `}`
		return response[store.ServiceLogResult](t, request(api, "POST", carPath+"/service-logs", body, cookie), http.StatusCreated).Log
	}
	target := createTask(car, owner, "service")
	oldest := logWork(car, owner, fmt.Sprintf(`"kind":"service","doneDate":"2025-01-01","maintenanceItemId":%d`, target.ID))
	for _, day := range []string{"2025-02-01", "2025-03-01"} {
		logWork(car, owner, fmt.Sprintf(`"kind":"service","doneDate":%q,"maintenanceItemId":%d`, day, target.ID))
	}
	for range 98 {
		logWork(car, owner, `"kind":"service","doneDate":"2025-04-01"`)
	}
	feed := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", car+"/service-logs", "", owner), http.StatusOK)
	if len(feed.Items) != 100 || slices.ContainsFunc(feed.Items, func(log domain.ServiceLog) bool { return log.ID == oldest.ID }) {
		t.Fatal("expected the oldest linked completion to be outside the 100-record feed")
	}

	otherTask := createTask(car, owner, "service")
	for day := 1; day <= 8; day++ {
		logWork(car, owner, fmt.Sprintf(`"kind":"service","doneDate":"2024-12-%02d","maintenanceItemId":%d`, day, otherTask.ID))
	}
	for _, km := range []int{200, 100} {
		logWork(car, owner, fmt.Sprintf(`"kind":"service","doneDate":"2024-12-08","maintenanceItemId":%d,"odometerKm":%d`, otherTask.ID, km))
	}
	logWork(car, owner, fmt.Sprintf(`"kind":"repair","doneDate":"2024-12-09","maintenanceItemId":%d`, otherTask.ID))
	future := domain.AddCalendarDays(domain.Today(), 2)
	logWork(car, owner, fmt.Sprintf(`"kind":"service","doneDate":%q,"maintenanceItemId":%d`, future, otherTask.ID))

	stranger := loginAs(t, api, ownerID+1)
	requireStatus(t, request(api, "GET", car+"/maintenance", "", stranger), http.StatusNotFound)
	otherCar := fmt.Sprintf("/api/v1/cars/%d", listCars(t, api, stranger)[0].ID)
	otherCarTask := createTask(otherCar, stranger, "service")
	logWork(otherCar, stranger, fmt.Sprintf(`"kind":"service","doneDate":"2025-04-01","maintenanceItemId":%d`, otherCarTask.ID))
	requireStatus(t, request(api, "POST", otherCar+"/service-logs",
		fmt.Sprintf(`{"title":"Wrong car","kind":"service","maintenanceItemId":%d}`, target.ID), stranger), http.StatusBadRequest)

	overview := response[domain.MaintenanceOverview](t, request(api, "GET", car+"/maintenance", "", owner), http.StatusOK)
	datesByTask := make(map[int64][]string)
	for _, completion := range overview.ServiceHistory {
		datesByTask[completion.MaintenanceItemID] = append(datesByTask[completion.MaintenanceItemID], completion.DoneDate)
		if completion.MaintenanceItemID == otherTask.ID && completion.DoneDate == "2024-12-08" &&
			(completion.OdometerKm == nil || *completion.OdometerKm != 200) {
			t.Fatalf("daily odometer maximum missing: %+v", completion)
		}
	}
	if len(datesByTask) != 2 {
		t.Fatalf("unexpected tasks in history: %v", datesByTask)
	}
	if got := datesByTask[target.ID]; !slices.Equal(got, []string{"2025-03-01", "2025-02-01", "2025-01-01"}) {
		t.Fatalf("target history = %v, want all three dates", got)
	}
	if got := datesByTask[otherTask.ID]; !slices.Equal(got, []string{
		"2024-12-08", "2024-12-07", "2024-12-06", "2024-12-05", "2024-12-04", "2024-12-03", "2024-12-02",
	}) {
		t.Fatalf("other task history = %v, want newest seven distinct service dates", got)
	}
}
