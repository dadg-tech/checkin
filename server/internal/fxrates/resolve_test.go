package fxrates

import (
	"context"
	"errors"
	"testing"
)

type memoryCache struct {
	quotes []Quote
	saves  int
}

func (m *memoryCache) FXQuotesBetween(_ context.Context, fromDate, toDate string) ([]Quote, error) {
	var out []Quote
	for _, q := range m.quotes {
		if q.Date >= fromDate && q.Date <= toDate {
			out = append(out, q)
		}
	}
	return out, nil
}

func (m *memoryCache) SaveFXQuotes(_ context.Context, quotes []Quote) error {
	m.saves++
	for _, q := range quotes {
		replaced := false
		for i := range m.quotes {
			if m.quotes[i].Date == q.Date && m.quotes[i].Base == q.Base &&
				m.quotes[i].Quote == q.Quote && m.quotes[i].Source == q.Source {
				m.quotes[i] = q
				replaced = true
				break
			}
		}
		if !replaced {
			m.quotes = append(m.quotes, q)
		}
	}
	return nil
}

type fakeSource struct {
	cbr, ecb       []Quote
	cbrErr, ecbErr error
	cbrCalls       int
	ecbCalls       int
}

func (f *fakeSource) FetchCBR(context.Context, string) ([]Quote, error) {
	f.cbrCalls++
	return f.cbr, f.cbrErr
}

func (f *fakeSource) FetchECB(context.Context) ([]Quote, error) {
	f.ecbCalls++
	return f.ecb, f.ecbErr
}

func TestServiceCacheHitAndMiss(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{cbr: []Quote{{Date: "2025-03-01", Base: "EUR", Quote: "RUB", RateMicros: 100_500_000, Source: "cbr"}}}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "EUR", "RUB", "2025-03-01")
	if err != nil || rate.RateMicros != 100_500_000 || rate.Source != "cbr" || rate.Date != "2025-03-01" {
		t.Fatalf("rate = %+v, err = %v", rate, err)
	}
	if source.cbrCalls != 1 || cache.saves != 1 {
		t.Fatalf("calls = %d saves = %d", source.cbrCalls, cache.saves)
	}
	rate, err = service.Rate(t.Context(), "EUR", "RUB", "2025-03-01")
	if err != nil || rate.RateMicros != 100_500_000 {
		t.Fatalf("cached rate = %+v, err = %v", rate, err)
	}
	if source.cbrCalls != 1 || cache.saves != 1 {
		t.Fatalf("cache hit fetched again: calls = %d saves = %d", source.cbrCalls, cache.saves)
	}
}

func TestServiceCrossRateViaRUB(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{
		ecb: []Quote{{Date: "2025-03-01", Base: "EUR", Quote: "USD", RateMicros: 1_100_000, Source: "ecb"}},
		cbr: []Quote{
			{Date: "2025-03-01", Base: "USD", Quote: "RUB", RateMicros: 90_000_000, Source: "cbr"},
			{Date: "2025-03-01", Base: "KZT", Quote: "RUB", RateMicros: 180_000, Source: "cbr"},
		},
	}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "USD", "KZT", "2025-03-01")
	if err != nil || rate.RateMicros != 500_000_000 || rate.Source != "cbr" {
		t.Fatalf("rate = %+v, err = %v", rate, err)
	}
	if source.ecbCalls != 1 || source.cbrCalls != 1 {
		t.Fatalf("ecb = %d cbr = %d", source.ecbCalls, source.cbrCalls)
	}
}

func TestServiceCrossRateViaEUR(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{ecb: []Quote{
		{Date: "2025-03-01", Base: "EUR", Quote: "USD", RateMicros: 1_100_000, Source: "ecb"},
		{Date: "2025-03-01", Base: "EUR", Quote: "GBP", RateMicros: 850_000, Source: "ecb"},
	}}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "USD", "GBP", "2025-03-01")
	if err != nil || rate.RateMicros != 772_727 || rate.Source != "ecb" {
		t.Fatalf("rate = %+v, err = %v", rate, err)
	}
	if source.ecbCalls != 1 || source.cbrCalls != 0 {
		t.Fatalf("ecb = %d cbr = %d", source.ecbCalls, source.cbrCalls)
	}
	// Reciprocal EUR base uses the same direct/inverse path.
	rate, err = service.Rate(t.Context(), "EUR", "USD", "2025-03-01")
	if err != nil || rate.RateMicros != 1_100_000 || rate.Source != "ecb" {
		t.Fatalf("eur/usd = %+v, err = %v", rate, err)
	}
}

func TestServicePrefersECBCrossWhenBothCached(t *testing.T) {
	cache := &memoryCache{quotes: []Quote{
		{Date: "2025-03-01", Base: "EUR", Quote: "USD", RateMicros: 1_100_000, Source: "ecb"},
		{Date: "2025-03-01", Base: "EUR", Quote: "GBP", RateMicros: 850_000, Source: "ecb"},
		{Date: "2025-03-01", Base: "USD", Quote: "RUB", RateMicros: 90_000_000, Source: "cbr"},
		{Date: "2025-03-01", Base: "GBP", Quote: "RUB", RateMicros: 100_000_000, Source: "cbr"},
	}}
	source := &fakeSource{cbrErr: errors.New("offline"), ecbErr: errors.New("offline")}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "USD", "GBP", "2025-03-01")
	if err != nil || rate.RateMicros != 772_727 || rate.Source != "ecb" {
		t.Fatalf("cross rate = %+v, err = %v", rate, err)
	}
	if source.ecbCalls != 0 || source.cbrCalls != 0 {
		t.Fatalf("cached cross should not fetch: ecb = %d cbr = %d", source.ecbCalls, source.cbrCalls)
	}
}

func TestServiceExactDateFromRemainingProviderWins(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{
		ecb: []Quote{{Date: "2025-03-07", Base: "EUR", Quote: "GBP", RateMicros: 850_000, Source: "ecb"}},
		cbr: []Quote{
			{Date: "2025-03-10", Base: "EUR", Quote: "RUB", RateMicros: 100_000_000, Source: "cbr"},
			{Date: "2025-03-10", Base: "GBP", Quote: "RUB", RateMicros: 120_000_000, Source: "cbr"},
		},
	}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "EUR", "GBP", "2025-03-10")
	if err != nil || rate.Date != "2025-03-10" || rate.RateMicros != 833_333 || rate.Source != "cbr" {
		t.Fatalf("exact date rate = %+v, err = %v", rate, err)
	}
	if source.ecbCalls != 1 || source.cbrCalls != 1 {
		t.Fatalf("ecb = %d cbr = %d", source.ecbCalls, source.cbrCalls)
	}
}

func TestServiceRejectsFetchedQuotesOutsideWindow(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{cbr: []Quote{
		{Date: "2025-03-01", Base: "EUR", Quote: "RUB", RateMicros: 99_000_000, Source: "cbr"},
		{Date: "2025-03-11", Base: "EUR", Quote: "RUB", RateMicros: 101_000_000, Source: "cbr"},
	}}
	service := NewService(cache, source)
	if _, err := service.Rate(t.Context(), "EUR", "RUB", "2025-03-10"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("expected fetched stale/future quotes rejected, got %v", err)
	}
	if len(cache.quotes) != 0 || cache.saves != 0 {
		t.Fatalf("out-of-window quotes cached: %+v saves=%d", cache.quotes, cache.saves)
	}
}

func TestServiceOfflineFallsBackToNearestPriorDay(t *testing.T) {
	cache := &memoryCache{quotes: []Quote{{Date: "2025-02-28", Base: "EUR", Quote: "RUB", RateMicros: 99_000_000, Source: "cbr"}}}
	source := &fakeSource{cbrErr: errors.New("offline"), ecbErr: errors.New("offline")}
	service := NewService(cache, source)
	rate, err := service.Rate(t.Context(), "EUR", "RUB", "2025-03-01")
	if err != nil || rate.RateMicros != 99_000_000 || rate.Date != "2025-02-28" {
		t.Fatalf("fallback rate = %+v, err = %v", rate, err)
	}
	if source.cbrCalls != 1 {
		t.Fatalf("expected offline fetch attempt, got %d", source.cbrCalls)
	}
	if _, err := service.Rate(t.Context(), "EUR", "RUB", "2025-03-08"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("expected stale cache to be unavailable, got %v", err)
	}
}

func TestServiceUnavailableWithoutCacheOrNetwork(t *testing.T) {
	cache := &memoryCache{}
	source := &fakeSource{cbrErr: errors.New("offline"), ecbErr: errors.New("offline")}
	service := NewService(cache, source)
	if _, err := service.Rate(t.Context(), "USD", "EUR", "2025-03-01"); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("expected ErrUnavailable, got %v", err)
	}
}
