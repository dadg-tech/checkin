package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

type bookLinkResponse struct{ Path string }

func TestDossierPreviewBrowserRecovery(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	const preview = "/api/v1/cars/1/service-book/share-preview"
	const browser = "text/html,application/xhtml+xml,*/*;q=0.8"
	expired := request(api, "GET", preview+"?lang=en&hideAmounts=false", "", nil, "Accept", browser)
	requireStatus(t, expired, http.StatusUnauthorized)
	if !strings.HasPrefix(expired.Header().Get("Content-Type"), "text/html") ||
		!strings.Contains(expired.Body.String(), "Sign in to Check-in") ||
		!strings.Contains(expired.Body.String(), `href="/"`) || strings.Contains(expired.Body.String(), "unauthorized") {
		t.Fatal("expired session needs a sign-in page without the API response")
	}
	owner := devLogin(t, api)
	missing := request(api, "GET", "/api/v1/cars/unknown/service-book/share-preview", "", owner, "Accept", browser)
	requireStatus(t, missing, http.StatusNotFound)
	if !strings.Contains(missing.Body.String(), "доступ к машине") || !strings.Contains(missing.Header().Get("Cache-Control"), "no-store") {
		t.Fatal("missing car should show a private, localized recovery page")
	}
	for _, accept := range []string{"*/*", "application/json", "text/html;q=0", "application/json, text/html;q=0.5"} {
		result := request(api, "GET", preview, "", nil, "Accept", accept)
		requireStatus(t, result, http.StatusUnauthorized)
		if !strings.HasPrefix(result.Header().Get("Content-Type"), "application/json") {
			t.Fatalf("unexpected preview response for %q", accept)
		}
	}
	for _, path := range []string{"/api/v1/cars/1/service-book", "/api/v1/elsewhere/service-book/share-preview"} {
		if !strings.Contains(request(api, "GET", path, "", nil, "Accept", browser).Body.String(), "unauthorized") {
			t.Fatal("unrelated APIs must keep their original errors")
		}
	}
	page := request(api, "GET", preview, "", owner, "Accept", browser)
	requireStatus(t, page, http.StatusOK)
	if !strings.Contains(page.Body.String(), "Хроника пока пуста") {
		t.Fatal("authorized preview no longer renders the dossier")
	}
}

func TestPublicDossier(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := devLogin(t, api)
	const car = "/api/v1/cars/1"
	const share = car + "/service-book/share"
	const previewPath = car + "/service-book/share-preview"
	requireStatus(t, request(api, "GET", previewPath, "", nil), 401)
	requireStatus(t, request(api, "GET", previewPath, "", owner), 200)
	links := response[map[string]bool](t, request(api, "GET", car+"/service-book/links", "", owner), 200)
	if links["shareActive"] {
		t.Fatal("preview activated a public share")
	}

	path := response[bookLinkResponse](t, request(api, "POST", share, "", owner), 200).Path
	if !strings.HasPrefix(path, "/v/#") || len(path) != 47 {
		t.Fatalf("unexpected path: %q", path)
	}
	const proxy = "/api/v1/dossier"
	token := strings.TrimPrefix(path, "/v/#")
	fromProxy := func(method string) *httptest.ResponseRecorder {
		return request(api, method, proxy, "", nil, "X-Dossier-Token", token, "X-Forwarded-Proto", "https")
	}
	page := fromProxy("GET")
	requireStatus(t, page, http.StatusOK)
	if !strings.Contains(page.Body.String(), "Хроника пока пуста") || strings.Contains(page.Body.String(), "Верифицированная") {
		t.Fatal("empty book must not claim a verified history")
	}

	_, err := f.db.DB.ExecContext(t.Context(), `
		UPDATE cars SET name='BMW <script>bad()</script>', spec='G20', vin='WBA3B11000A123456', plate='Х777АА77' WHERE id=1;
		INSERT INTO odometer_readings (car_id,recorded_date,odometer_km,source,created_at) VALUES
		    (1,'2022-01-10',24000,'manual','2022-01-10'),
		    (1,'2022-08-30',45000,'manual','2022-10-01'),
		    (1,'2024-05-12',78000,'manual','2024-05-12');
		UPDATE odometer_readings SET mcp_request_key = 'private-dossier-sensor' WHERE odometer_km = 78000;
		INSERT INTO car_telemetry_events (car_id, source, observed_at, odometer_km, dtc_codes, external_id, created_at)
		    VALUES (1,'home_assistant','2024-05-12T13:43:00.000000000Z',78000,'[]','private-dossier-sensor','2024-05-12');
		INSERT INTO service_logs (car_id,kind,title,done_date,created_at,updated_at,amount_kopecks,comment)
		    VALUES (1,'repair','Ремонт Х777АА77','2021-10-01','2024-02-01','2024-02-01',5321901,'private note');`)
	if err != nil {
		t.Fatal(err)
	}
	page = fromProxy("GET")
	requireStatus(t, page, 200)
	for key, value := range map[string]string{
		"Cache-Control": "no-store", "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer",
		"Content-Type": "text/html", "Content-Security-Policy": "frame-ancestors 'none'",
	} {
		if !strings.Contains(page.Header().Get(key), value) {
			t.Errorf("%s missing %s", key, value)
		}
	}
	body := page.Body.String()
	if !strings.Contains(body, "Home Assistant") || strings.Contains(body, "private-dossier-sensor") || strings.Contains(body, "13:43") {
		t.Fatal("dossier must identify a sensor reading without exposing its key or time")
	}
	english := request(api, "GET", proxy, "", nil, "X-Dossier-Token", token, "Accept-Language", "en-GB")
	requireStatus(t, english, http.StatusOK)
	for _, label := range []string{`lang="en"`, "Print / PDF", "Mileage history", "3 odometer readings", "2 years 4 months", "12 May 2024", "78,000 km", "From the owner’s archive", "Ремонт …", "&lt;script&gt;"} {
		if !strings.Contains(english.Body.String(), label) {
			t.Errorf("missing English service book label %q", label)
		}
	}
	preview := request(api, "GET", previewPath+"?hideAmounts=false&lang=en", "", owner, "Accept-Language", "ru")
	requireStatus(t, preview, http.StatusOK)
	if preview.Header().Get("Content-Language") != "en" || !strings.Contains(preview.Body.String(), "53,219.01 ₽") {
		t.Fatal("priced preview did not use its explicit language")
	}
	for _, priced := range []bool{false, true} {
		preview := request(api, "GET", fmt.Sprintf("%s?hideAmounts=%t", previewPath, !priced), "", owner)
		requireStatus(t, preview, 200)
		text := preview.Body.String()
		if strings.Contains(text, domain.FormatRublesRU(5321901)) != priced ||
			strings.Contains(text, "private note") || !strings.Contains(text, "Ручной замер") {
			t.Fatal("dossier preview disagrees with the price choice or exposes private fields")
		}
	}
	for _, want := range []string{
		`property="og:title"`, `property="og:description"`, `property="og:url" content="https://example.com/v/`,
		`property="og:image" content="https://example.com/icons/icon-512.png"`, "Хроника Чек-ин по датам записей",
		"Работы с отметкой о чеке, QR-коде или файле — 0 из 1.",
		"2 г. 4 мес.", "3 замера пробега", "Из архива владельца", "WBA••••••••••3456", "Ремонт …", "&lt;script&gt;", `href="/" rel="noreferrer">Собрано в Чек-ине`,
	} {
		if !strings.Contains(body, want) {
			t.Errorf("missing %q", want)
		}
	}
	for _, private := range []string{"<script>bad", "private note", "Х777АА77", "WBA3B11000A123456", "5321901", domain.FormatRublesRU(5321901), "ZgotmplZ", "/api/"} {
		if strings.Contains(body, private) {
			t.Errorf("unexpected %q in public HTML", private)
		}
	}
	head := fromProxy("HEAD")
	requireStatus(t, head, 200)
	if head.Body.Len() != 0 || len(page.Result().Cookies()) != 0 {
		t.Fatal("unexpected response body or session")
	}
	if strings.Contains(body, token) {
		t.Fatal("dossier embeds its secret")
	}
	requireStatus(t, fromProxy("POST"), 405)
	requireStatus(t, request(api, "GET", proxy+"?token="+token, "", owner), 404)
	requireStatus(t, request(api, "GET", proxy, "", nil, "Authorization", "Basic "+token), 404)
	requireStatus(t, request(api, "GET", "/v/unknown", "", nil, "Authorization", "Bearer "+token), 404)
	hiddenToken := token
	token = strings.TrimPrefix(response[bookLinkResponse](t, request(api, "POST", share, `{"hideAmounts":false}`, owner), 200).Path, "/v/#")
	requireStatus(t, request(api, "GET", proxy, "", nil, "X-Dossier-Token", hiddenToken), 404)
	requireStatus(t, request(api, "GET", proxy, "", nil, "X-Dossier-Token", strings.TrimPrefix(token, "priced_")), 404)
	page = fromProxy("GET")
	requireStatus(t, page, 200)
	if body := page.Body.String(); !strings.Contains(body, domain.FormatRublesRU(5321901)) || strings.Contains(body, "private note") {
		t.Fatal("priced link must show only the recorded work amount")
	}
	pricedToken := token
	token = strings.TrimPrefix(response[bookLinkResponse](t, request(api, "POST", share, `{"hideAmounts":true}`, owner), 200).Path, "/v/#")
	requireStatus(t, request(api, "GET", proxy, "", nil, "X-Dossier-Token", pricedToken), 404)
	requireStatus(t, request(api, "GET", proxy, "", nil, "X-Dossier-Token", "priced_"+token), 404)
	page = fromProxy("GET")
	requireStatus(t, page, 200)
	if strings.Contains(page.Body.String(), domain.FormatRublesRU(5321901)) {
		t.Fatal("new hidden link exposed the work amount")
	}
	requireStatus(t, request(api, "DELETE", share, "", owner), 204)
	requireStatus(t, fromProxy("GET"), 404)
	for _, token := range []string{"/v/" + token, "/v/unknown"} {
		w := request(api, "GET", token, "", owner)
		requireStatus(t, w, 404)
		if strings.Contains(w.Body.String(), "BMW") || !strings.Contains(w.Header().Get("Cache-Control"), "no-store") {
			t.Fatal("unavailable dossier exposed data or allowed storage")
		}
	}
}

func TestBookLinkAccess(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner := loginAs(t, api, 100)
	member := loginAs(t, api, 101)
	stranger := loginAs(t, api, 102)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, f, carID, 100, 101)
	car := carPath(carID)
	book := car + "/service-book"
	requireStatus(t, request(api, "GET", book, "", member), 200)
	for _, op := range []struct{ method, path string }{
		{"GET", "/links"}, {"GET", "/share-preview"}, {"POST", "/share"}, {"POST", "/transfer"}, {"DELETE", "/share"}, {"DELETE", "/transfer"},
	} {
		requireStatus(t, request(api, op.method, book+op.path, "", nil), 401)
		requireStatus(t, request(api, op.method, book+op.path, "", member), 403)
		requireStatus(t, request(api, op.method, book+op.path, "", stranger), 404)
	}
	requireErrorCode(t, request(api, "POST", book+"/transfer", "", owner), 409, "history_empty", "")
	requireStatus(t, request(api, "PUT", car+"/onboarding", `{"name":"BMW","odometerKm":54000}`, owner), 204)
	path := response[bookLinkResponse](t, request(api, "POST", book+"/share", "", owner), 200).Path
	transfer := response[bookLinkResponse](t, request(api, "POST", book+"/transfer", "", owner), 201).Path
	token := strings.TrimPrefix(transfer, "/#transfer=")
	links := response[map[string]any](t, request(api, "GET", book+"/links", "", owner), 200)
	assertExactKeys(t, links, "shareActive", "transferActive", "transferLegacy")
	if links["shareActive"] != true || links["transferActive"] != true || links["transferLegacy"] != true {
		t.Fatal("both links must be active")
	}
	payload := fmt.Sprintf(`{"token":%q}`, token)
	const preview = "/api/v1/history-transfers/preview"
	const accept = "/api/v1/history-transfers/accept"
	data := response[map[string]any](t, request(api, "POST", preview, payload, nil), 200)
	assertExactKeys(t, data, "name")
	if data["name"] != "BMW" {
		t.Fatalf("wrong transfer preview: %v", data)
	}
	requireStatus(t, request(api, "GET", "/v/#"+token, "", nil), 404)
	requireStatus(t, request(api, "POST", accept, fmt.Sprintf(`{"token":%q}`, strings.TrimPrefix(path, "/v/#")), stranger), 404)
	requireErrorCode(t, request(api, "POST", accept, payload, owner), 403, "own_transfer", "")
	ownerID := memberID(t, f.db, 100)
	if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = ?", ownerID); err != nil {
		t.Fatal(err)
	}
	if user, err := f.db.User(t.Context(), ownerID); err != nil || user.Access.Status != domain.AccessReadOnly {
		t.Fatalf("expected read-only owner, got %v (%v)", user.Access, err)
	}
	for _, link := range []string{"/share", "/transfer"} {
		requireStatus(t, request(api, "POST", book+link, "", owner), 403)
		requireStatus(t, request(api, "DELETE", book+link, "", owner), 204)
	}
	requireStatus(t, request(api, "GET", "/api/v1/dossier", "", nil, "X-Dossier-Token", strings.TrimPrefix(path, "/v/#")), 404)
	requireStatus(t, request(api, "POST", preview, payload, nil), 404)
	requireStatus(t, request(api, "POST", accept, payload, stranger), 404)
}
