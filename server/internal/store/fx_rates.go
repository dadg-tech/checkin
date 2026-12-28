package store

import (
	"context"
	"fmt"
	"time"
)

const (
	FXSourceCBR = "cbr"
	FXSourceECB = "ecb"
)

// FXRateQuote is one cached official quote: RateMicros units of Quote per one
// unit of Base on Date, as published by Source.
type FXRateQuote struct {
	Date       string
	Base       string
	Quote      string
	RateMicros int64
	Source     string
	FetchedAt  time.Time
}

// FXQuotesBetween returns cached quotes within the inclusive date range,
// newest date first.
func (s *IntegrationRepo) FXQuotesBetween(ctx context.Context, fromDate, toDate string) ([]FXRateQuote, error) {
	rows, err := s.DB.QueryContext(ctx, `SELECT rate_date, base_currency, quote_currency, rate_micros, source, fetched_at
		FROM fx_rates WHERE rate_date >= ? AND rate_date <= ? ORDER BY rate_date DESC`, fromDate, toDate)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var quotes []FXRateQuote
	for rows.Next() {
		var q FXRateQuote
		var fetchedAt int64
		if err := rows.Scan(&q.Date, &q.Base, &q.Quote, &q.RateMicros, &q.Source, &fetchedAt); err != nil {
			return nil, err
		}
		q.FetchedAt = time.Unix(fetchedAt, 0).UTC()
		quotes = append(quotes, q)
	}
	return quotes, rows.Err()
}

// SaveFXQuotes upserts official quotes keyed by date, pair and source.
func (s *IntegrationRepo) SaveFXQuotes(ctx context.Context, quotes []FXRateQuote) error {
	if len(quotes) == 0 {
		return nil
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	stmt, err := tx.PrepareContext(ctx, `INSERT INTO fx_rates
		(rate_date, base_currency, quote_currency, rate_micros, source, fetched_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (rate_date, base_currency, quote_currency, source)
		DO UPDATE SET rate_micros = excluded.rate_micros, fetched_at = excluded.fetched_at`)
	if err != nil {
		return err
	}
	defer stmt.Close()
	fetchedAtFallback := time.Now().UTC().Unix()
	for _, q := range quotes {
		if q.Date == "" || q.Base == "" || q.Quote == "" || q.RateMicros <= 0 ||
			(q.Source != FXSourceCBR && q.Source != FXSourceECB) {
			return fmt.Errorf("invalid fx quote %+v", q)
		}
		fetchedAt := q.FetchedAt.UTC().Unix()
		if q.FetchedAt.IsZero() {
			fetchedAt = fetchedAtFallback
		}
		if _, err := stmt.ExecContext(ctx, q.Date, q.Base, q.Quote, q.RateMicros, q.Source, fetchedAt); err != nil {
			return err
		}
	}
	return tx.Commit()
}
