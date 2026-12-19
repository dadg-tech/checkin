package httpapi_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const calendarFeedPath = "/api/v1/calendar/feed"

type calendarFeedStateView struct {
	Active    bool                      `json:"active"`
	CarID     *int64                    `json:"carId"`
	Filters   store.CalendarFeedFilters `json:"filters"`
	CreatedAt *string                   `json:"createdAt"`
	UpdatedAt *string                   `json:"updatedAt"`
}

type calendarFeedResponseView struct {
	calendarFeedStateView
	Path string `json:"path"`
}

func defaultCalendarFilters() store.CalendarFeedFilters {
	return store.CalendarFeedFilters{
		IncludeMaintenance: true,
		IncludeInsurance:   true,
		IncludeWarranties:  true,
		IncludeTires:       true,
		IncludeTax:         true,
	}
}

func seedCalendarMaintenance(t *testing.T, f fixture, carID domain.CarID, title, due string) {
	t.Helper()
	if _, err := f.db.DB.ExecContext(t.Context(), `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before,
			expected_amount_kopecks, created_at, updated_at
		) VALUES (?, 'service', ?, 'секретная заметка', ?, 10, 1000, 987654,
			'2026-02-01T00:00:00Z', '2026-03-01T10:00:00Z')`, carID, title, due); err != nil {
		t.Fatal(err)
	}
}

func calendarTokenFromPath(t *testing.T, path string) string {
	t.Helper()
	if !strings.HasPrefix(path, "/cal/") || !strings.HasSuffix(path, ".ics") {
		t.Fatalf("unexpected calendar path %q", path)
	}
	token := strings.TrimSuffix(strings.TrimPrefix(path, "/cal/"), ".ics")
	if len(token) != 43 {
		t.Fatalf("token length = %d in %q", len(token), path)
	}
	return token
}

func assertCalendarFeedHeaders(t *testing.T, w *http.Response) string {
	t.Helper()
	if w.StatusCode != http.StatusOK {
		t.Fatalf("public feed status = %d", w.StatusCode)
	}
	headers := map[string]string{
		"Content-Type":        "text/calendar; charset=utf-8",
		"Content-Disposition": `inline; filename="checkin-garage.ics"`,
		"Cache-Control":       "private, no-store",
		"Referrer-Policy":     "no-referrer",
		"X-Robots-Tag":        "noindex, nofollow, noarchive",
	}
	for name, want := range headers {
		if got := w.Header.Get(name); got != want {
			t.Fatalf("%s = %q, want %q", name, got, want)
		}
	}
	etag := w.Header.Get("ETag")
	if len(etag) != 34 || etag[0] != '"' || etag[33] != '"' {
		t.Fatalf("ETag = %q", etag)
	}
	for _, c := range etag[1:33] {
		if !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f') {
			t.Fatalf("ETag is not 32 lowercase hex chars: %q", etag)
		}
	}
	if len(w.Cookies()) != 0 {
		t.Fatalf("public feed set cookies: %v", w.Cookies())
	}
	return etag
}

func TestCalendarFeedLifecycleAndPublicICS(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, other := loginAs(t, api, 101), loginAs(t, api, 202)
	carID := listCars(t, api, owner)[0].ID
	otherCarID := listCars(t, api, other)[0].ID
	seedCalendarMaintenance(t, f, carID, "Замена масла", "2026-04-20")
	seedCalendarMaintenance(t, f, otherCarID, "Чужая машина", "2026-07-01")

	for _, method := range []string{"GET", "POST", "PATCH", "DELETE"} {
		requireStatus(t, request(api, method, calendarFeedPath, `{}`, nil), http.StatusUnauthorized)
	}
	for _, method := range []string{"POST", "PATCH", "DELETE"} {
		requireStatus(t, request(api, method, calendarFeedPath, `{}`, owner, "Origin", "https://evil.example"), http.StatusForbidden)
	}

	initial := response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", owner), http.StatusOK)
	if initial.Active || initial.CarID != nil || initial.CreatedAt != nil || initial.UpdatedAt != nil ||
		initial.Filters != defaultCalendarFilters() {
		t.Fatalf("initial state = %+v", initial)
	}
	initialJSON := response[map[string]any](t, request(api, "GET", calendarFeedPath, "", owner), http.StatusOK)
	assertExactKeys(t, initialJSON, "active", "carId", "filters", "createdAt", "updatedAt")

	for _, bad := range []string{
		`null`, `[]`, `{"unknown":true}`, `{"carId":"x"}`, `{"filters":{"includeTires":"no"}}`,
		`{"filters":null}`, `{"carId":null} {}`,
	} {
		w := request(api, "POST", calendarFeedPath, bad, owner)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("POST %s returned %d: %s", bad, w.Code, w.Body.String())
		}
	}
	requireErrorCode(t, request(api, "POST", calendarFeedPath, `{"carId":`+itoa64(int64(otherCarID))+`}`, owner), 403, "forbidden", "")
	requireErrorCode(t, request(api, "POST", calendarFeedPath, `{"carId":`+itoa64(int64(carID))+`}`, other), 403, "forbidden", "")
	requireErrorCode(t, request(api, "POST", calendarFeedPath, `{"carId":999999}`, owner), 404, "not_found", "")

	created := response[calendarFeedResponseView](t, request(api, "POST", calendarFeedPath,
		`{"carId":`+itoa64(int64(carID))+`,"filters":{"includeMaintenance":true,"includeInsurance":true,"includeWarranties":true,"includeTires":true,"includeTax":true}}`, owner),
		http.StatusOK)
	if !created.Active || created.CarID == nil || *created.CarID != int64(carID) ||
		created.Filters != defaultCalendarFilters() || created.CreatedAt == nil || created.UpdatedAt == nil ||
		!strings.HasPrefix(created.Path, "/cal/") || !strings.HasSuffix(created.Path, ".ics") {
		t.Fatalf("created response = %+v", created)
	}
	firstPath := created.Path
	firstToken := calendarTokenFromPath(t, firstPath)
	state := response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", owner), http.StatusOK)
	if !state.Active || state.CarID == nil || *state.CarID != int64(carID) || state.Filters != defaultCalendarFilters() {
		t.Fatalf("state after create = %+v", state)
	}

	public := func(method, path string, headers ...string) *http.Response {
		return request(api, method, path, "", nil, headers...).Result()
	}
	get := public("GET", firstPath)
	etag := assertCalendarFeedHeaders(t, get)
	body := recorderBody(t, get)
	if !strings.Contains(body, "BEGIN:VCALENDAR\r\n") || !strings.Contains(body, "SUMMARY:ТО: Замена масла · ") ||
		!strings.Contains(body, "SUMMARY:Транспортный налог за ") ||
		strings.Contains(body, "секретная заметка") || strings.Contains(body, "987654") || strings.Contains(body, "Чужая машина") {
		t.Fatalf("unexpected public calendar:\n%s", body)
	}
	foundTaxEventWithAlerts := false
	for _, block := range strings.Split(body, "BEGIN:VEVENT\r\n")[1:] {
		if strings.Contains(block, "SUMMARY:Транспортный налог за ") &&
			strings.Contains(block, "TRIGGER:-P7D\r\n") &&
			strings.Contains(block, "TRIGGER:-P1D\r\n") {
			foundTaxEventWithAlerts = true
			break
		}
	}
	if !foundTaxEventWithAlerts {
		t.Fatalf("tax VEVENT missing 7d and 1d VALARM triggers:\n%s", body)
	}
	if strings.Count(body, "\n") != strings.Count(body, "\r\n") {
		t.Fatal("calendar contains bare LF")
	}

	head := public("HEAD", firstPath)
	headETag := assertCalendarFeedHeaders(t, head)
	if headETag != etag || recorderBody(t, head) != "" {
		t.Fatalf("HEAD mismatch: etag=%q body=%q", headETag, recorderBody(t, head))
	}
	notModified := public("GET", firstPath, "If-None-Match", etag)
	if notModified.StatusCode != http.StatusNotModified || notModified.Header.Get("ETag") != etag ||
		recorderBody(t, notModified) != "" {
		t.Fatalf("If-None-Match response: %d %q", notModified.StatusCode, recorderBody(t, notModified))
	}
	if status := public("GET", firstPath, "If-None-Match", `"other"`).StatusCode; status != http.StatusOK {
		t.Fatalf("stale ETag status = %d", status)
	}
	if status := public("GET", firstPath, "If-None-Match", `W/`+etag).StatusCode; status != http.StatusNotModified {
		t.Fatalf("weak ETag status = %d", status)
	}
	multiReq := httptest.NewRequest("GET", firstPath, nil)
	multiReq.Header.Add("If-None-Match", `"other"`)
	multiReq.Header.Add("If-None-Match", etag)
	multiRec := httptest.NewRecorder()
	api.ServeHTTP(multiRec, multiReq)
	if multiRec.Result().StatusCode != http.StatusNotModified {
		t.Fatalf("repeated If-None-Match status = %d, want 304", multiRec.Result().StatusCode)
	}

	for _, bad := range []string{
		"/cal/" + firstToken,
		"/cal/short.ics",
		"/cal/" + strings.Repeat("x", 43) + ".ics",
		"/cal/" + firstToken + "-bad.ics",
		"/cal/" + firstToken + ".ics/extra",
	} {
		if status := public("GET", bad).StatusCode; status != http.StatusNotFound {
			t.Fatalf("GET %s = %d, want 404", bad, status)
		}
	}

	// Populate a winter tire set so tire reminders are emitted for this car.
	if _, err := f.db.DB.ExecContext(t.Context(), `
		UPDATE tire_sets SET model = 'Michelin X-Ice' WHERE car_id = ? AND season = 'winter'`, carID); err != nil {
		t.Fatal(err)
	}
	get1 := public("GET", firstPath)
	etag1 := assertCalendarFeedHeaders(t, get1)
	if !strings.Contains(recorderBody(t, get1), "Переобувка") {
		t.Fatal("populated tire set did not emit tire reminders")
	}

	requireStatus(t, request(api, "PATCH", calendarFeedPath, `{"filters":{"includeTires":false}}`, other), http.StatusNotFound)
	requireStatus(t, request(api, "PATCH", calendarFeedPath, `{"nope":true}`, owner), http.StatusBadRequest)
	requireErrorCode(t, request(api, "PATCH", calendarFeedPath, `{"carId":`+itoa64(int64(otherCarID))+`}`, owner), 403, "forbidden", "")
	patched := response[calendarFeedStateView](t, request(api, "PATCH", calendarFeedPath, `{"filters":{"includeTires":false,"includeTax":false}}`, owner), http.StatusOK)
	if !patched.Active || patched.CarID == nil || *patched.CarID != int64(carID) ||
		patched.Filters != (store.CalendarFeedFilters{IncludeMaintenance: true, IncludeInsurance: true, IncludeWarranties: true}) ||
		patched.CreatedAt == nil || patched.UpdatedAt == nil || *patched.CreatedAt != *state.CreatedAt {
		t.Fatalf("patched state = %+v", patched)
	}
	get2 := public("GET", firstPath)
	etag2 := assertCalendarFeedHeaders(t, get2)
	body2 := recorderBody(t, get2)
	if etag2 == etag1 {
		t.Fatal("filter change did not change ETag")
	}
	if strings.Contains(body2, "Переобувка") {
		t.Fatal("tire reminders remained after disabling tires")
	}
	if strings.Contains(body2, "Транспортный налог") {
		t.Fatal("tax deadlines remained after disabling tax")
	}
	// The token is preserved by PATCH.
	if response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", owner), http.StatusOK).Filters.IncludeTires {
		t.Fatal("GET did not reflect patched filters")
	}

	cleared := response[calendarFeedStateView](t, request(api, "PATCH", calendarFeedPath,
		`{"carId":null,"filters":{"includeMaintenance":false,"includeInsurance":false,"includeWarranties":false}}`, owner), http.StatusOK)
	if cleared.CarID != nil || cleared.Filters != (store.CalendarFeedFilters{}) {
		t.Fatalf("cleared state = %+v", cleared)
	}
	empty := public("GET", firstPath)
	_ = assertCalendarFeedHeaders(t, empty)
	if strings.Contains(recorderBody(t, empty), "BEGIN:VEVENT") {
		t.Fatal("all-disabled feed rendered events")
	}

	requireStatus(t, request(api, "POST", calendarFeedPath, `{"unknown":1}`, owner), http.StatusBadRequest)
	rotated := response[calendarFeedResponseView](t, request(api, "POST", calendarFeedPath,
		`{"filters":{"includeMaintenance":true,"includeInsurance":false,"includeWarranties":false,"includeTires":false},"includeTax":true}`, owner), http.StatusOK)
	if !rotated.Filters.IncludeTax {
		t.Fatal("POST did not re-enable the tax filter")
	}
	if rotated.Path == firstPath {
		t.Fatal("rotation reused the old token")
	}
	calendarTokenFromPath(t, rotated.Path)
	if status := public("GET", firstPath).StatusCode; status != http.StatusNotFound {
		t.Fatalf("old token status after rotate = %d", status)
	}
	rotatedGet := public("GET", rotated.Path)
	_ = assertCalendarFeedHeaders(t, rotatedGet)
	if body := recorderBody(t, rotatedGet); !strings.Contains(body, "Замена масла") || !strings.Contains(body, "Транспортный налог") || strings.Contains(body, "Переобувка") {
		t.Fatalf("rotated calendar body unexpected:\n%s", body)
	}
	// Another account has its own feed and never sees the owner's records.
	otherState := response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", other), http.StatusOK)
	if otherState.Active {
		t.Fatalf("other account inherited feed state: %+v", otherState)
	}
	otherCreated := response[calendarFeedResponseView](t, request(api, "POST", calendarFeedPath, `{}`, other), http.StatusOK)
	if !otherCreated.Active || otherCreated.Path == rotated.Path {
		t.Fatalf("other feed = %+v", otherCreated)
	}
	otherGet := public("GET", otherCreated.Path)
	_ = assertCalendarFeedHeaders(t, otherGet)
	otherBody := recorderBody(t, otherGet)
	if !strings.Contains(otherBody, "Чужая машина") || strings.Contains(otherBody, "Замена масла") {
		t.Fatalf("other account feed leaked or missed data:\n%s", otherBody)
	}

	requireStatus(t, request(api, "DELETE", calendarFeedPath, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", calendarFeedPath, "", owner), http.StatusNoContent)
	revoked := response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", owner), http.StatusOK)
	if revoked.Active || revoked.CarID != nil || revoked.CreatedAt != nil || revoked.UpdatedAt != nil ||
		revoked.Filters != defaultCalendarFilters() {
		t.Fatalf("revoked state = %+v", revoked)
	}
	if status := public("GET", rotated.Path).StatusCode; status != http.StatusNotFound {
		t.Fatalf("revoked token status = %d", status)
	}
	requireErrorCode(t, request(api, "PATCH", calendarFeedPath, `{"filters":{"includeTires":true}}`, owner), 404, "not_found", "")
	// The other account remains active.
	if status := public("GET", otherCreated.Path).StatusCode; status != http.StatusOK {
		t.Fatalf("other account feed revoked with owner: %d", status)
	}
}

func TestCalendarFeedPublicRateLimit(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	created := response[calendarFeedResponseView](t, request(api, "POST", calendarFeedPath, `{}`, owner), http.StatusOK)
	path := created.Path
	for i := 0; i < 60; i++ {
		w := request(api, "GET", path, "", nil)
		if w.Code != http.StatusOK {
			t.Fatalf("request %d status = %d: %s", i+1, w.Code, w.Body.String())
		}
	}
	limited := request(api, "GET", path, "", nil)
	requireStatus(t, limited, http.StatusTooManyRequests)
	if got := limited.Header().Get("Retry-After"); got != "60" {
		t.Fatalf("Retry-After = %q", got)
	}
	requireErrorCode(t, limited, http.StatusTooManyRequests, "rate_limited", "")
}

func TestCalendarFeedReadOnlyCanRevoke(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	created := response[calendarFeedResponseView](t, request(api, "POST", calendarFeedPath, `{}`, cookie), http.StatusOK)
	if !created.Active {
		t.Fatalf("feed not active: %+v", created)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", calendarFeedPath, "", cookie), http.StatusOK)
	requireStatus(t, request(api, "GET", created.Path, "", nil), http.StatusOK)
	requireErrorCode(t, request(api, "POST", calendarFeedPath, `{}`, cookie), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "PATCH", calendarFeedPath, `{"filters":{"includeTires":false}}`, cookie), 403, "READ_ONLY", "")
	requireStatus(t, request(api, "DELETE", calendarFeedPath, "", cookie), http.StatusNoContent)
	if status := request(api, "GET", created.Path, "", nil).Code; status != http.StatusNotFound {
		t.Fatalf("public feed after read-only revoke = %d", status)
	}
	revoked := response[calendarFeedStateView](t, request(api, "GET", calendarFeedPath, "", cookie), http.StatusOK)
	if revoked.Active {
		t.Fatalf("read-only revoke left feed active: %+v", revoked)
	}
}

func recorderBody(t *testing.T, w *http.Response) string {
	t.Helper()
	if w.Body == nil {
		return ""
	}
	defer w.Body.Close()
	data, err := io.ReadAll(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func itoa64(n int64) string {
	if n == 0 {
		return "0"
	}
	var buf [24]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	return string(buf[i:])
}
