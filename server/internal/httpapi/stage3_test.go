package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/reminders"
)

type itemsResponse[T any] struct {
	Items []T `json:"items"`
}

type stage3Result struct {
	Item            domain.MaintenanceItem  `json:"item"`
	Issue           domain.CarIssue         `json:"issue"`
	MaintenanceItem *domain.MaintenanceItem `json:"maintenanceItem"`
	Log             domain.ServiceLog       `json:"log"`
	Car             domain.Car              `json:"car"`
	Expense         *domain.Expense         `json:"expense"`
}

type stage3Error struct {
	Error struct {
		Code  string `json:"code"`
		Field string `json:"field"`
	} `json:"error"`
}

func TestStage3RequiresSession(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	for _, endpoint := range []struct{ method, path string }{
		{"GET", "/maintenance"}, {"POST", "/maintenance"},
		{"PATCH", "/maintenance/1"}, {"DELETE", "/maintenance/1"},
		{"POST", "/maintenance/1/complete"}, {"POST", "/maintenance/1/postpone"},
		{"GET", "/issues"}, {"POST", "/issues"}, {"PATCH", "/issues/1"},
		{"DELETE", "/issues/1"}, {"POST", "/issues/1/resolve"},
		{"GET", "/service-logs"}, {"POST", "/service-logs"}, {"DELETE", "/service-logs/1"},
		{"GET", "/reminders"}, {"POST", "/reminders/check"},
	} {
		t.Run(endpoint.method+endpoint.path, func(t *testing.T) {
			requireStatus(t, request(api, endpoint.method, "/api/v1/cars/1"+endpoint.path, "{}", nil), http.StatusUnauthorized)
		})
	}
}

func TestUnscheduledServiceTaskLifecycle(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}

	for _, rejected := range []struct{ body, field string }{
		{`{"kind":"service","title":"Щётки"}`, "dueDate"},
		{`{"kind":"document","title":"Полис","unscheduled":true}`, "unscheduled"},
		{`{"kind":"service","title":"Щётки","unscheduled":true,"intervalMonths":1}`, "unscheduled"},
	} {
		err := response[stage3Error](t, call("POST", "/maintenance", rejected.body), 400).Error
		if err.Field != rejected.field {
			t.Errorf("%s: validation field = %q, want %q", rejected.body, err.Field, rejected.field)
		}
	}

	item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{"kind":"service","title":"Щётки","unscheduled":true}`), 201)
	if item.HasSchedule() || item.LastDoneDate != nil || item.Status != domain.MaintenanceOK {
		t.Fatalf("created task = %+v, want pending without a schedule", item)
	}
	itemPath := fmt.Sprintf("/maintenance/%d", item.ID)
	response[domain.MaintenanceItem](t, call("PATCH", itemPath, `{"title":"Передние щётки"}`), 200)
	plan := response[domain.MaintenanceOverview](t, call("GET", "/maintenance", ""), 200)
	if len(plan.Items) != 1 || plan.Items[0].Title != "Передние щётки" || plan.Items[0].HasSchedule() || plan.OverdueCount != 0 {
		t.Fatalf("plan after rename = %+v", plan)
	}

	const completionKey = "one-time-wiper-replacement"
	complete := call("POST", itemPath+"/complete", `{}`, "Idempotency-Key", completionKey)
	completed := response[stage3Result](t, complete, 201)
	if completed.Item.HasSchedule() || completed.Item.LastDoneDate == nil || completed.Expense != nil {
		t.Fatalf("completed one-time task = %+v", completed)
	}
	requireStatus(t, call("POST", itemPath+"/complete", `{}`, "Idempotency-Key", completionKey), 200)
	logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", ""), 200).Items
	if len(logs) != 1 || logs[0].Title != "Передние щётки" || logs[0].MaintenanceItemID == nil || *logs[0].MaintenanceItemID != item.ID {
		t.Fatalf("work history = %+v, want one completed task", logs)
	}

	other := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{"kind":"service","title":"Осмотр","unscheduled":true}`), 201)
	otherPath := fmt.Sprintf("/maintenance/%d", other.ID)
	postponed := response[domain.MaintenanceItem](t, call("POST", otherPath+"/postpone", `{"postponeDays":5}`), 200)
	if postponed.DueDate == nil || postponed.IntervalMonths != nil || postponed.IntervalKm != nil {
		t.Fatalf("postponed one-time task = %+v", postponed)
	}
	requireStatus(t, call("PATCH", otherPath, `{"dueDate":null}`), 400)
}

func TestStage3MaintenanceIssuesAndExpenses(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(api, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}
	requireField := func(w *httptest.ResponseRecorder, want string) {
		t.Helper()
		got := response[stage3Error](t, w, 400).Error
		if got.Code != "validation_error" || got.Field != want {
			t.Fatalf("error = %+v, want validation error on %s", got, want)
		}
	}

	empty := response[domain.MaintenanceOverview](t, call("GET", "/maintenance", ""), 200)
	if empty.Items == nil || len(empty.Items) != 0 {
		t.Fatalf("empty maintenance overview = %+v", empty)
	}
	requireField(call("POST", "/maintenance", `{"kind":"service","title":"Масло","intervalKm":10000}`), "dueOdometerKm")
	requireStatus(t, call("POST", "/odometer", `{"odometerKm":84000,"recordedDate":"2026-12-01"}`), 201)

	item := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{
		"kind":"service","title":"  Масло  ","notes":"5W-30","lastDoneDate":"2001-01-31",
		"lastDoneOdometerKm":75000,"intervalMonths":1,"intervalKm":10000,
		"dueDate":null,"dueOdometerKm":null
	}`), 201)
	if item.Title != "Масло" || item.DueDate == nil || *item.DueDate != "2001-02-28" ||
		item.DueOdometerKm == nil || *item.DueOdometerKm != 85000 || item.RemindDaysBefore != 14 ||
		item.RemindKmBefore != 1000 || item.Status != domain.MaintenanceOverdue {
		t.Fatalf("created maintenance = %+v", item)
	}
	reminderOverview := response[domain.MaintenanceOverview](t, call("GET", "/maintenance", ""), 200)
	if reminderOverview.UrgentCount != 1 || reminderOverview.OverdueCount != 1 ||
		reminderOverview.OdometerKm != 84000 || reminderOverview.OdometerUpdatedAt == nil || *reminderOverview.OdometerUpdatedAt != "2026-12-01" {
		t.Fatalf("maintenance overview = %+v", reminderOverview)
	}

	itemPath := fmt.Sprintf("/maintenance/%d", item.ID)
	patched := response[domain.MaintenanceItem](t, call("PATCH", itemPath, `{"lastDoneDate":null,"dueDate":null,"notes":"Фильтр"}`), 200)
	if patched.LastDoneDate != nil || patched.DueDate != nil || patched.Notes != "Фильтр" || patched.IntervalMonths == nil {
		t.Fatalf("patched maintenance = %+v", patched)
	}

	requireField(call("POST", itemPath+"/postpone", `{"dueDate":"2027-01-20","postponeDays":1}`), "postponeDays")
	postponed := response[domain.MaintenanceItem](t, call("POST", itemPath+"/postpone", `{"postponeDays":30,"postponeKm":500}`), 200)
	today := domain.Today()
	if postponed.DueDate == nil || *postponed.DueDate != domain.AddCalendarDays(today, 30) ||
		postponed.DueOdometerKm == nil || *postponed.DueOdometerKm != 85500 || postponed.Status != domain.MaintenanceOK {
		t.Fatalf("postponed maintenance = %+v", postponed)
	}

	const work = `{"doneDate":"2026-12-11","odometerKm":84600,"amountKopecks":850001,"comment":"ТО"}`
	workPath := itemPath + "/complete"
	keyHeader, workKey := "Idempotency-Key", "oil-december"
	createdWork := call("POST", workPath, work, keyHeader, workKey)
	completed := response[stage3Result](t, createdWork, 201)
	if completed.Expense == nil || completed.Expense.Amount != 850001 || completed.Expense.Category != domain.Service ||
		completed.Log.ExpenseID == nil || *completed.Log.ExpenseID != completed.Expense.ID ||
		completed.Item.DueDate == nil || *completed.Item.DueDate != "2027-01-11" ||
		completed.Item.DueOdometerKm == nil || *completed.Item.DueOdometerKm != 94600 ||
		completed.Car.OdometerKm != 84600 || !strings.Contains(createdWork.Body.String(), `"liters":null`) ||
		!strings.Contains(createdWork.Body.String(), `"photoUrl":null`) {
		t.Fatalf("completion = %s", createdWork.Body.String())
	}
	replayed := call("POST", workPath, work, keyHeader, workKey)
	requireStatus(t, replayed, 200)
	if replayed.Body.String() != createdWork.Body.String() {
		t.Fatalf("completion replay = %s, want %s", replayed.Body.String(), createdWork.Body.String())
	}

	const overflow = `{"doneDate":"2026-12-12","odometerKm":9999999,"amountKopecks":999}`
	requireField(call("POST", workPath, overflow), "dueOdometerKm")

	noCost := response[stage3Result](t, call("POST", workPath, `{
		"doneDate":"2026-12-12","odometerKm":84720,"amountKopecks":null,
		"nextDueDate":"2027-05-20","nextDueOdometerKm":100000
	}`), 201)
	if noCost.Expense != nil || noCost.Log.ExpenseID != nil ||
		noCost.Item.DueDate == nil || *noCost.Item.DueDate != "2027-05-20" ||
		noCost.Item.DueOdometerKm == nil || *noCost.Item.DueOdometerKm != 100000 ||
		noCost.Car.OdometerKm != 84720 {
		t.Fatalf("completion without cost = %+v", noCost)
	}
	serviceReadings := response[itemsResponse[domain.Reading]](t, call("GET", "/odometer", ""), 200).Items
	if len(serviceReadings) != 3 || serviceReadings[0].Source != "service" || serviceReadings[0].ServiceLogID == nil ||
		*serviceReadings[0].ServiceLogID != noCost.Log.ID || serviceReadings[1].Source != "expense" ||
		serviceReadings[1].ExpenseID == nil || serviceReadings[1].ServiceLogID != nil {
		t.Fatalf("readings = %+v", serviceReadings)
	}

	requireStatus(t, call("DELETE", fmt.Sprintf("/service-logs/%d", noCost.Log.ID), ""), 204)
	if got := response[domain.Car](t, call("GET", "", ""), 200).OdometerKm; got != 84600 {
		t.Errorf("odometer after work deletion = %d, want 84600", got)
	}

	document := response[domain.MaintenanceItem](t, call("POST", "/maintenance", `{"kind":"document","title":"ОСАГО","dueDate":"2026-12-23"}`), 201)
	if document.RemindDaysBefore != 30 || document.RemindKmBefore != 0 {
		t.Fatalf("document defaults = %+v", document)
	}
	insured := response[stage3Result](t, call("POST", fmt.Sprintf("/maintenance/%d/complete", document.ID), `{"doneDate":"2026-12-12","amountKopecks":999}`), 201)
	if insured.Expense == nil || insured.Expense.Category != domain.Insurance ||
		insured.Log.Kind != domain.LogDocument || insured.Item.DueDate != nil {
		t.Fatalf("document completion = %+v", insured)
	}

	requireField(call("POST", "/issues", `{"title":"Дворники","maintenanceItemId":987654}`), "maintenanceItemId")
	reported := response[domain.CarIssue](t, call("POST", "/issues", fmt.Sprintf(`{
		"title":"  Стук  ","reportedDate":"2026-12-12","reportedOdometerKm":84650,"maintenanceItemId":%d
	}`, item.ID)), 201)
	if reported.Status != domain.IssueOpen || reported.Title != "Стук" || reported.Severity != domain.SeverityMedium {
		t.Fatalf("created issue = %+v", reported)
	}
	issuePath := fmt.Sprintf("/issues/%d", reported.ID)
	updated := response[domain.CarIssue](t, call("PATCH", issuePath, `{
		"severity":"high","description":"На кочках","reportedOdometerKm":null
	}`), 200)
	if updated.Severity != domain.SeverityHigh || updated.ReportedOdometerKm != nil || updated.MaintenanceItemID == nil {
		t.Fatalf("patched issue = %+v", updated)
	}

	const repair = `{
		"doneDate":"2026-12-13","odometerKm":84735,"amountKopecks":1250007,"intervalMonths":2,"intervalKm":null
	}`
	createdRepair := call("POST", issuePath+"/resolve", repair, keyHeader, "repair-december")
	resolved := response[stage3Result](t, createdRepair, 201)
	if resolved.Issue.Status != domain.IssueResolved || resolved.Issue.ResolvedAt == nil ||
		resolved.Issue.ResolvedLogID == nil || *resolved.Issue.ResolvedLogID != resolved.Log.ID ||
		resolved.Expense == nil || resolved.Expense.Category != domain.Service ||
		resolved.Log.Kind != domain.LogRepair || resolved.Log.IssueID == nil || *resolved.Log.IssueID != reported.ID ||
		resolved.MaintenanceItem == nil || resolved.MaintenanceItem.ID != item.ID ||
		resolved.MaintenanceItem.DueDate == nil || *resolved.MaintenanceItem.DueDate != "2027-02-13" ||
		resolved.MaintenanceItem.IntervalKm != nil || resolved.MaintenanceItem.DueOdometerKm != nil {
		t.Fatalf("resolve with linked maintenance = %s", createdRepair.Body.String())
	}
	replayedRepair := call("POST", issuePath+"/resolve", "{}", keyHeader, "repair-december")
	requireStatus(t, replayedRepair, 200)
	if replayedRepair.Body.String() != createdRepair.Body.String() {
		t.Fatalf("repair replay = %s, want %s", replayedRepair.Body.String(), createdRepair.Body.String())
	}
	for _, key := range []string{"", "other-key", workKey} {
		conflict := response[stage3Error](t, call("POST", issuePath+"/resolve", "{}", keyHeader, key), 409)
		if conflict.Error.Code != "already_resolved" {
			t.Fatalf("second resolution with key %q = %+v", key, conflict)
		}
	}

	cracked := response[domain.CarIssue](t, call("POST", "/issues", `{"title":"Трещина","reportedDate":"2026-12-14"}`), 201)
	all := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues?status=all", ""), 200).Items
	if len(all) != 2 || all[0].ID != cracked.ID || all[1].ID != reported.ID {
		t.Fatalf("issue order = %+v", all)
	}
	resolvedList := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues?status=resolved", ""), 200).Items
	if len(resolvedList) != 1 || resolvedList[0].ID != reported.ID {
		t.Fatalf("filtered issues = %+v", resolvedList)
	}
	createdItem := response[stage3Result](t, call("POST", fmt.Sprintf("/issues/%d/resolve", cracked.ID), `{
		"doneDate":"2026-12-14","odometerKm":84900,"intervalKm":20000
	}`), 201)
	if createdItem.MaintenanceItem == nil || createdItem.MaintenanceItem.Title != "Трещина" ||
		createdItem.MaintenanceItem.DueOdometerKm == nil || *createdItem.MaintenanceItem.DueOdometerKm != 104900 ||
		createdItem.Log.MaintenanceItemID == nil || *createdItem.Log.MaintenanceItemID != createdItem.MaintenanceItem.ID ||
		createdItem.Issue.MaintenanceItemID == nil || *createdItem.Issue.MaintenanceItemID != createdItem.MaintenanceItem.ID {
		t.Fatalf("resolve creating maintenance = %+v", createdItem)
	}

	requireStatus(t, call("DELETE", itemPath, ""), 204)
	unlinked := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues?status=resolved", ""), 200).Items
	if len(unlinked) != 2 || unlinked[1].ID != reported.ID || unlinked[1].MaintenanceItemID != nil {
		t.Fatalf("issues after maintenance deletion = %+v", unlinked)
	}
	requireStatus(t, call("DELETE", issuePath, ""), 204)
	logs := response[itemsResponse[domain.ServiceLog]](t, call("GET", "/service-logs", ""), 200).Items
	if len(logs) != 4 || logs[0].ID != createdItem.Log.ID ||
		logs[1].ID != resolved.Log.ID || logs[1].IssueID != nil || logs[1].MaintenanceItemID != nil {
		t.Fatalf("logs after linked record deletion = %+v", logs)
	}

	requireStatus(t, call("DELETE", fmt.Sprintf("/service-logs/%d", completed.Log.ID), ""), 204)
	summary := response[domain.Summary](t, call("GET", "/summary?month=2026-12", ""), 200)
	if summary.EntryCount != 3 || summary.TotalKopecks == nil || summary.TotalKopecks.Int64() != 2101007 {
		t.Fatalf("summary = %+v", summary)
	}
}

func TestStage3ConcurrentServiceLogRetries(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const body = `{"title":"Лампы","kind":"repair","doneDate":"2026-12-13","amountKopecks":240001,"odometerKm":94000}`
	const path = "/api/v1/cars/1/service-logs"
	const attempts = 8
	results := make(chan *httptest.ResponseRecorder, attempts)
	var group sync.WaitGroup
	for range attempts {
		group.Go(func() {
			results <- request(api, "POST", path, body, cookie, "Idempotency-Key", "lamps")
		})
	}
	group.Wait()
	close(results)

	var first string
	creations := 0
	for got := range results {
		switch got.Code {
		case 201:
			creations++
		case 200:
		default:
			t.Fatalf("log request = %d, %s", got.Code, got.Body.String())
		}
		if first == "" {
			first = got.Body.String()
		}
		if got.Body.String() != first {
			t.Fatalf("a retry returned %s, want %s", got.Body.String(), first)
		}
	}
	if creations != 1 {
		t.Fatalf("created status returned %d times, want 1", creations)
	}
	logs := response[itemsResponse[domain.ServiceLog]](t, request(api, "GET", path, "", cookie), 200).Items
	if len(logs) != 1 || logs[0].Kind != domain.LogRepair || logs[0].ExpenseID == nil {
		t.Fatalf("logs = %+v", logs)
	}
	summary := response[domain.Summary](t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-12", "", cookie), 200)
	if summary.EntryCount != 1 || summary.TotalKopecks.Int64() != 240001 {
		t.Fatalf("summary = %+v", summary)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, logs[0].ID), "", cookie), 204)
	car := response[domain.Car](t, request(api, "GET", "/api/v1/cars/1", "", cookie), 200)
	if car.OdometerKm != 94000 {
		t.Fatalf("odometer after deleting costed log = %d, want 94000 from retained expense", car.OdometerKm)
	}
}

type testReminderSender struct{ sent int }

func (s *testReminderSender) SendReminder(context.Context, int64, string, string) (int64, error) {
	s.sent++
	return int64(s.sent), nil
}

func TestStage3RemindersRoutes(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	fixture := openGarage(t, dir, devConfig(), "")
	api := fixture.handler
	cookie := devLogin(t, api)
	status := response[domain.RemindersStatus](t, request(api, "GET", "/api/v1/cars/1/reminders", "", cookie), 200)
	if status.BotConfigured || status.PublicURLConfigured || status.RecentDeliveries == nil || len(status.RecentDeliveries) != 0 {
		t.Fatalf("unconfigured reminder status = %+v", status)
	}
	unavailable := response[stage3Error](t, request(api, "POST", "/api/v1/cars/1/reminders/check", "", cookie), 503)
	if unavailable.Error.Code != "bot_unavailable" {
		t.Fatalf("unconfigured error = %+v", unavailable)
	}
	identity := auth.New(fixture.db, devConfig())
	t.Cleanup(identity.Close)
	sender := &testReminderSender{}
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	clock := func() time.Time { return now }
	service, err := reminders.New(fixture.db, sender, "https://garage.example", clock)
	if err != nil {
		t.Fatal(err)
	}
	api = httpapi.New(fixture.db, identity, httpapi.Config{DataDir: dir, Reminders: service})
	cookie = devLogin(t, api)
	item := response[domain.MaintenanceItem](t, request(api, "POST", "/api/v1/cars/1/maintenance",
		`{"kind":"document","title":"ОСАГО","dueDate":"2026-12-20"}`, cookie), 201)
	requireStatus(t, request(api, "PATCH", notificationsPath, `{"dueSoon":false}`, cookie), 200)
	muted := response[domain.ReminderCheckResult](t, request(api, "POST", "/api/v1/cars/1/reminders/check", "", cookie), 200)
	if muted != (domain.ReminderCheckResult{Checked: 1, Skipped: 1}) || sender.sent != 0 {
		t.Fatalf("muted manual check = %+v, sends = %d", muted, sender.sent)
	}
	requireStatus(t, request(api, "PATCH", notificationsPath, `{"dueSoon":true,"overdue":false}`, cookie), 200)
	for i := range 2 {
		check := response[domain.ReminderCheckResult](t, request(api, "POST", "/api/v1/cars/1/reminders/check", "", cookie), 200)
		if check.Checked != 1 || check.Sent != 1-i || check.Skipped != i {
			t.Fatalf("reminder check %d = %+v", i, check)
		}
	}
	status = response[domain.RemindersStatus](t, request(api, "GET", "/api/v1/cars/1/reminders", "", cookie), 200)
	if sender.sent != 1 || !status.BotConfigured || !status.PublicURLConfigured || len(status.RecentDeliveries) != 1 ||
		status.RecentDeliveries[0].MaintenanceItemID != item.ID || status.RecentDeliveries[0].MaintenanceTitle != item.Title {
		t.Fatalf("configured status = %+v, sends = %d", status, sender.sent)
	}
	now = now.AddDate(0, 0, 10)
	if got, err := service.CheckAll(t.Context()); err != nil || got != muted || sender.sent != 1 {
		t.Fatalf("muted automatic check = %+v, sends = %d, error = %v", got, sender.sent, err)
	}
	requireStatus(t, request(api, "PATCH", notificationsPath, `{"overdue":true}`, cookie), 200)
	for i := range 2 {
		got, err := service.CheckAll(t.Context())
		if err != nil || got != (domain.ReminderCheckResult{Checked: 1, Sent: 1 - i, Skipped: i}) || sender.sent != 2 {
			t.Fatalf("automatic check %d = %+v, sends = %d, error = %v", i, got, sender.sent, err)
		}
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("/api/v1/cars/1/maintenance/%d", item.ID), "", cookie), 204)
	status = response[domain.RemindersStatus](t, request(api, "GET", "/api/v1/cars/1/reminders", "", cookie), 200)
	if len(status.RecentDeliveries) != 0 {
		t.Fatalf("deliveries after maintenance deletion = %+v", status.RecentDeliveries)
	}
}
