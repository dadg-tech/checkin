package httpapi_test

import (
	"fmt"
	"slices"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type historyResult struct {
	store.CarHistory
	Expenses []testExpense `json:"expenses"`
}

func TestCarHistoryScopeAndYears(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	car := carPath(listCars(t, api, alice)[0].ID)
	other := carPath(listCars(t, api, bob)[0].ID)
	load := func(query string) historyResult {
		t.Helper()
		w := request(api, "GET", car+"/history"+query, "", alice)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("history must stay private")
		}
		return response[historyResult](t, w, 200)
	}
	requireStatus(t, request(api, "GET", car+"/history", "", nil), 401)
	requireStatus(t, request(api, "GET", car+"/history", "", bob), 404)
	for _, invalid := range []string{"", "0", "0000", "202", "2020-01", "abcd", "10000"} {
		requireErrorCode(t, request(api, "GET", car+"/history?year="+invalid, "", alice), 400, "validation_error", "year")
	}
	requireStatus(t, request(api, "POST", other+"/expenses", `{"date":"2019-05-04","category":"wash","amountKopecks":5000}`, bob), 201)
	empty := load("")
	if empty.Year != domain.Today()[:4] || empty.AvailableYears == nil || len(empty.AvailableYears) != 0 ||
		empty.Expenses == nil || empty.ServiceLogs == nil || empty.Readings == nil || empty.Issues == nil || empty.Inspections == nil || empty.Changeovers == nil {
		t.Fatalf("unexpected empty history: %+v", empty)
	}

	requireStatus(t, request(api, "POST", car+"/expenses",
		`{"date":"2018-01-01","category":"fuel","liters":35.5,"amountKopecks":150001,"odometerKm":70000}`, alice), 201)
	requireStatus(t, request(api, "POST", car+"/service-logs",
		`{"doneDate":"2018-12-31","kind":"document","title":"ОСАГО","amountKopecks":750000}`, alice), 201)
	requireStatus(t, request(api, "POST", car+"/odometer", `{"recordedDate":"2020-01-01","odometerKm":80000}`, alice), 201)
	requireStatus(t, request(api, "POST", car+"/tires/changeovers",
		`{"date":"2021-11-15","season":"winter","odometerKm":82000}`, alice), 204)
	latest := load("")
	if latest.Year != "2021" || !slices.Equal(latest.AvailableYears, []string{"2021", "2020", "2018"}) ||
		len(latest.Changeovers) != 1 || latest.Changeovers[0].Season != domain.WinterTires || len(latest.Expenses)+len(latest.Readings)+len(latest.ServiceLogs) != 0 {
		t.Fatalf("latest year: %+v", latest)
	}
	old := load("?year=2018")
	if old.Year != "2018" || !slices.Equal(old.AvailableYears, latest.AvailableYears) || len(old.Changeovers) != 0 ||
		len(old.Expenses) != 2 || old.Expenses[1].Liters == nil || *old.Expenses[1].Liters != 35.5 || old.Expenses[1].CreatedBy == nil ||
		len(old.ServiceLogs) != 1 || old.ServiceLogs[0].ExpenseID == nil || *old.ServiceLogs[0].ExpenseID != old.Expenses[0].ID ||
		len(old.Readings) != 1 || old.Readings[0].ExpenseID == nil || *old.Readings[0].ExpenseID != old.Expenses[1].ID || old.Readings[0].CreatedBy == nil {
		t.Fatalf("historical payments and readings: %+v", old)
	}
	if gap := load("?year=2019"); gap.Year != "2019" || len(gap.Expenses) != 0 {
		t.Fatalf("unexpected records from another car: %+v", gap)
	}

	template := response[domain.InspectionTemplate](t, request(api, "POST", car+"/inspection-templates",
		`{"name":"Осмотр","items":["Щётки"]}`, alice, "Idempotency-Key", "template"), 201)
	report := fmt.Sprintf(`{"templateId":%d,"name":"Осмотр","items":["Щётки"],"failedIndexes":[0]}`, template.ID)
	requireStatus(t, request(api, "POST", car+"/inspections", report, alice, "Idempotency-Key", "inspection"), 201)
	current := load("")
	if current.Year != domain.Today()[:4] || len(current.Issues) != 1 || current.Issues[0].CreatedBy == nil ||
		len(current.Inspections) != 1 || !slices.Equal(current.Inspections[0].CreatedIssueIDs, []int64{current.Issues[0].ID}) {
		t.Fatalf("inspection and reported issue: %+v", current)
	}
}

func TestCarHistoryCompleteYearAndSharedPayments(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	owner := devLogin(t, f.handler)
	scope, err := f.db.ActiveCarScope(t.Context(), memberID(t, f.db, ownerID))
	if err != nil {
		t.Fatal(err)
	}
	// More than the per-list and search limits, all on the same day.
	_, err = f.db.DB.ExecContext(t.Context(), `
		WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 501)
		INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		SELECT ?1, '2020-01-01', 'service', i, ?2, ?2 FROM n`, scope.CarID, domain.Timestamp())
	if err != nil {
		t.Fatal(err)
	}
	_, err = f.db.DB.ExecContext(t.Context(), `
		INSERT INTO service_logs (car_id, done_date, kind, title, expense_id, created_at, updated_at)
		SELECT car_id, entry_date, 'service', 'ТО', id, created_at, updated_at FROM expenses WHERE car_id = ?`, scope.CarID)
	if err != nil {
		t.Fatal(err)
	}
	batch, err := f.db.ForCar(scope).SaveTelegramIntake(t.Context(), ownerID, 51, domain.IntakeData{
		Source: domain.Voice, Date: "2020-10-11", Category: domain.Service, Amount: 850000,
		Works: []domain.IntakeWorkItem{{Title: "Замена масла"}, {Title: "Замена колодок"}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	car := carPath(scope.CarID)
	payment := response[domain.Expense](t, request(f.handler, "POST", car+"/expenses",
		`{"date":"2020-12-01","category":"service","amountKopecks":124500}`, owner), 201)
	body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"2020-12-01","paidKopecks":124500,"odometerKm":52500,
		"works":[{"title":"Проверка"},{"title":"Регулировка"}]}`, payment.ID)
	requireStatus(t, request(f.handler, "POST", car+"/work-orders", body, owner, "Idempotency-Key", "visit"), 201)
	h := response[historyResult](t, request(f.handler, "GET", car+"/history", "", owner), 200)
	if len(h.Expenses) != 503 || len(h.ServiceLogs) != 505 || h.Expenses[0].ID != payment.ID || h.Expenses[1].ID != batch.Expense.ID {
		t.Fatalf("history length: %d expenses, %d works", len(h.Expenses), len(h.ServiceLogs))
	}
	for i, log := range h.ServiceLogs[:4] {
		if log.ExpenseID == nil || *log.ExpenseID != h.Expenses[i/2].ID {
			t.Fatalf("missing shared payment: %+v", log)
		}
	}
}
