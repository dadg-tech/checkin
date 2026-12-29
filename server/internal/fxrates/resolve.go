package fxrates

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"time"
)

const maxLookbackDays = 7

// ErrUnavailable means no official rate could be resolved from cache or
// network for the requested pair and date window.
var ErrUnavailable = errors.New("fx rate unavailable")

// Rate is the resolved official quote returned to clients.
type Rate struct {
	Base       string `json:"base"`
	Quote      string `json:"quote"`
	Date       string `json:"date"`
	RateMicros int64  `json:"rateMicros"`
	Source     string `json:"source"`
}

// Cache persists raw source quotes.
type Cache interface {
	FXQuotesBetween(ctx context.Context, fromDate, toDate string) ([]Quote, error)
	SaveFXQuotes(ctx context.Context, quotes []Quote) error
}

// Service resolves a currency pair from cached quotes, fetching and caching on
// misses and falling back to the nearest prior day within seven days.
type Service struct {
	cache  Cache
	source Source
	now    func() time.Time
}

func NewService(cache Cache, source Source) *Service {
	return &Service{cache: cache, source: source, now: time.Now}
}

func (s *Service) Rate(ctx context.Context, from, to, date string) (Rate, error) {
	if s == nil || s.cache == nil || s.source == nil {
		return Rate{}, ErrUnavailable
	}
	if from == "" || to == "" || from == to || date == "" {
		return Rate{}, fmt.Errorf("%w: invalid pair", ErrUnavailable)
	}
	start, err := shiftDate(date, -maxLookbackDays)
	if err != nil {
		return Rate{}, fmt.Errorf("%w: %v", ErrUnavailable, err)
	}
	cached, err := s.cache.FXQuotesBetween(ctx, start, date)
	if err != nil {
		return Rate{}, err
	}
	if rate, ok := resolveForDate(cached, from, to, date); ok {
		return rate, nil
	}

	// RUB pairs only come from CBR. Other pairs prefer ECB cross rates through
	// EUR and fall back to CBR cross rates through RUB.
	sources := []string{"cbr"}
	if from != "RUB" && to != "RUB" {
		sources = []string{"ecb", "cbr"}
	}
	var fetchErr error
	for _, source := range sources {
		var fetched []Quote
		switch source {
		case "ecb":
			fetched, err = s.source.FetchECB(ctx)
		default:
			fetched, err = s.source.FetchCBR(ctx, date)
		}
		if err != nil {
			fetchErr = errors.Join(fetchErr, err)
			continue
		}
		if len(fetched) == 0 {
			continue
		}
		fetched = withinWindow(fetched, start, date)
		if len(fetched) == 0 {
			continue
		}
		now := s.now().UTC()
		for i := range fetched {
			if fetched[i].FetchedAt.IsZero() {
				fetched[i].FetchedAt = now
			}
		}
		if err := s.cache.SaveFXQuotes(ctx, fetched); err != nil {
			return Rate{}, err
		}
		cached = mergeQuotes(cached, fetched)
		// Keep trying remaining providers for an exact-date quote before
		// falling back to a prior day from an earlier provider.
		if rate, ok := resolveForDate(cached, from, to, date); ok {
			return rate, nil
		}
	}

	if rate, ok := resolveNearest(cached, from, to, date); ok {
		return rate, nil
	}
	if fetchErr != nil {
		return Rate{}, fmt.Errorf("%w: %v", ErrUnavailable, fetchErr)
	}
	return Rate{}, ErrUnavailable
}

func shiftDate(date string, days int) (string, error) {
	parsed, err := time.Parse("2006-01-02", date)
	if err != nil {
		return "", err
	}
	return parsed.AddDate(0, 0, days).Format("2006-01-02"), nil
}

func withinWindow(quotes []Quote, start, date string) []Quote {
	kept := make([]Quote, 0, len(quotes))
	for _, q := range quotes {
		if q.Date >= start && q.Date <= date {
			kept = append(kept, q)
		}
	}
	return kept
}

func mergeQuotes(existing, fetched []Quote) []Quote {
	type key struct {
		date, base, quote, source string
	}
	merged := make(map[key]Quote, len(existing)+len(fetched))
	for _, q := range existing {
		merged[key{q.Date, q.Base, q.Quote, q.Source}] = q
	}
	for _, q := range fetched {
		merged[key{q.Date, q.Base, q.Quote, q.Source}] = q
	}
	quotes := make([]Quote, 0, len(merged))
	for _, q := range merged {
		quotes = append(quotes, q)
	}
	return quotes
}

func resolveForDate(quotes []Quote, from, to, date string) (Rate, bool) {
	subset := make([]Quote, 0, len(quotes))
	for _, q := range quotes {
		if q.Date == date {
			subset = append(subset, q)
		}
	}
	return resolveQuotes(subset, from, to, date)
}

func resolveNearest(quotes []Quote, from, to, date string) (Rate, bool) {
	if rate, ok := resolveForDate(quotes, from, to, date); ok {
		return rate, true
	}
	dates := make(map[string]bool)
	for _, q := range quotes {
		if q.Date < date {
			dates[q.Date] = true
		}
	}
	ordered := make([]string, 0, len(dates))
	for d := range dates {
		ordered = append(ordered, d)
	}
	sort.Sort(sort.Reverse(sort.StringSlice(ordered)))
	for _, d := range ordered {
		if rate, ok := resolveForDate(quotes, from, to, d); ok {
			return rate, true
		}
	}
	return Rate{}, false
}

func resolveQuotes(quotes []Quote, from, to, date string) (Rate, bool) {
	for _, q := range quotes {
		if q.Base == from && q.Quote == to {
			return Rate{Base: from, Quote: to, Date: date, RateMicros: q.RateMicros, Source: q.Source}, true
		}
		if q.Base == to && q.Quote == from {
			if micros, ok := ratioMicros(1_000_000, q.RateMicros); ok {
				return Rate{Base: from, Quote: to, Date: date, RateMicros: micros, Source: q.Source}, true
			}
		}
	}
	// For non-RUB crosses prefer the ECB path through EUR to match the ECB
	// provider preference; RUB pairs fall through to CBR.
	if fromMicros, okFrom := eurFactor(quotes, from); okFrom {
		if toMicros, okTo := eurFactor(quotes, to); okTo {
			if micros, ok := ratioMicros(toMicros, fromMicros); ok {
				return Rate{Base: from, Quote: to, Date: date, RateMicros: micros, Source: "ecb"}, true
			}
		}
	}
	if fromMicros, okFrom := rubFactor(quotes, from); okFrom {
		if toMicros, okTo := rubFactor(quotes, to); okTo {
			if micros, ok := ratioMicros(fromMicros, toMicros); ok {
				return Rate{Base: from, Quote: to, Date: date, RateMicros: micros, Source: "cbr"}, true
			}
		}
	}
	return Rate{}, false
}

// rubFactor returns RUB units per one unit of code in micros.
func rubFactor(quotes []Quote, code string) (int64, bool) {
	if code == "RUB" {
		return 1_000_000, true
	}
	for _, q := range quotes {
		if q.Quote == "RUB" && q.Base == code {
			return q.RateMicros, true
		}
		if q.Base == "RUB" && q.Quote == code {
			return ratioMicros(1_000_000, q.RateMicros)
		}
	}
	return 0, false
}

// eurFactor returns units of code per one EUR in micros.
func eurFactor(quotes []Quote, code string) (int64, bool) {
	if code == "EUR" {
		return 1_000_000, true
	}
	for _, q := range quotes {
		if q.Base == "EUR" && q.Quote == code {
			return q.RateMicros, true
		}
		if q.Quote == "EUR" && q.Base == code {
			return ratioMicros(1_000_000, q.RateMicros)
		}
	}
	return 0, false
}

// ratioMicros computes a/b in micros, rounding half up.
func ratioMicros(a, b int64) (int64, bool) {
	if a <= 0 || b <= 0 {
		return 0, false
	}
	numerator := new(big.Int).Mul(big.NewInt(a), big.NewInt(1_000_000))
	rounded := roundHalfUp(numerator, big.NewInt(b))
	if !rounded.IsInt64() {
		return 0, false
	}
	micros := rounded.Int64()
	return micros, micros > 0
}
