package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/fxrates"
	"checkin/server/internal/store"
)

type fxStore interface {
	FXQuotesBetween(ctx context.Context, fromDate, toDate string) ([]store.FXRateQuote, error)
	SaveFXQuotes(ctx context.Context, quotes []store.FXRateQuote) error
}

type fxCache struct {
	store fxStore
}

func (c fxCache) FXQuotesBetween(ctx context.Context, fromDate, toDate string) ([]fxrates.Quote, error) {
	rows, err := c.store.FXQuotesBetween(ctx, fromDate, toDate)
	if err != nil {
		return nil, err
	}
	quotes := make([]fxrates.Quote, len(rows))
	for i, row := range rows {
		quotes[i] = fxrates.Quote{
			Date: row.Date, Base: row.Base, Quote: row.Quote, RateMicros: row.RateMicros,
			Source: row.Source, FetchedAt: row.FetchedAt,
		}
	}
	return quotes, nil
}

func (c fxCache) SaveFXQuotes(ctx context.Context, quotes []fxrates.Quote) error {
	rows := make([]store.FXRateQuote, len(quotes))
	for i, quote := range quotes {
		rows[i] = store.FXRateQuote{
			Date: quote.Date, Base: quote.Base, Quote: quote.Quote, RateMicros: quote.RateMicros,
			Source: quote.Source, FetchedAt: quote.FetchedAt,
		}
	}
	return c.store.SaveFXQuotes(ctx, rows)
}

type fxAPI struct {
	rates *fxrates.Service
}

func (a *fxAPI) rate(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	from := strings.ToUpper(strings.TrimSpace(query.Get("from")))
	to := strings.ToUpper(strings.TrimSpace(query.Get("to")))
	if !domain.SupportedCurrency(from) {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите поддерживаемую валюту.", "from")
		return
	}
	if !domain.SupportedCurrency(to) {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите поддерживаемую валюту.", "to")
		return
	}
	if from == to {
		sendError(w, http.StatusBadRequest, "validation_error", "Валюты должны различаться.", "to")
		return
	}
	date := strings.TrimSpace(query.Get("date"))
	if date == "" {
		date = domain.Today()
	}
	if _, err := time.Parse("2006-01-02", date); err != nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите дату в формате ГГГГ-ММ-ДД.", "date")
		return
	}
	rate, err := a.rates.Rate(r.Context(), from, to, date)
	if errors.Is(err, fxrates.ErrUnavailable) {
		sendError(w, http.StatusServiceUnavailable, "fx_unavailable", "Курс валют временно недоступен. Попробуйте позже.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, rate)
}
