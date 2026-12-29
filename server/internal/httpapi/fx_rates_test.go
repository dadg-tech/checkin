package httpapi_test

import (
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/fxrates"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/storetest"
)

type fxFeed struct {
	mu                 sync.Mutex
	cbrCalls, ecbCalls int
	fail               bool
}

func (f *fxFeed) setFail(fail bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fail = fail
}

func (f *fxFeed) counts() (int, int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.cbrCalls, f.ecbCalls
}

func (f *fxFeed) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/cbr", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.cbrCalls++
		fail := f.fail
		f.mu.Unlock()
		if fail {
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		parsed, err := time.Parse("02/01/2006", r.URL.Query().Get("date_req"))
		if err != nil {
			http.Error(w, "bad date", http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `<ValCurs Date="%s">
  <Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>90,1234</Value></Valute>
  <Valute><CharCode>EUR</CharCode><Nominal>1</Nominal><Value>100,5000</Value></Valute>
  <Valute><CharCode>KZT</CharCode><Nominal>100</Nominal><Value>18,0000</Value></Valute>
</ValCurs>`, parsed.Format("02.01.2006"))
	})
	mux.HandleFunc("/ecb", func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		f.ecbCalls++
		fail := f.fail
		f.mu.Unlock()
		if fail {
			http.Error(w, "offline", http.StatusServiceUnavailable)
			return
		}
		io.WriteString(w, `<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <Cube><Cube time="2025-03-04">
    <Cube currency="USD" rate="1.1000"/>
    <Cube currency="GBP" rate="0.8500"/>
  </Cube></Cube>
</gesmes:Envelope>`)
	})
	return mux
}

type fxRateResponse struct {
	Base       string `json:"base"`
	Quote      string `json:"quote"`
	Date       string `json:"date"`
	RateMicros int64  `json:"rateMicros"`
	Source     string `json:"source"`
}

func TestFXRateEndpoint(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, devConfig())
	t.Cleanup(identity.Close)
	feed := &fxFeed{}
	server := httptest.NewServer(feed.handler())
	t.Cleanup(server.Close)
	client := fxrates.NewClient()
	client.CBRURL = server.URL + "/cbr"
	client.ECBURL = server.URL + "/ecb"
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, FXSource: client})
	owner := devLogin(t, api)
	path := func(from, to, date string) string {
		return "/api/v1/fx/rate?from=" + from + "&to=" + to + "&date=" + date
	}

	got := response[fxRateResponse](t, request(api, "GET", path("EUR", "RUB", "2025-03-01"), "", owner), 200)
	if got != (fxRateResponse{Base: "EUR", Quote: "RUB", Date: "2025-03-01", RateMicros: 100_500_000, Source: "cbr"}) {
		t.Fatalf("miss response = %+v", got)
	}
	got = response[fxRateResponse](t, request(api, "GET", path("EUR", "RUB", "2025-03-01"), "", owner), 200)
	if got.RateMicros != 100_500_000 {
		t.Fatalf("hit response = %+v", got)
	}
	if cbr, ecb := feed.counts(); cbr != 1 || ecb != 0 {
		t.Fatalf("cache hit fetched again: cbr=%d ecb=%d", cbr, ecb)
	}

	// Cross-rate through RUB from cached CBR quotes.
	got = response[fxRateResponse](t, request(api, "GET", path("USD", "KZT", "2025-03-01"), "", owner), 200)
	if got.Base != "USD" || got.Quote != "KZT" || got.RateMicros != 500_685_556 || got.Source != "cbr" {
		t.Fatalf("rub cross response = %+v", got)
	}

	// Cross-rate through EUR from ECB quotes.
	got = response[fxRateResponse](t, request(api, "GET", path("USD", "GBP", "2025-03-04"), "", owner), 200)
	if got.Base != "USD" || got.Quote != "GBP" || got.Date != "2025-03-04" || got.RateMicros != 772_727 || got.Source != "ecb" {
		t.Fatalf("eur cross response = %+v", got)
	}
	if cbr, ecb := feed.counts(); cbr != 1 || ecb != 1 {
		t.Fatalf("cross-rate counts: cbr=%d ecb=%d", cbr, ecb)
	}

	// Offline after a prior cache stays useful within seven days.
	feed.setFail(true)
	got = response[fxRateResponse](t, request(api, "GET", path("USD", "RUB", "2025-03-02"), "", owner), 200)
	if got.Date != "2025-03-01" || got.RateMicros != 90_123_400 || got.Source != "cbr" {
		t.Fatalf("offline fallback = %+v", got)
	}
	stale := response[errorEnvelope](t, request(api, "GET", path("EUR", "RUB", "2025-03-20"), "", owner), 503)
	if stale.Error.Code != "fx_unavailable" {
		t.Fatalf("stale error = %+v", stale)
	}

	for _, tc := range []struct{ from, to, date, field string }{
		{"ZZZ", "RUB", "2025-03-01", "from"},
		{"EUR", "ZZZ", "2025-03-01", "to"},
		{"EUR", "EUR", "2025-03-01", "to"},
		{"EUR", "RUB", "2025-13-40", "date"},
	} {
		w := request(api, "GET", path(tc.from, tc.to, tc.date), "", owner)
		body := response[errorEnvelope](t, w, 400)
		if body.Error.Code != "validation_error" || body.Error.Field != tc.field {
			t.Fatalf("%s/%s: error = %+v", tc.from, tc.to, body.Error)
		}
	}
	requireStatus(t, request(api, "GET", path("EUR", "RUB", "2025-03-01"), "", nil), 401)
}
