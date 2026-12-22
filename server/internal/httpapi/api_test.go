package httpapi_test

import (
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

const ownerID = 123456789

type fixture struct {
	db      *store.Store
	handler http.Handler
	close   func()
}

func openGarage(t *testing.T, dir string, config auth.Config, webDist string) fixture {
	t.Helper()
	return openGarageWithConfig(t, config, httpapi.Config{DataDir: dir, WebDistDir: webDist})
}

var (
	garageTargetsMu sync.Mutex
	garageTargets   = map[string]string{}
)

func openGarageWithConfig(t *testing.T, config auth.Config, apiConfig httpapi.Config) fixture {
	t.Helper()
	var db *store.Store
	if apiConfig.DataDir != "" {
		garageTargetsMu.Lock()
		target, exists := garageTargets[apiConfig.DataDir]
		garageTargetsMu.Unlock()
		if exists {
			var err error
			db, err = store.Open(t.Context(), target)
			if err != nil {
				t.Fatal(err)
			}
			return openGarageWithDB(t, db, config, apiConfig)
		}
	}
	db = storetest.Open(t, filepath.Join(apiConfig.DataDir, "checkin.sqlite"))
	if apiConfig.DataDir != "" {
		dir := apiConfig.DataDir
		garageTargetsMu.Lock()
		garageTargets[dir] = db.Target()
		garageTargetsMu.Unlock()
		t.Cleanup(func() {
			garageTargetsMu.Lock()
			delete(garageTargets, dir)
			garageTargetsMu.Unlock()
		})
	}
	return openGarageWithDB(t, db, config, apiConfig)
}

func openSQLiteGarage(t *testing.T, dir string, config auth.Config, webDist string) fixture {
	t.Helper()
	db := storetest.OpenSQLite(t, filepath.Join(dir, "checkin.sqlite"))
	return openGarageWithDB(t, db, config, httpapi.Config{DataDir: dir, WebDistDir: webDist})
}

func reopenGarage(t *testing.T, prev fixture, dir string, config auth.Config, webDist string) fixture {
	t.Helper()
	db, err := store.Open(t.Context(), prev.db.Target())
	if err != nil {
		t.Fatal(err)
	}
	return openGarageWithDB(t, db, config, httpapi.Config{DataDir: dir, WebDistDir: webDist})
}

func openGarageWithDB(t *testing.T, db *store.Store, config auth.Config, apiConfig httpapi.Config) fixture {
	t.Helper()
	identity := auth.New(db, config)
	closeOnce := sync.OnceFunc(func() {
		identity.Close()
		_ = db.Close()
	})
	t.Cleanup(closeOnce)
	return fixture{
		db:      db,
		handler: httpapi.New(db, identity, apiConfig),
		close:   closeOnce,
	}
}

func devConfig() auth.Config {
	return auth.Config{DevBypass: true}
}

func request(handler http.Handler, method, path, body string, cookie *http.Cookie, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		r.Header.Set("Content-Type", "application/json; charset=utf-8")
	}
	if cookie != nil {
		r.AddCookie(cookie)
	}
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	return w
}

func requireStatus(t *testing.T, w *httptest.ResponseRecorder, want int) {
	t.Helper()
	if w.Code != want {
		t.Fatalf("HTTP status %d, want %d: %s", w.Code, want, w.Body.String())
	}
}

func response[T any](t *testing.T, w *httptest.ResponseRecorder, want int) T {
	t.Helper()
	requireStatus(t, w, want)
	if got := w.Header().Get("Content-Type"); got != "application/json; charset=utf-8" {
		t.Fatalf("Content-Type = %q", got)
	}
	var result T
	if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
		t.Fatalf("decode %s: %v", w.Body.String(), err)
	}
	return result
}

func sessionCookie(t *testing.T, w *httptest.ResponseRecorder) *http.Cookie {
	t.Helper()
	cookies := w.Result().Cookies()
	if len(cookies) != 1 || (cookies[0].Name != "checkin_session" && cookies[0].Name != "__Host-checkin_session") {
		t.Fatalf("expected a session cookie, got %v", cookies)
	}
	return cookies[0]
}

func devLogin(t *testing.T, api http.Handler) *http.Cookie {
	t.Helper()
	w := request(api, "POST", "/api/v1/auth/dev-login", "", nil)
	session := response[auth.Session](t, w, http.StatusOK)
	if !session.Authenticated || !session.AuthModes.DevBypass || session.User == nil || session.User.TelegramID != ownerID {
		t.Fatalf("unexpected login response: %+v", session)
	}
	return sessionCookie(t, w)
}

func TestSessionLifecycle(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), auth.Config{}, "")
	for _, path := range []string{
		"/api/v1/cars/1", "/api/v1/cars/1/photo", "/api/v1/cars/1/expenses", "/api/v1/cars/1/odometer", "/api/v1/cars/1/summary",
	} {
		requireStatus(t, request(garage.handler, "GET", path, "", nil), http.StatusUnauthorized)
	}
	health := request(garage.handler, "GET", "/api/v1/health", "", nil)
	requireStatus(t, health, http.StatusOK)
	if got := health.Header().Get("X-Checkin-Garage-Scope"); got != "account" {
		t.Fatalf("garage scope header = %q, want account", got)
	}
	if got := health.Header().Get("X-Checkin-Product-Analytics"); got != "1" {
		t.Fatalf("product analytics capability header = %q, want 1", got)
	}
	requireStatus(t, request(garage.handler, "POST", "/api/v1/auth/dev-login", "", nil), http.StatusNotFound)
	requireStatus(t, request(garage.handler, "GET", "/api/v1/auth/telegram/login", "", nil), http.StatusServiceUnavailable)
	session := response[auth.Session](t, request(garage.handler, "GET", "/api/v1/auth/session", "", nil), http.StatusOK)
	if session.Authenticated || session.User != nil || session.AuthModes != (auth.Modes{}) {
		t.Fatalf("unexpected anonymous session: %+v", session)
	}

	config := devConfig()
	local := devLogin(t, openGarage(t, t.TempDir(), config, "").handler)
	if local.Name != "checkin_session" || local.Secure || local.SameSite != http.SameSiteLaxMode {
		t.Fatalf("unexpected local session cookie attributes: %v", local)
	}
	config.CookieSecure = true
	api := openGarage(t, t.TempDir(), config, "").handler
	cookie := devLogin(t, api)
	if cookie.Name != "__Host-checkin_session" || !cookie.HttpOnly || !cookie.Secure || cookie.SameSite != http.SameSiteNoneMode || cookie.Path != "/" {
		t.Fatalf("unexpected session cookie attributes: %v", cookie)
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
	requireStatus(t, request(api, "POST", "/api/v1/auth/logout", "", cookie, "Origin", "https://another.example"), http.StatusForbidden)
	logout := request(api, "POST", "/api/v1/auth/logout", "", cookie)
	requireStatus(t, logout, http.StatusNoContent)
	if sessionCookie(t, logout).MaxAge >= 0 {
		t.Fatal("logout did not clear the browser cookie")
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusUnauthorized)
}

func TestSessionShopLinks(t *testing.T) {
	t.Parallel()
	const path = "/api/v1/auth/session"
	const app = "https://t.me/checkin_bot/parts"
	const template = "https://affiliate.example/redirect?url={url}"
	for _, tc := range []struct {
		name string
		cfg  httpapi.ShopLinksConfig
		want string
	}{
		{name: "unset"},
		{name: "parts app only", cfg: httpapi.ShopLinksConfig{PartsAppURL: app},
			want: `{"partsAppUrl":"https://t.me/checkin_bot/parts"}`},
		{name: "both configured", cfg: httpapi.ShopLinksConfig{PartsAppURL: app, KolesaDaromCPATemplate: template},
			want: `{"kolesaDaromCpaTemplate":"https://affiliate.example/redirect?url={url}","partsAppUrl":"https://t.me/checkin_bot/parts"}`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			api := openGarageWithConfig(t, devConfig(), httpapi.Config{DataDir: t.TempDir(), ShopLinks: tc.cfg}).handler
			anonymous := response[map[string]json.RawMessage](t, request(api, "GET", path, "", nil), http.StatusOK)
			if got, ok := anonymous["shopLinks"]; ok {
				t.Fatalf("anonymous shopLinks = %s, want omitted", got)
			}
			cookie := devLogin(t, api)
			session := response[map[string]json.RawMessage](t, request(api, "GET", path, "", cookie), http.StatusOK)
			if got := string(session["shopLinks"]); got != tc.want {
				t.Fatalf("authenticated shopLinks = %s, want %s", got, tc.want)
			}
		})
	}
}

type testExpense struct {
	domain.Expense
	Liters *float64 `json:"liters"`
}

type expensesList struct {
	Items []testExpense `json:"items"`
}

type testCar struct {
	domain.Car
	PhotoURL *string `json:"photoUrl"`
}

func requireSummary(t *testing.T, w *httptest.ResponseRecorder, total int64, count, fuelCount int64, liters float64) domain.Summary {
	t.Helper()
	summary := response[domain.Summary](t, w, http.StatusOK)
	if summary.TotalKopecks == nil || summary.TotalKopecks.Cmp(big.NewInt(total)) != 0 ||
		summary.EntryCount != count || summary.FuelCount != fuelCount || summary.TotalLiters != liters {
		t.Fatalf("unexpected summary: %+v", summary)
	}
	return summary
}

const fuelExpense = `{"category":"fuel","amountKopecks":320000,"date":"2026-12-11","liters":48.5,"odometerKm":84200}`

func TestExpenseLifecycleAcrossRestart(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	cookie := devLogin(t, garage.handler)
	api := garage.handler

	manual := response[struct {
		Reading domain.Reading `json:"reading"`
	}](t, request(api, "POST", "/api/v1/cars/1/odometer", `{"odometerKm":83000,"recordedDate":"2026-12-09"}`, cookie), http.StatusCreated)
	if manual.Reading.ExpenseID != nil || manual.Reading.Source != "manual" {
		t.Fatalf("unexpected manual reading: %+v", manual.Reading)
	}
	prev := response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses",
		`{"category":"fuel","amountKopecks":310000,"date":"2026-11-30","liters":46,"odometerKm":83680}`, cookie), http.StatusCreated)
	fuel := response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie), http.StatusCreated)
	if fuel.Amount != 320000 || fuel.Liters == nil || *fuel.Liters != 48.5 || fuel.Source != domain.Manual {
		t.Fatalf("unexpected fuel entry: %+v", fuel)
	}
	expensePath := fmt.Sprintf("/api/v1/cars/1/expenses/%d", fuel.ID)
	requireStatus(t, request(api, "GET", expensePath, "", nil), http.StatusUnauthorized)
	linked := response[testExpense](t, request(api, "GET", expensePath, "", cookie), http.StatusOK)
	if linked.ID != fuel.ID || linked.Amount != fuel.Amount || linked.Liters == nil || *linked.Liters != 48.5 {
		t.Fatalf("unexpected linked expense: %+v", linked)
	}
	expenses := response[expensesList](t, request(api, "GET", "/api/v1/cars/1/expenses?month=2026-12", "", cookie), http.StatusOK)
	if len(expenses.Items) != 1 || expenses.Items[0].ID != fuel.ID {
		t.Fatalf("unexpected December expenses: %+v", expenses.Items)
	}
	summaryPath := "/api/v1/cars/1/summary?month=2026-12"
	summary := requireSummary(t, request(api, "GET", summaryPath, "", cookie), 320000, 1, 1, 48.5)
	if len(summary.ByCategory) != 1 || summary.ByCategory[0].TotalKopecks.Cmp(big.NewInt(320000)) != 0 ||
		summary.ByCategory[0].SharePercent != 100 || strings.Join(summary.AvailableMonths, ",") != "2026-12,2026-11" {
		t.Fatalf("unexpected breakdown: %+v", summary)
	}
	assertCar := func(km int64, date string, price int64, avg *float64) {
		t.Helper()
		car := response[testCar](t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
		if car.OdometerKm != km || car.OdometerUpdatedAt == nil || *car.OdometerUpdatedAt != date ||
			car.FuelStats.LastPricePerLiterKopecks.Cmp(big.NewInt(price)) != 0 {
			t.Fatalf("unexpected odometer or fuel price: %+v", car)
		}
		consumption := car.FuelStats.AvgLitersPer100Km
		if (avg == nil && consumption != nil) || (avg != nil && (consumption == nil || *consumption != *avg)) {
			t.Fatalf("unexpected fuel consumption: %+v", car.FuelStats)
		}
	}
	avg := 9.3
	assertCar(84200, "2026-12-11", 6598, &avg)

	patched := response[testExpense](t, request(api, "PATCH", expensePath, `{"amountKopecks":321001}`, cookie), http.StatusOK)
	if patched.Amount != 321001 || patched.Liters == nil || *patched.Liters != 48.5 || patched.CreatedAt != fuel.CreatedAt {
		t.Fatalf("unexpected patched expense: %+v", patched)
	}

	garage.close()
	garage = openGarage(t, dir, devConfig(), "")
	api = garage.handler
	requireSummary(t, request(api, "GET", summaryPath, "", cookie), 321001, 1, 1, 48.5)
	expenses = response[expensesList](t, request(api, "GET", "/api/v1/cars/1/expenses", "", cookie), http.StatusOK)
	if len(expenses.Items) != 2 || expenses.Items[0].Amount != 321001 || expenses.Items[1].ID != prev.ID {
		t.Fatalf("unexpected expenses after restart: %+v", expenses.Items)
	}

	patched = response[testExpense](t, request(api, "PATCH", expensePath, `{"odometerKm":null,"liters":null}`, cookie), http.StatusOK)
	if patched.OdometerKm != nil || patched.Liters != nil {
		t.Fatalf("nullable patch failed: %+v", patched)
	}
	assertCar(83000, "2026-12-09", 6739, nil)
	response[testExpense](t, request(api, "PATCH", expensePath, `{"odometerKm":84800}`, cookie), http.StatusOK)
	assertCar(84800, "2026-12-11", 6739, nil)
	requireStatus(t, request(api, "DELETE", expensePath, "", cookie), http.StatusNoContent)
	assertCar(83000, "2026-12-09", 6739, nil)
	readings := response[struct {
		Items []domain.Reading `json:"items"`
	}](t, request(api, "GET", "/api/v1/cars/1/odometer", "", cookie), http.StatusOK)
	if len(readings.Items) != 2 || readings.Items[0].Source != "manual" || readings.Items[1].ExpenseID == nil ||
		*readings.Items[1].ExpenseID != prev.ID {
		t.Fatalf("unexpected readings after deletion: %+v", readings.Items)
	}
	requireSummary(t, request(api, "GET", summaryPath, "", cookie), 0, 0, 0, 0)
}

func TestIdempotency(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	const key = "retry-refuel"
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			responses <- request(garage.handler, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie, "Idempotency-Key", key)
		}()
	}
	first, second := <-responses, <-responses
	if first.Code != http.StatusCreated {
		first, second = second, first
	}
	requireStatus(t, first, http.StatusCreated)
	requireStatus(t, second, http.StatusOK)
	if first.Body.String() != second.Body.String() {
		t.Fatalf("duplicate response changed the record: %s vs %s", first.Body.String(), second.Body.String())
	}
	retry := request(garage.handler, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie, "Idempotency-Key", key)
	requireStatus(t, retry, http.StatusOK)
	if retry.Body.String() != first.Body.String() {
		t.Fatalf("retry did not return the original record: %s", retry.Body.String())
	}
	requireStatus(t, request(garage.handler, "POST", "/api/v1/cars/1/expenses", "{}", cookie, "Idempotency-Key", key), http.StatusBadRequest)
	changed := request(garage.handler, "POST", "/api/v1/cars/1/expenses",
		`{"category":"fuel","amountKopecks":320001,"date":"2026-12-11","liters":48.5,"odometerKm":84200}`, cookie, "Idempotency-Key", key)
	requireErrorCode(t, changed, http.StatusBadRequest, "validation_error", "Idempotency-Key")

	expenses := response[expensesList](t, request(garage.handler, "GET", "/api/v1/cars/1/expenses", "", cookie), http.StatusOK)
	if len(expenses.Items) != 1 {
		t.Fatalf("got %d expenses after retry", len(expenses.Items))
	}
	requireSummary(t, request(garage.handler, "GET", "/api/v1/cars/1/summary?month=2026-12", "", cookie), 320000, 1, 1, 48.5)
}

func TestExpenseReceiptFileReplayAndConflict(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	cookie := devLogin(t, api)
	const key = "offline-fuel-with-receipt"
	pdf := []byte("%PDF-1.4\nfuel receipt\n")
	payload := `{"category":"fuel","amountKopecks":250000,"date":"2026-12-10","liters":30,"odometerKm":83000}`
	post := func(body string, file []byte, filename string) *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, "/api/v1/cars/1/expenses", cookie,
			[]struct{ k, v string }{{"payload", body}},
			[]multipartFile{{field: "file", name: filename, content: file}},
			"Idempotency-Key", key)
	}
	first := response[testExpense](t, post(payload, pdf, "receipt.pdf"), http.StatusCreated)
	replay := response[testExpense](t, post(payload, pdf, "receipt.pdf"), http.StatusOK)
	if replay.ID != first.ID || replay.Amount != first.Amount {
		t.Fatalf("replay returned another expense: %+v vs %+v", first, replay)
	}
	requireErrorCode(t, post(`{"category":"fuel","amountKopecks":250001,"date":"2026-12-10","liters":30,"odometerKm":83000}`, pdf, "receipt.pdf"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, post(payload, []byte("%PDF-1.4\nother receipt\n"), "receipt.pdf"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	files, err := filepath.Glob(filepath.Join(dir, "uploads", "users", "*", "cars", "*", "attachments", "*"))
	if err != nil || len(files) != 1 {
		t.Fatalf("staged receipt files = %v, err = %v", files, err)
	}
}

func TestBackup(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	cookie := devLogin(t, garage.handler)
	api := garage.handler
	response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie), http.StatusCreated)
	response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses",
		`{"category":"service","amountKopecks":9007199254740993,"date":"2026-12-10"}`, cookie), http.StatusCreated)
	source := requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-12", "", cookie), 9007199255060993, 2, 1, 48.5)

	// Run the backup on a separate connection while the serving database is open in WAL mode.
	backupSource, err := store.Open(t.Context(), garage.db.Target())
	if err != nil {
		t.Fatal(err)
	}
	defer backupSource.DB.Close()
	out := filepath.Join(t.TempDir(), "garage.sqlite")
	if err = backupSource.Backup(t.Context(), out); err != nil {
		t.Fatal(err)
	}
	if err = backupSource.Backup(t.Context(), out); err == nil {
		t.Fatal("backup overwrote an existing destination")
	}
	restore, err := store.Open(t.Context(), out)
	if err != nil {
		t.Fatal(err)
	}
	defer restore.DB.Close()
	var integrity, journal string
	if err = restore.DB.QueryRowContext(t.Context(), "PRAGMA integrity_check").Scan(&integrity); err != nil || integrity != "ok" {
		t.Fatalf("backup integrity: %q, %v", integrity, err)
	}
	if !garage.db.IsPostgres() {
		if err = garage.db.DB.QueryRowContext(t.Context(), "PRAGMA journal_mode").Scan(&journal); err != nil || journal != "wal" {
			t.Fatalf("source journal: %q, %v", journal, err)
		}
	}
	assertRestoredExpenses(t, garage.db, restore)
	summary, err := restore.ForCar(domain.CarScope{UserID: 1, CarID: 1}).SummaryForPeriod(t.Context(), "2026-12", domain.SummaryMonth)
	if err != nil || summary.TotalKopecks.Cmp(source.TotalKopecks) != 0 || summary.EntryCount != source.EntryCount {
		t.Fatalf("backup summary mismatch: %+v, %v", summary, err)
	}
}

func assertRestoredExpenses(t *testing.T, source, restore *store.Store) {
	t.Helper()
	read := func(s *store.Store) string {
		items, err := s.ForCar(domain.CarScope{UserID: 1, CarID: 1}).Expenses(t.Context(), "")
		if err != nil {
			t.Fatal(err)
		}
		forJSON := make([]testExpense, 0, len(items))
		for _, e := range items {
			forJSON = append(forJSON, testExpense{e, domain.Liters(e.LitersML)})
		}
		data, err := json.Marshal(forJSON)
		if err != nil {
			t.Fatal(err)
		}
		return string(data)
	}
	if original, restored := read(source), read(restore); original != restored {
		t.Fatalf("restored expenses differ: got %s, want %s", restored, original)
	}
}
