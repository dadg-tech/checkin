package weather

import (
	"context"
	"errors"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

type transportFunc func(*http.Request) (*http.Response, error)

func (fn transportFunc) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestDisabledWeatherCacheDoesNotPoll(t *testing.T) {
	client := NewClient(" ")
	cache := NewCache(client)
	cache.Run(t.Context(), func(context.Context) ([]string, error) {
		t.Fatal("disabled weather cache read active cities")
		return nil, nil
	}, nil)
	if got := cache.Forecast("kazan", time.Now()); len(got.Min) != 0 {
		t.Fatalf("disabled forecast = %+v", got)
	}
}

func TestWeatherCachePollsCityOnceAndHandlesFailure(t *testing.T) {
	client := NewClient("test-key")
	requests, wakes := 0, 0
	client.http.Transport = transportFunc(func(req *http.Request) (*http.Response, error) {
		requests++
		query := req.URL.Query()
		if req.URL.Host != "customer-api.open-meteo.com" || len(query) != 6 || query.Get("latitude") != "55.79" ||
			query.Get("longitude") != "49.12" || query.Get("timezone") != "Europe/Moscow" ||
			query.Get("daily") != "temperature_2m_min" || query.Get("apikey") != "test-key" || query.Get("forecast_days") != "7" {
			t.Fatalf("unexpected request %s", req.URL)
		}
		if requests > 1 {
			return nil, errors.New("unavailable")
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(
			`{"daily":{"time":["2026-11-12","2026-11-13"],"temperature_2m_min":[5,null]}}`))}, nil
	})
	cache := NewCache(client)
	list := func(context.Context) ([]string, error) { return []string{"kazan", "kazan", "unknown"}, nil }
	wake := func(_ context.Context, code string) error {
		if code != "kazan" || len(cache.Forecast(code, time.Now()).Min) != 2 {
			t.Fatalf("woke before publishing forecast for %s", code)
		}
		wakes++
		return nil
	}
	cache.refresh(t.Context(), list, wake)
	cache.refresh(t.Context(), list, wake)
	if requests != 2 || wakes != 1 {
		t.Fatalf("requests=%d wakes=%d", requests, wakes)
	}
	if len(cache.Forecast("kazan", time.Now().Add(6*time.Hour)).Min) != 0 {
		t.Fatal("expired forecast served after provider failure")
	}
	cache.refresh(t.Context(), func(context.Context) ([]string, error) { return nil, nil }, wake)
	if len(cache.Forecast("kazan", time.Now()).Min) != 0 || requests != 2 {
		t.Fatal("inactive city retained a forecast or was polled")
	}
}
