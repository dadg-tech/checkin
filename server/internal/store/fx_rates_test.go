package store

import (
	"testing"
	"time"
)

func TestFXRateCacheRoundTrip(t *testing.T) {
	db := openStoreForCarTest(t)
	ctx := t.Context()
	fetched := time.Date(2025, 3, 1, 12, 0, 0, 0, time.UTC)
	quotes := []FXRateQuote{
		{Date: "2025-03-01", Base: "USD", Quote: "RUB", RateMicros: 90_123_400, Source: FXSourceCBR, FetchedAt: fetched},
		{Date: "2025-03-01", Base: "EUR", Quote: "RUB", RateMicros: 100_500_000, Source: FXSourceCBR, FetchedAt: fetched},
		{Date: "2025-02-28", Base: "USD", Quote: "RUB", RateMicros: 89_000_000, Source: FXSourceCBR, FetchedAt: fetched},
	}
	if err := db.SaveFXQuotes(ctx, quotes); err != nil {
		t.Fatal(err)
	}
	// Upsert replaces the same key without duplicating it.
	if err := db.SaveFXQuotes(ctx, []FXRateQuote{{
		Date: "2025-03-01", Base: "USD", Quote: "RUB", RateMicros: 91_000_000, Source: FXSourceCBR,
		FetchedAt: fetched.Add(time.Hour),
	}}); err != nil {
		t.Fatal(err)
	}
	got, err := db.FXQuotesBetween(ctx, "2025-02-28", "2025-03-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 {
		t.Fatalf("quotes = %+v", got)
	}
	if got[0].Date != "2025-03-01" || got[2].Date != "2025-02-28" {
		t.Fatalf("not ordered newest first: %+v", got)
	}
	var updated FXRateQuote
	for _, q := range got {
		if q.Date == "2025-03-01" && q.Base == "USD" {
			updated = q
		}
	}
	if updated.RateMicros != 91_000_000 || !updated.FetchedAt.Equal(fetched.Add(time.Hour)) {
		t.Fatalf("upsert = %+v", updated)
	}
	if err := db.SaveFXQuotes(ctx, []FXRateQuote{{Date: "2025-03-01", Base: "USD", Quote: "RUB", RateMicros: 1, Source: "bad"}}); err == nil {
		t.Fatal("expected invalid source rejection")
	}
}

func TestFXRateMigrationUpDown(t *testing.T) {
	db, provider := migrationDB(t, 131)
	ctx := t.Context()
	if _, err := provider.DownTo(ctx, 130); err != nil {
		t.Fatal(err)
	}
	exists, err := db.TableExists(ctx, "fx_rates")
	if err != nil || exists {
		t.Fatalf("fx_rates after down: exists=%v err=%v", exists, err)
	}
	if _, err := provider.UpTo(ctx, 131); err != nil {
		t.Fatal(err)
	}
	exists, err = db.TableExists(ctx, "fx_rates")
	if err != nil || !exists {
		t.Fatalf("fx_rates after up: exists=%v err=%v", exists, err)
	}
	if err := db.SaveFXQuotes(ctx, []FXRateQuote{{
		Date: "2025-03-01", Base: "EUR", Quote: "RUB", RateMicros: 100_500_000, Source: FXSourceCBR,
		FetchedAt: time.Now().UTC(),
	}}); err != nil {
		t.Fatal(err)
	}
}
