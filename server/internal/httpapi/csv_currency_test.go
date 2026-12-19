package httpapi_test

import (
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestCSVForeignPurchaseRoundTrip(t *testing.T) {
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const raw = "date,category,amount_usd,exchange_currency,exchange_amount_minor,exchange_rate_micros\n2026-03-02,wash,1.25,EUR,100,1250000\n2026-03-01,other,2.00,,,"
	if p := previewCSV(t, api, cookie, raw); len(p.HeaderErrors) == 0 || p.Ready != 0 {
		t.Fatalf("wrong ledger accepted: %+v", p)
	}
	requireStatus(t, request(api, "PUT", "/api/v1/cars/1/onboarding", `{"name":"Demo","currency":"USD"}`, cookie), 204)
	sample := request(api, "GET", "/api/v1/expenses/csv/example?currency=USD", "", nil)
	if p := previewCSV(t, api, cookie, sample.Body.String()); p.Ready != 2 {
		t.Fatalf("bad sample: %+v", p)
	}
	for _, bad := range []string{"EUR,100,1300000", "EUR,,1250000", "USD,100,1250000"} {
		if p := previewCSV(t, api, cookie, strings.Replace(raw, "EUR,100,1250000", bad, 1)); p.Invalid != 1 {
			t.Fatalf("invalid conversion %s: %+v", bad, p)
		}
	}
	p := previewCSV(t, api, cookie, raw)
	if p.Ready != 2 || p.TotalKopecks != 325 {
		t.Fatalf("preview: %+v", p)
	}
	requireStatus(t, confirmCSV(t, api, cookie, raw, domain.CSVConfirmation{Token: p.Token, Decisions: map[int]string{}}), 200)
	export := request(api, "GET", csvPath+"export?month=2026-03", "", cookie)
	requireStatus(t, export, 200)
	body := export.Body.String()
	if !strings.Contains(body, "amount_usd") || !strings.Contains(body, ",EUR,100,1250000") {
		t.Fatalf("lost exchange: %s", body)
	}
	if again := previewCSV(t, api, cookie, body); again.Duplicates != 2 {
		t.Fatalf("replay: %+v", again)
	}
	if changed := previewCSV(t, api, cookie, strings.Replace(body, "EUR", "GBP", 1)); changed.Duplicates != 1 {
		t.Fatalf("different currency classified as duplicate: %+v", changed)
	}
}

func TestCSVExampleOnlyServesKnownSamples(t *testing.T) {
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	const path = "/api/v1/expenses/csv/example"
	sample := func(query string) string {
		t.Helper()
		w := request(api, "GET", path+query, "", nil)
		requireStatus(t, w, 200)
		if w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("missing content type protection")
		}
		return w.Body.String()
	}
	for _, code := range domain.LedgerCurrencies() {
		key := strings.ToLower(code)
		if !strings.HasPrefix(sample("?lang=en&currency="+key), "date,category,amount_"+key+",") {
			t.Errorf("wrong header for %s", code)
		}
	}
	if sample("?currency=unknown") != sample("") || sample("?lang=en&currency=usd%2Cextra") != sample("?lang=en&currency=RUB") {
		t.Fatal("unexpected input changed the default sample")
	}
}
