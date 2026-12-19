package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestInspectionCreatesRepairIssuesAndPreservesHistory(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	call := func(method, path, body, key string) *httptest.ResponseRecorder {
		return request(api, method, carsPath+"/1"+path, body, cookie, "Idempotency-Key", key)
	}

	const template = `{"name":" После зимы ","items":["Шины"," Щётки ","Колодки"]}`
	saved := response[domain.InspectionTemplate](t, call("POST", "/inspection-templates", template, "winter"), 201)
	if saved.ID == 0 || saved.Name != "После зимы" || saved.Items[1] != "Щётки" {
		t.Fatalf("unexpected template: %+v", saved)
	}
	repeat := response[domain.InspectionTemplate](t, call("POST", "/inspection-templates", template, "winter"), 200)
	if !reflect.DeepEqual(saved, repeat) {
		t.Fatalf("template replay changed: %+v", repeat)
	}
	path := fmt.Sprintf("/inspection-templates/%d", saved.ID)
	const report = `{"templateId":%d,"name":"После зимы","items":["Шины","Щётки","Колодки"],"failedIndexes":%s}`
	clean := response[domain.Inspection](t, call("POST", "/inspections", fmt.Sprintf(report, saved.ID, "[]"), "good"), 201)
	if clean.OdometerKm != nil || clean.FailedIndexes == nil || clean.CreatedIssueIDs == nil || len(clean.CreatedIssueIDs) != 0 {
		t.Fatalf("unexpected all-good report: %+v", clean)
	}
	requireStatus(t, call("POST", "/odometer", `{"odometerKm":84000}`, ""), 201)
	failed := fmt.Sprintf(report, saved.ID, "[2,0]")
	first := response[domain.Inspection](t, call("POST", "/inspections", failed, "first"), 201)
	if first.Date != domain.Today() || first.OdometerKm == nil || *first.OdometerKm != 84000 ||
		!slices.Equal(first.FailedIndexes, []int{0, 2}) || len(first.CreatedIssueIDs) != 2 {
		t.Fatalf("unexpected first report: %+v", first)
	}
	requireErrorCode(t, call("POST", "/inspections", fmt.Sprintf(report, saved.ID, "[0]"), "first"), 400, "validation_error", "Idempotency-Key")
	issues := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues?status=open", "", ""), 200).Items
	if len(issues) != 2 {
		t.Fatalf("unexpected open issues: %+v", issues)
	}
	for i, issue := range issues {
		if issue.ID != first.CreatedIssueIDs[1-i] || issue.Title != first.Items[first.FailedIndexes[1-i]] ||
			issue.Status != domain.IssueOpen || issue.Severity != domain.SeverityMedium ||
			issue.ReportedDate != first.Date || issue.ReportedOdometerKm == nil || *issue.ReportedOdometerKm != 84000 ||
			!strings.Contains(issue.Description, first.Name) {
			t.Fatalf("unexpected inspection issue: %+v", issue)
		}
	}
	requireStatus(t, call("PATCH", fmt.Sprintf("/issues/%d", first.CreatedIssueIDs[0]), `{"title":"Заменить шины"}`, ""), 200)
	requireStatus(t, call("POST", fmt.Sprintf("/issues/%d/resolve", first.CreatedIssueIDs[1]), "{}", "fixed"), 201)
	requireStatus(t, call("PUT", path, `{"name":"Весна","items":["Колодки","Шины"]}`, ""), 200)
	requireErrorCode(t, call("POST", "/inspections", failed, "stale"), 409, "inspection_template_changed", "templateId")

	requireStatus(t, call("POST", "/odometer", `{"odometerKm":85000}`, ""), 201)
	changed := fmt.Sprintf(`{"templateId":%d,"name":"Весна","items":["Колодки","Шины"],"failedIndexes":[0,1]}`, saved.ID)
	second := response[domain.Inspection](t, call("POST", "/inspections", changed, "next"), 201)
	if len(second.CreatedIssueIDs) != 1 || second.OdometerKm == nil || *second.OdometerKm != 85000 {
		t.Fatalf("expected only a new issue for the resolved item: %+v", second)
	}
	requireStatus(t, call("DELETE", path, "", ""), 204)
	requireStatus(t, call("POST", "/inspections", changed, "deleted"), 404)
	requireTemplates := response[itemsResponse[domain.InspectionTemplate]](t, call("GET", "/inspection-templates", "", ""), 200)
	if requireTemplates.Items == nil || len(requireTemplates.Items) != 0 {
		t.Fatalf("unexpected templates after deletion: %+v", requireTemplates)
	}
	if replay := response[domain.Inspection](t, call("POST", "/inspections", failed, "first"), 200); !reflect.DeepEqual(first, replay) {
		t.Fatalf("inspection replay changed: %+v", replay)
	}
	history := response[itemsResponse[domain.Inspection]](t, call("GET", "/inspections", "", ""), 200).Items
	if !reflect.DeepEqual(history, []domain.Inspection{second, first, clean}) {
		t.Fatalf("unexpected inspection history: %+v", history)
	}
	open := response[itemsResponse[domain.CarIssue]](t, call("GET", "/issues?status=open", "", ""), 200).Items
	if len(open) != 2 || open[0].ID != second.CreatedIssueIDs[0] || open[0].Title != "Колодки" || open[1].Title != "Заменить шины" {
		t.Fatalf("unexpected repair plan after repeated inspections: %+v", open)
	}
}

func TestInspectionValidationAndCarScope(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	const template = `{"name":"Проверка","items":["Шины"]}`
	const header = "Idempotency-Key"
	for _, route := range []struct{ method, path string }{
		{"GET", "/inspection-templates"}, {"POST", "/inspection-templates"},
		{"PUT", "/inspection-templates/1"}, {"DELETE", "/inspection-templates/1"},
		{"GET", "/inspections"}, {"POST", "/inspections"},
	} {
		requireStatus(t, request(api, route.method, a+route.path, "", nil), 401)
		requireStatus(t, request(api, route.method, a+route.path, "", bob), 404)
	}
	for _, path := range []string{"/inspection-templates", "/inspections"} {
		requireErrorCode(t, request(api, "POST", a+path, "{}", alice), 400, "validation_error", header)
		requireErrorCode(t, request(api, "POST", a+path, "{}", alice, header, strings.Repeat("x", 129)), 400, "validation_error", header)
	}
	for _, body := range []string{
		`{"name":" ","items":["Шины"]}`, `{"name":"ТО","items":[]}`, `{"name":"ТО","items":[" "]}`,
		`{"name":"ТО","items":["Шины"," шины "]}`,
		fmt.Sprintf(`{"name":"ТО","items":["%s"]}`, strings.Repeat("Я", 121)),
	} {
		requireStatus(t, request(api, "POST", a+"/inspection-templates", body, alice, header, "template"), 400)
	}
	ta := response[domain.InspectionTemplate](t, request(api, "POST", a+"/inspection-templates", template, alice, header, "template"), 201)
	tb := response[domain.InspectionTemplate](t, request(api, "POST", b+"/inspection-templates", template, bob, header, "template"), 201)
	otherPath := fmt.Sprintf("%s/inspection-templates/%d", b, ta.ID)
	requireStatus(t, request(api, "PUT", otherPath, template, bob), 404)
	requireStatus(t, request(api, "DELETE", otherPath, "", bob), 404)
	const report = `{"name":"Проверка","items":["Шины"],"templateId":%d%s}`
	for _, bad := range []string{"", `,"failedIndexes":null`, `,"failedIndexes":[null]`, `,"failedIndexes":[-1]`, `,"failedIndexes":[1]`, `,"failedIndexes":[0,0]`} {
		requireErrorCode(t, request(api, "POST", a+"/inspections", fmt.Sprintf(report, ta.ID, bad), alice, header, "report"), 400, "validation_error", "failedIndexes")
	}
	own := fmt.Sprintf(report, ta.ID, `,"failedIndexes":[0]`)
	requireStatus(t, request(api, "POST", b+"/inspections", own, bob, header, "report"), 404)
	requireStatus(t, request(api, "POST", a+"/inspections", own, alice, header, "report"), 201)
	other := fmt.Sprintf(report, tb.ID, `,"failedIndexes":[]`)
	result := response[domain.Inspection](t, request(api, "POST", b+"/inspections", other, bob, header, "report"), 201)
	history := response[itemsResponse[domain.Inspection]](t, request(api, "GET", b+"/inspections", "", bob), 200).Items
	issues := response[itemsResponse[domain.CarIssue]](t, request(api, "GET", b+"/issues", "", bob), 200).Items
	if !reflect.DeepEqual(history, []domain.Inspection{result}) || len(issues) != 0 {
		t.Fatalf("foreign entries: history=%+v issues=%+v", history, issues)
	}
}
