package httpapi_test

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/storetest"
	"checkin/server/internal/httpapi"
)

const csvPath = "/api/v1/cars/1/expenses/csv/"

func csvFixture(t *testing.T, name string) string {
	t.Helper()
	data, err := os.ReadFile("testdata/csv/" + name + ".csv")
	if err != nil {
		t.Fatal(err)
	}
	return string(data)
}

func previewCSV(t *testing.T, api http.Handler, cookie *http.Cookie, body string) domain.CSVPreview {
	t.Helper()
	w := request(api, "POST", csvPath+"preview", body, cookie, "Content-Type", "text/csv")
	if w.Header().Get("Cache-Control") != "no-store" {
		t.Fatal("cacheable preview")
	}
	return response[domain.CSVPreview](t, w, 200)
}

func confirmCSV(t *testing.T, api http.Handler, cookie *http.Cookie, body string, c domain.CSVConfirmation) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(c)
	if err != nil {
		t.Fatal(err)
	}
	return multipartRequest(t, api, csvPath+"confirm", cookie, "file", "history.csv", []byte(body), map[string]string{"confirmation": string(data)})
}

func TestCSVExportNeutralizesCommentsAndRoundTrips(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	controlComment := "заметка\r\nсо строкой\x00"
	if garage.db.IsPostgres() {
		// PostgreSQL UTF-8 TEXT rejects NUL bytes; keep the CR/LF escaping case.
		controlComment = "заметка\r\nсо строкой"
	}
	comments := []struct {
		comment string
		escaped bool
	}{
		{"=1+2", true},
		{" +350", true},
		{"-обычная заметка", true},
		{"@водитель", true},
		{"\tзаметка", true},
		{"\r\n=1+2", true},
		{"\u00a0\u200b＝1+2", true},
		{controlComment, true},
		{"'' =1+2", true},
		{"text: =1+2", false},
		{"  заметка, «сервис»; \"АБВ\"\nпуть\\r  ", false},
		{strings.Repeat("=", 500), true},
	}
	for i, tc := range comments {
		body, err := json.Marshal(map[string]any{
			"date": fmt.Sprintf("2026-03-%02d", i+1), "category": "other", "amountKopecks": 100, "comment": tc.comment,
			"subcategory": "=1+2", "externalTransactionId": fmt.Sprintf("+id%d", i),
		})
		if err != nil {
			t.Fatal(err)
		}
		requireStatus(t, request(api, "POST", "/api/v1/cars/1/expenses", string(body), cookie, "Idempotency-Key", fmt.Sprintf("00000000-0000-4000-8000-%012d", i)), http.StatusCreated)
	}
	export := request(api, "GET", csvPath+"export?month=2026-03", "", cookie)
	requireStatus(t, export, http.StatusOK)
	rows, err := csv.NewReader(strings.NewReader(export.Body.String())).ReadAll()
	if err != nil || len(rows) != len(comments)+1 {
		t.Fatalf("export rows: got %d, err %v", len(rows), err)
	}
	for i, row := range rows[1:] {
		want := comments[len(comments)-i-1]
		if !strings.HasPrefix(row[12], "text: =") || !strings.HasPrefix(row[13], "text: +") {
			t.Fatal("unescaped spreadsheet values")
		}
		if want.escaped && !strings.HasPrefix(row[5], "text: ") {
			t.Errorf("comment was not escaped: %q", row[5])
		}
		if !want.escaped && row[5] != want.comment {
			t.Errorf("ordinary exported comment: got %q, want %q", row[5], want.comment)
		}
	}
	legacy, issues, err := httpapi.ParseExpensesCSV(export.Body.Bytes())
	if err != nil || len(issues) != 0 || len(legacy) != len(comments) {
		t.Fatalf("legacy round-trip: got %d rows, err %v, issues %+v", len(legacy), err, issues)
	}
	for i, expense := range legacy {
		if expense.Subcategory != "=1+2" || expense.ExternalTransactionID == nil || *expense.ExternalTransactionID != fmt.Sprintf("+id%d", len(comments)-i-1) {
			t.Fatalf("details round-trip: %+v", expense)
		}
		if want := comments[len(comments)-i-1].comment; expense.Comment != want {
			t.Errorf("reimported comment: got %q, want %q", expense.Comment, want)
		}
	}
	preview := previewCSV(t, api, cookie, export.Body.String())
	if preview.Duplicates != len(comments) || preview.Invalid != 0 {
		t.Fatalf("reviewed round-trip: %+v", preview)
	}
	imported := response[domain.CSVImportResult](t, request(api, "POST", csvPath+"import", export.Body.String(), cookie, "Content-Type", "text/csv"), 200)
	if imported.Skipped != len(comments) || imported.Imported != 0 {
		t.Fatalf("legacy reimport: %+v", imported)
	}

	otherCookie := loginAs(t, api, 8201)
	otherPath := fmt.Sprintf("/api/v1/cars/%d/expenses/csv/", listCars(t, api, otherCookie)[0].ID)
	otherPreview := response[domain.CSVPreview](t, request(api, "POST", otherPath+"preview", export.Body.String(), otherCookie, "Content-Type", "text/csv"), 200)
	choice, err := json.Marshal(domain.CSVConfirmation{Token: otherPreview.Token, Decisions: map[int]string{}})
	if err != nil {
		t.Fatal(err)
	}
	confirm := multipartRequest(t, api, otherPath+"confirm", otherCookie, "file", "history.csv", export.Body.Bytes(), map[string]string{"confirmation": string(choice)})
	if report := response[domain.CSVReport](t, confirm, 200); report.Imported != len(comments) || report.Skipped != 0 {
		t.Fatalf("reviewed import into another garage: %+v", report)
	}
	reexport := request(api, "GET", otherPath+"export?month=2026-03", "", otherCookie)
	requireStatus(t, reexport, 200)
	if reexport.Body.String() != export.Body.String() {
		t.Errorf("export changed after reviewed import: %s", reexport.Body.String())
	}
}

func TestCSVImportPreservesExternalText(t *testing.T) {
	t.Parallel()
	const external = "date,category,amount_rub,comment\n2026-03-01,other,1,'=1+2\n2026-03-02,other,1,text: =1+2\n"
	legacy, issues, err := httpapi.ParseExpensesCSV([]byte(external))
	if err != nil || len(issues) != 0 || len(legacy) != 2 || legacy[0].Comment != "'=1+2" || legacy[1].Comment != "text: =1+2" {
		t.Fatalf("legacy external CSV: %+v, %+v, %v", legacy, issues, err)
	}
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	preview := previewCSV(t, api, devLogin(t, api), external)
	if preview.Ready != 2 || len(preview.Rows) != 2 || preview.Rows[0].Values == nil || preview.Rows[0].Values.Comment != "'=1+2" ||
		preview.Rows[1].Values == nil || preview.Rows[1].Values.Comment != "text: =1+2" {
		t.Fatalf("reviewed external CSV: %+v", preview)
	}
}

func TestCSVSamplePreviewAndConcurrentReplay(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	cookie := devLogin(t, api)
	sample := request(api, "GET", "/api/v1/expenses/csv/example", "", nil)
	requireStatus(t, sample, 200)
	if value := sample.Header().Get("Content-Disposition"); value != `attachment; filename="checkin-expenses-example.csv"` {
		t.Fatalf("download header: %q", value)
	}
	if value := sample.Header().Get("Content-Type"); value != "text/csv; charset=utf-8" {
		t.Fatalf("CSV content type: %q", value)
	}
	raw := sample.Body.String()
	legacy, issues, err := httpapi.ParseExpensesCSV([]byte(raw))
	if err != nil || len(issues) != 0 || len(legacy) != 3 {
		t.Fatalf("sample: %v %+v", err, issues)
	}
	p := previewCSV(t, api, cookie, raw)
	if p.CarID != 1 || p.Total != 3 || p.Ready != 3 || p.TotalKopecks != 384050 || p.From != "2026-03-03" || p.To != "2026-03-15" || p.NeedsUnits || len(p.Rows) != 3 {
		t.Fatalf("preview: %+v", p)
	}
	if v := p.Rows[1].Values; v == nil || v.LitersML != 40250 || v.OdometerKm != 84720 || !v.IsFullTank || v.MissedPrevious || v.Category != "fuel" {
		t.Fatalf("fuel: %+v", v)
	}
	if again := previewCSV(t, api, cookie, csvFixture(t, "valid")); again.TotalKopecks != p.TotalKopecks || again.Ready != 3 {
		t.Fatalf("other delimiter: %+v", again)
	}
	for _, table := range []string{"expenses", "odometer_readings", "csv_imports", "bank_months"} {
		var n int
		if err := f.db.DB.QueryRow("SELECT count(*) FROM " + table).Scan(&n); err != nil || n != 0 {
			t.Fatalf("preview wrote %s: %d %v", table, n, err)
		}
	}
	choice := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() { responses <- confirmCSV(t, api, cookie, raw, choice) }()
	}
	first, second := response[domain.CSVReport](t, <-responses, 200), response[domain.CSVReport](t, <-responses, 200)
	if first.Replayed == second.Replayed || first.Imported != p.Ready || first.TotalKopecks != p.TotalKopecks || first.LastMonth != "2026-03" {
		t.Fatalf("commit and retry: %+v %+v", first, second)
	}
	first.Replayed = second.Replayed
	if first != second {
		t.Fatalf("retry changed receipt: %+v %+v", first, second)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-03", "", cookie), 384050, 3, 1, 40.25)
	var readings int
	if err := f.db.DB.QueryRow(`SELECT count(*) FROM odometer_readings o JOIN expenses e ON e.id=o.expense_id AND e.car_id=o.car_id
		WHERE e.created_by_user_id = o.created_by_user_id AND e.created_by_user_id = ? AND o.odometer_km=84720`, memberID(t, f.db, ownerID)).Scan(&readings); err != nil || readings != 1 {
		t.Fatalf("odometer author/link: %d %v", readings, err)
	}
	if again := previewCSV(t, api, cookie, csvFixture(t, "valid")); again.Duplicates != 3 || again.Ready != 0 || again.TotalKopecks != 0 {
		t.Fatalf("reimport: %+v", again)
	}
	cross := previewCSV(t, api, cookie, csvFixture(t, "duplicates"))
	if cross.Duplicates != 2 || cross.Possible != 1 || cross.Rows[2].MatchRow != 0 || cross.Rows[2].Match.Comment != "Парковка у вокзала" || cross.Ready != 1 {
		t.Fatalf("journal matches: %+v", cross)
	}
}

func TestCSVPreviewErrorsAndLimits(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	for _, body := range []string{csvFixture(t, "empty"), csvFixture(t, "too-wide"), "date,category,amount_rub\n", "bad\xff", "date,category,amount_rub\n" + strings.Repeat("2026-01-01,wash,100\n", 10001)} {
		requireErrorCode(t, request(api, "POST", csvPath+"preview", body, cookie), 400, "invalid_csv", "file")
	}
	requireErrorCode(t, request(api, "POST", csvPath+"preview", strings.Repeat("x", 5<<20+1), cookie), 413, "csv_too_large", "file")
	for _, body := range []string{csvFixture(t, "unknown"), "date,category,amount_rub,amount\n2026-01-01,wash,123,456", "date,category,amount_rub,Odo (mi),Fuel (us gallons)\n2026-01-01,fuel,500,40,5"} {
		p := previewCSV(t, api, cookie, body)
		if len(p.HeaderErrors) == 0 || p.Token != "" || p.Ready != 0 || len(p.Columns) == 0 {
			t.Fatalf("unsafe header: %+v", p)
		}
	}
	p := previewCSV(t, api, cookie, csvFixture(t, "units"))
	if p.Invalid != 3 || p.Ready != 1 || p.Rows[0].Error.Field != "Валюта" || p.Rows[1].Error.Field != "Пробег" || p.Rows[2].Error.Field != "Объём" {
		t.Fatalf("units: %+v", p)
	}
	aliases := strings.NewReplacer("currency", "CurrencyCode", "DistUnit", "DistanceUnit", "FuelUnit", "VolumeUnit")
	if alt := previewCSV(t, api, cookie, aliases.Replace(csvFixture(t, "units"))); alt.Invalid != 3 || alt.Ready != 1 {
		t.Fatalf("unit aliases: %+v", alt)
	}
	p = previewCSV(t, api, cookie, "date,category,amount_kopecks,car_id\n2026-03-01,other,123,2\n2026-03-02,wash,123,1")
	if p.Ready != 1 || p.TotalKopecks != 123 || p.Rows[0].Error.Field != "Автомобиль" {
		t.Fatalf("car check: %+v", p)
	}
	body := csvFixture(t, "errors")
	p = previewCSV(t, api, cookie, body)
	if p.Total != 5 || p.Invalid != 4 || p.Ready != 1 || p.TotalKopecks != 12530 {
		t.Fatalf("invalid rows: %+v", p)
	}
	for i, field := range []string{"Дата", "Сумма", "Категория", "Колонки"} {
		if issue := p.Rows[i+1].Error; issue == nil || issue.Row != i+5 || issue.Field != field || issue.Message == "" {
			t.Fatalf("issue %d: %+v", i, issue)
		}
	}
	requireErrorCode(t, request(api, "POST", csvPath+"import", body, cookie), 400, "csv_import_error", "file")
	requireErrorCode(t, confirmCSV(t, api, cookie, body, domain.CSVConfirmation{Decisions: map[int]string{}}), 400, "validation_error", "token")
	report := response[domain.CSVReport](t, confirmCSV(t, api, cookie, body, domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}), 200)
	if report.Invalid != 4 || report.Imported != 1 || report.TotalKopecks != p.TotalKopecks {
		t.Fatalf("partial import: %+v", report)
	}
}

func TestCSVReviewBeyondSample(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	body := "date;category;amount_rub;\"a,b,c,d,e\"\n"
	for day := 1; day <= 10; day++ {
		body += fmt.Sprintf("2026-03-%02d;ТО и ремонт;100;\n", day)
	}
	body += "2026-03-10;service;100;\n2026-03-10;wash;100;\n2026-03-11;wash;;\n"
	p := previewCSV(t, api, cookie, body)
	if p.Total != 13 || p.Ready != 10 || p.TotalKopecks != 100000 || len(p.Rows) != 11 ||
		p.Rows[7].Row != 9 || p.Rows[8].Status != "duplicate" || p.Rows[8].MatchRow != 11 ||
		p.Rows[9].Status != "possible" || p.Rows[9].MatchRow != 11 || p.Rows[10].Error.Row != 14 {
		t.Fatalf("preview sample and subsequent exceptions: %+v", p)
	}
	c := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{13: "skip"}}
	report := response[domain.CSVReport](t, confirmCSV(t, api, cookie, body, c), 200)
	if report.Imported != p.Ready || report.TotalKopecks != p.TotalKopecks || report.Invalid != 1 || report.Skipped != 2 {
		t.Fatalf("selection beyond sample: %+v", report)
	}
}

func TestCSVConfirmationRollback(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	cookie := devLogin(t, api)
	body := csvFixture(t, "valid")
	p := previewCSV(t, api, cookie, body)
	c := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}
	// Fail at the last write, after the readings and month revisions have changed.
	storetest.InstallAbortTrigger(t, f.db, "reject_receipt", "BEFORE INSERT", "csv_imports", "", "receipt unavailable")
	requireStatus(t, confirmCSV(t, api, cookie, body, c), 500)
	if again := previewCSV(t, api, cookie, body); again.Token != p.Token || again.Ready != 3 {
		t.Fatalf("journal changed after failed commit: %+v", again)
	}
	var n int
	if err := f.db.DB.QueryRow("SELECT count(*) FROM odometer_readings").Scan(&n); err != nil || n != 0 {
		t.Fatalf("readings after rollback: %d %v", n, err)
	}
	storetest.DropTrigger(t, f.db, "reject_receipt", "csv_imports")
	requireStatus(t, confirmCSV(t, api, cookie, body, c), 200)
}

func TestCSVDecisionsAndStalePreview(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	body := csvFixture(t, "bom")
	p := previewCSV(t, api, cookie, body)
	if p.Ready != 2 || p.Duplicates != 1 || p.Invalid != 1 || p.Possible != 1 || !p.NeedsUnits || p.Columns[0].Header != "Дата" || p.Columns[3].Label != "Объём, л" ||
		p.Columns[4].Label != "Пробег, км" || p.Columns[6].Label != "" || p.Rows[0].Values.LitersML != 40125 || p.Rows[2].MatchRow != 3 || p.Rows[3].MatchRow != 3 {
		t.Fatalf("BOM/duplicates: %+v", p)
	}
	c := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 400, "validation_error", "unitsConfirmed")
	c.UnitsConfirmed = true
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 400, "validation_error", "decisions")
	c.Decisions[5] = "include"
	requireErrorCode(t, confirmCSV(t, api, cookie, strings.Replace(body, "500;", "600;", 1), c), 409, "csv_changed", "token")
	requireStatus(t, request(api, "POST", csvPath+"import", "date,category,amount_rub\n2026-03-06,service,100", cookie), 200)
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 409, "csv_changed", "token")
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-03", "", cookie), 10000, 1, 0, 0)
	c.Token = previewCSV(t, api, cookie, body).Token
	report := response[domain.CSVReport](t, confirmCSV(t, api, cookie, body, c), 200)
	if report.Imported != 3 || report.Invalid != 1 || report.Skipped != 1 || report.TotalKopecks != 375050 {
		t.Fatalf("decisions: %+v", report)
	}
	c.Decisions[5] = "skip"
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 409, "csv_changed", "token")
	if again := previewCSV(t, api, cookie, body); again.Duplicates != 4 || again.Possible != 0 {
		t.Fatalf("reimport: %+v", again)
	}
}

func TestCSVReconciliation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const body = "date,category,amount_rub\n2026-11-02,parking,90"
	before := previewCSV(t, api, cookie, body)
	const bank = `{"items":[` + bankItem + `],"reconciliation":{"month":"2026-11","revision":0}}`
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/bank-imports", bank, cookie, "Idempotency-Key", "bank"), 200)
	c := domain.CSVConfirmation{Token: before.Token, Decisions: map[int]string{}}
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 409, "csv_changed", "token")
	p := previewCSV(t, api, cookie, body)
	if len(p.Reconciled) != 1 || p.Reconciled[0] != "2026-11" {
		t.Fatalf("missing warning: %+v", p)
	}
	c.Token = p.Token
	requireErrorCode(t, confirmCSV(t, api, cookie, body, c), 400, "validation_error", "removeReconciliation")
	const summary = "/api/v1/cars/1/summary?month=2026-11"
	if requireSummary(t, request(api, "GET", summary, "", cookie), 285050, 1, 1, 0).ReconciledAt == "" {
		t.Fatal("preview cleared mark")
	}
	c.RemoveReconciliation = true
	requireStatus(t, confirmCSV(t, api, cookie, body, c), 200)
	if requireSummary(t, request(api, "GET", summary, "", cookie), 294050, 2, 1, 0).ReconciledAt != "" {
		t.Fatal("stale mark after import")
	}
}

func TestCSVRequiresActiveOwnedCar(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, other := devLogin(t, api), loginAs(t, api, ownerID+1)
	body := csvFixture(t, "valid")
	c := domain.CSVConfirmation{Token: previewCSV(t, api, owner, body).Token, Decisions: map[int]string{}}
	check := func(cookie *http.Cookie, status int) {
		t.Helper()
		requireStatus(t, request(api, "POST", csvPath+"preview", body, cookie), status)
		requireStatus(t, confirmCSV(t, api, cookie, body, c), status)
	}
	check(nil, 401)
	check(other, 404)
	grantCarEditor(t, f, 1, ownerID, ownerID+1)
	check(other, 403)
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/archive", "", owner), 204)
	check(owner, 404)
	second := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Новая машина"}`, owner), 201)
	otherPath := fmt.Sprintf("%s/%d", carsPath, second.Car.ID)
	wrongCar := multipartRequest(t, api, otherPath+"/expenses/csv/confirm", owner, "file", "history.csv", []byte(body),
		map[string]string{"confirmation": fmt.Sprintf(`{"token":"%s","decisions":{}}`, c.Token)})
	requireErrorCode(t, wrongCar, 409, "csv_changed", "token")
	requireStatus(t, request(api, "POST", otherPath+"/archive", "", owner), 204)
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/unarchive", "", owner), 204)
	if _, err := f.db.DB.Exec("DELETE FROM beta_invites"); err != nil {
		t.Fatal(err)
	}
	check(owner, 403)
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-03", "", owner), 0, 0, 0, 0)
}

func TestCSVParsesRussianAndEnglishFuelFlagsAndSources(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	ru := "Дата;Категория;Сумма_руб;Литры;Пробег_км;Источник;Полный_бак;Пропуск_заправки\n" +
		"08.03.2026;Топливо;2840;40,25;84720;чек;нет;да\n"
	en := "date,category,amount_rub,liters,odometer_km,source,is_full_tank,missed_previous\n" +
		"2026-03-08,fuel,2840,40.25,84720,qr,false,true\n"
	for _, body := range []string{ru, en} {
		p := previewCSV(t, api, cookie, body)
		if p.Ready != 1 || len(p.HeaderErrors) != 0 || len(p.Rows) != 1 || p.Rows[0].Values == nil {
			t.Fatalf("unexpected preview: %+v", p)
		}
		v := p.Rows[0].Values
		if v.IsFullTank || !v.MissedPrevious {
			t.Fatalf("unexpected fuel flags: %+v", v)
		}
		parsed, issues, err := httpapi.ParseExpensesCSV([]byte(body))
		if err != nil || len(issues) != 0 || len(parsed) != 1 || parsed[0].Source != domain.QR {
			t.Fatalf("unexpected parsed expense: %v %+v %+v", err, issues, parsed)
		}
	}
}

func TestCSVMonthPrecisionRoundTrip(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	requireStatus(t, request(api, "POST", "/api/v1/cars/1/expenses", `{"date":"2025-05","datePrecision":"month","amountKopecks":10000,"category":"wash"}`, cookie, "Idempotency-Key", "00000000-0000-4000-8000-000000000005"), 201)
	export := request(api, "GET", csvPath+"export?month=2025-05", "", cookie)
	requireStatus(t, export, 200)
	expenses, issues, err := httpapi.ParseExpensesCSV(export.Body.Bytes())
	if err != nil || len(issues) != 0 || len(expenses) != 1 || expenses[0].Date != "2025-05-01" || expenses[0].DatePrecision != domain.DateMonth {
		t.Fatalf("round trip = %+v, %+v, %v", expenses, issues, err)
	}
	preview := previewCSV(t, api, cookie, export.Body.String())
	if len(preview.Rows) != 1 || preview.Rows[0].Status != "duplicate" {
		t.Fatalf("reimport: %+v", preview)
	}
}
