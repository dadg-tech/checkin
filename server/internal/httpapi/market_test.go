package httpapi_test

import (
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/market"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

const rioSelection = `{"modelId":"kia/rio","year":2018}`

type marketFeed struct {
	lookups      int
	beforeResult func()
}

func (*marketFeed) Models(context.Context) ([]market.Model, error) {
	return []market.Model{{ID: "kia/rio", Make: "Kia", Name: "Rio"}}, nil
}

func (f *marketFeed) History(_ context.Context, modelID string, year int) ([]market.Point, error) {
	f.lookups++
	if f.beforeResult != nil {
		f.beforeResult()
	}
	switch {
	case modelID == "kia/rio" && year == 2018:
		return []market.Point{
			{Month: "2026-08", PriceKopecks: 121234500, ListingCount: 84},
			{Month: "2026-10", PriceKopecks: 116140600, ListingCount: 95},
		}, nil
	case modelID == "kia/rio" && year == 2017:
		return nil, market.ErrNoData
	default:
		return nil, errors.New("source unavailable")
	}
}

func TestMarketWatch(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	identity := auth.New(db, devConfig())
	t.Cleanup(identity.Close)
	feed := &marketFeed{}
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, Market: feed})
	owner := devLogin(t, api)
	carID := listCars(t, api, owner)[0].ID
	path := fmt.Sprintf("%s/%d/market", carsPath, carID)
	call := func(method, body string) *httptest.ResponseRecorder {
		return request(api, method, path, body, owner)
	}
	requireOff := func(w *httptest.ResponseRecorder) {
		t.Helper()
		got := response[map[string]any](t, w, 200)
		if watch, ok := got["watch"]; !ok || watch != nil {
			t.Fatalf("expected disabled watch, got %s", w.Body.String())
		}
	}
	requireOff(call("GET", ""))
	models := response[struct{ Items []market.Model }](t, request(api, "GET", path+"/models", "", owner), 200)
	rio := market.Model{ID: "kia/rio", Make: "Kia", Name: "Rio"}
	if len(models.Items) != 1 || models.Items[0] != rio {
		t.Fatalf("catalog = %+v", models)
	}

	for _, body := range []string{
		`{"modelId":"kia/unknown","year":2018}`,
		`{"modelId":"kia/rio","year":2999}`,
		`{"modelId":"kia/rio"}`,
	} {
		requireStatus(t, call("PUT", body), 400)
	}
	if feed.lookups != 0 {
		t.Fatal("requested prices without a valid selection")
	}

	requireRio := func(w *httptest.ResponseRecorder) {
		t.Helper()
		got := response[struct {
			Watch struct {
				Model     market.Model
				Year      int
				Months    []market.Point
				UpdatedAt time.Time
				SourceURL string
				Stale     bool
			}
		}](t, w, 200).Watch
		want := []market.Point{
			{Month: "2026-08", PriceKopecks: 121234500, ListingCount: 84},
			{Month: "2026-10", PriceKopecks: 116140600, ListingCount: 95},
		}
		if got.Model != rio || got.Year != 2018 || got.SourceURL != "https://cenamashin.ru/cena/kia/rio/2018" ||
			got.UpdatedAt.IsZero() || got.Stale || !slices.Equal(got.Months, want) {
			t.Fatalf("unexpected watch: %s", w.Body.String())
		}
	}
	requireRio(call("PUT", rioSelection))
	requireRio(call("PUT", rioSelection))
	requireRio(call("GET", ""))
	if feed.lookups != 1 {
		t.Fatalf("expected one price lookup after retry and read, got %d", feed.lookups)
	}

	other := loginAs(t, api, 202)
	for _, op := range []struct{ method, suffix string }{
		{"GET", ""}, {"GET", "/models"}, {"PUT", ""}, {"DELETE", ""},
	} {
		requireStatus(t, request(api, op.method, path+op.suffix, "", nil), 401)
		requireStatus(t, request(api, op.method, path+op.suffix, "", other), 404)
	}
	if err := db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	second := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Другая"}`, owner), 201)
	requireOff(request(api, "GET", fmt.Sprintf("%s/%d/market", carsPath, second.Car.ID), "", owner))

	for _, tc := range []struct {
		year, status int
		code         string
	}{
		{2017, 422, "market_no_data"},
		{2019, 503, "market_unavailable"},
	} {
		body := fmt.Sprintf(`{"modelId":"kia/rio","year":%d}`, tc.year)
		if got := response[errorEnvelope](t, call("PUT", body), tc.status).Error.Code; got != tc.code {
			t.Fatalf("year %d: got error %q, want %q", tc.year, got, tc.code)
		}
		requireRio(call("GET", ""))
	}

	repo := db.ForCar(domain.CarScope{CarID: carID})
	old := store.MarketWatch{
		Model: rio, Year: 2019, UpdatedAt: time.Now().UTC().Add(-25 * time.Hour),
		Months: []market.Point{{Month: "2026-07", PriceKopecks: 110000000, ListingCount: 17}},
	}
	if err := repo.SaveMarketWatch(t.Context(), old); err != nil {
		t.Fatal(err)
	}
	stale := response[struct {
		Watch struct {
			store.MarketWatch
			Stale bool
		}
	}](t, call("GET", ""), 200).Watch
	if !stale.Stale || !old.UpdatedAt.Equal(stale.UpdatedAt) || !slices.Equal(old.Months, stale.Months) {
		t.Fatalf("source outage lost the last good prices: %+v", stale)
	}
	old.Year = 2018
	if err := repo.SaveMarketWatch(t.Context(), old); err != nil {
		t.Fatal(err)
	}
	requireRio(call("GET", ""))
	if err := repo.SaveMarketWatch(t.Context(), old); err != nil {
		t.Fatal(err)
	}
	feed.beforeResult = func() { requireStatus(t, call("DELETE", ""), 204) }
	requireOff(call("GET", ""))
	requireStatus(t, call("DELETE", ""), 204)
	requireOff(call("GET", ""))
}
