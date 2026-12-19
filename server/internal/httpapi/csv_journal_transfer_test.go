package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

const journalTransferMode = "?mode=journal-transfer"

func journalPreview(t *testing.T, api http.Handler, cookie *http.Cookie, body string) domain.CSVPreview {
	t.Helper()
	return response[domain.CSVPreview](t, request(api, "POST", csvPath+"preview"+journalTransferMode, body, cookie, "Content-Type", "text/csv"), http.StatusOK)
}

func journalConfirm(t *testing.T, api http.Handler, cookie *http.Cookie, body string, choice domain.CSVConfirmation) *httptest.ResponseRecorder {
	t.Helper()
	data, err := json.Marshal(choice)
	if err != nil {
		t.Fatal(err)
	}
	return multipartRequest(t, api, csvPath+"confirm"+journalTransferMode, cookie, "file", "journal.csv", []byte(body),
		map[string]string{"confirmation": string(data)})
}

func TestCSVJournalTransferPreservesMultiplicity(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	const body = "date,category,amount_rub,comment\n2026-03-01,parking,12.50,North\n2026-03-01,parking,12.50,South\n2026-03-01,parking,12.50,South"

	ordinary := previewCSV(t, api, owner, body)
	if ordinary.Ready != 1 || ordinary.Possible != 1 || ordinary.Duplicates != 1 || ordinary.Rows[1].MatchRow != 2 || ordinary.Rows[2].MatchRow != 3 {
		t.Fatalf("ordinary CSV preview: %+v", ordinary)
	}
	p := journalPreview(t, api, owner, body)
	if p.Ready != 3 || p.Possible != 0 || p.Duplicates != 0 || p.TotalKopecks != 3750 {
		t.Fatalf("empty destination preview: %+v", p)
	}
	choice := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}
	requireErrorCode(t, confirmCSV(t, api, owner, body, choice), 409, "csv_changed", "token")

	report := response[domain.CSVReport](t, journalConfirm(t, api, owner, body, choice), http.StatusOK)
	if report.Imported != 3 || report.TotalKopecks != 3750 || report.Skipped != 0 || report.Replayed {
		t.Fatalf("initial confirmation: %+v", report)
	}
	replay := response[domain.CSVReport](t, journalConfirm(t, api, owner, body, choice), http.StatusOK)
	report.Replayed = true
	if replay != report {
		t.Fatalf("replayed confirmation: %+v, expected %+v", replay, report)
	}
	requireErrorCode(t, confirmCSV(t, api, owner, body, choice), 409, "csv_changed", "token")
	p = journalPreview(t, api, owner, body)
	if p.Duplicates != 3 || p.Ready != 0 || p.Possible != 0 {
		t.Fatalf("re-upload: %+v", p)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-03", "", owner), 3750, 3, 0, 0)
}

func TestCSVJournalTransferMatchesOwnerRecordsOnce(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := devLogin(t, api), loginAs(t, api, ownerID+1)
	grantCarEditor(t, f, 1, ownerID, ownerID+1)
	const path = "/api/v1/cars/1/expenses"
	const body = "date,category,amount_rub,comment\n2026-03-01,parking,12.50,North\n2026-03-01,parking,12.50,North\n2026-03-01,parking,12.50,South\n2026-03-02,parking,12.50,Family"
	requireStatus(t, request(api, "POST", path, `{"date":"2026-03-01","category":"parking","amountKopecks":1250,"comment":"North"}`, owner), http.StatusCreated)
	requireStatus(t, request(api, "POST", path, `{"date":"2026-03-02","category":"parking","amountKopecks":1250,"comment":"Family"}`, editor), http.StatusCreated)
	requireStatus(t, request(api, "POST", csvPath+"preview"+journalTransferMode, body, editor, "Content-Type", "text/csv"), http.StatusForbidden)

	p := journalPreview(t, api, owner, body)
	if p.Duplicates != 1 || p.Possible != 2 || p.Ready != 1 ||
		p.Rows[0].Status != "duplicate" || p.Rows[1].Status != "possible" || p.Rows[2].Status != "possible" || p.Rows[3].Status != "ready" {
		t.Fatalf("owner-only destination matches: %+v", p)
	}
	if row := p.Rows[1]; row.MatchRow != 0 || row.Match == nil || row.Match.Comment != "North" {
		t.Fatalf("possible match: %+v", row)
	}
	choice := domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{3: "include", 4: "skip"}}
	requireStatus(t, journalConfirm(t, api, editor, body, choice), http.StatusForbidden)
	report := response[domain.CSVReport](t, journalConfirm(t, api, owner, body, choice), http.StatusOK)
	if report.Imported != 2 || report.Skipped != 2 || report.TotalKopecks != 2500 {
		t.Fatalf("decisions were not applied: %+v", report)
	}
	p = journalPreview(t, api, owner, body)
	if p.Ready != 0 || p.Possible != 1 || p.Duplicates != 3 || p.Rows[2].Status != "possible" {
		t.Fatalf("review after resolving matches: %+v", p)
	}
	choice = domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{4: "include"}}
	report = response[domain.CSVReport](t, journalConfirm(t, api, owner, body, choice), http.StatusOK)
	if report.Imported != 1 || report.Skipped != 3 {
		t.Fatalf("possible match only: %+v", report)
	}
	if p = journalPreview(t, api, owner, body); p.Duplicates != 4 || p.Possible != 0 || p.Ready != 0 {
		t.Fatalf("fully imported journal: %+v", p)
	}
}

func TestCSVJournalTransferPreviewDistinguishesOwnerMatch(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := devLogin(t, api), loginAs(t, api, ownerID+1)
	grantCarEditor(t, f, 1, ownerID, ownerID+1)
	const path = "/api/v1/cars/1/expenses"
	requireStatus(t, request(api, "POST", path, `{
		"date":"2026-03-01","category":"fuel","amountKopecks":1250,"comment":"Fuel stop",
		"liters":10.124,"odometerKm":5002,"source":"sber","externalTransactionId":"bank-private-id",
		"exchange":{"currency":"EUR","amountMinor":1000,"rateMicros":1250000},
		"lineItems":[{"kind":"part","name":"Private receipt item","quantity":1,"amountKopecks":1250}]
	}`, owner), http.StatusCreated)
	requireStatus(t, request(api, "POST", path, `{
		"date":"2026-03-01","category":"fuel","amountKopecks":1250,"comment":"Private family note",
		"liters":20,"odometerKm":5003
	}`, editor), http.StatusCreated)

	const body = "date,category,amount_rub,comment,liters,odometer_km\n2026-03-01,fuel,12.50,Fuel stop,10.123,5001"
	rec := request(api, "POST", csvPath+"preview"+journalTransferMode, body, owner, "Content-Type", "text/csv")
	p := response[domain.CSVPreview](t, rec, http.StatusOK)
	if p.Possible != 1 || len(p.Rows) != 1 {
		t.Fatalf("possible preview: %+v", p)
	}
	row := p.Rows[0]
	if row.Values == nil || row.Match == nil || row.Match.Comment != row.Values.Comment ||
		row.Values.LitersML != 10123 || row.Values.OdometerKm != 5001 ||
		row.Match.LitersML != 10124 || row.Match.OdometerKm != 5002 {
		t.Fatalf("review values: file=%+v saved=%+v", row.Values, row.Match)
	}
	want := []domain.JournalDifference{domain.JournalExchangeDifference, domain.JournalLineItemsDifference, domain.JournalMetadataDifference}
	if !slices.Equal(row.JournalDifferences, want) {
		t.Fatalf("difference indicators: got %v, want %v", row.JournalDifferences, want)
	}
	for _, private := range []string{"bank-private-id", "Private receipt item", "Private family note", "rateMicros"} {
		if strings.Contains(rec.Body.String(), private) {
			t.Fatalf("possible preview exposes %q", private)
		}
	}
}
