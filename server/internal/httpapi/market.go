package httpapi

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"checkin/server/internal/market"
	"checkin/server/internal/store"
)

type MarketSource interface {
	Models(context.Context) ([]market.Model, error)
	History(ctx context.Context, modelID string, year int) ([]market.Point, error)
}

const marketTTL = 24 * time.Hour

type marketResult struct {
	*store.MarketWatch
	SourceURL string `json:"sourceUrl"`
	Stale     bool   `json:"stale"`
}

func sendMarketWatch(w http.ResponseWriter, watch *store.MarketWatch) {
	var result *marketResult
	if watch != nil {
		result = &marketResult{
			MarketWatch: watch,
			SourceURL:   market.SourceURL(watch.Model.ID, watch.Year),
			Stale:       time.Since(watch.UpdatedAt) >= marketTTL,
		}
	}
	sendJSON(w, http.StatusOK, struct {
		Watch *marketResult `json:"watch"`
	}{result})
}

func marketUnavailable(w http.ResponseWriter) {
	sendError(w, http.StatusServiceUnavailable, "market_unavailable", "ЦенаМашин.ру временно недоступен. Попробуйте позже.", "")
}

func (a *integrationsAPI) marketModels(w http.ResponseWriter, r *http.Request) {
	models, err := a.market.Models(r.Context())
	if err != nil {
		marketUnavailable(w)
		return
	}
	sendJSON(w, http.StatusOK, itemList[market.Model]{Items: models})
}

func (a *integrationsAPI) marketWatch(w http.ResponseWriter, r *http.Request) {
	ctx, repo := r.Context(), carRequest(r).integrations
	watch, err := repo.MarketWatch(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if watch != nil && time.Since(watch.UpdatedAt) >= marketTTL {
		points, fetchErr := a.market.History(ctx, watch.Model.ID, watch.Year)
		if fetchErr == nil {
			if err := repo.RefreshMarketWatch(ctx, *watch, points); err != nil {
				handleError(w, r, err)
				return
			}
		}
		watch, err = repo.MarketWatch(ctx)
		if err != nil {
			handleError(w, r, err)
			return
		}
	}
	sendMarketWatch(w, watch)
}

func (a *integrationsAPI) saveMarketWatch(w http.ResponseWriter, r *http.Request) {
	var input struct {
		ModelID string `json:"modelId"`
		Year    int    `json:"year"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.Year < 1900 || input.Year >= time.Now().Year() {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите год выпуска до текущего года.", "year")
		return
	}
	ctx, repo := r.Context(), carRequest(r).integrations
	current, err := repo.MarketWatch(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if current != nil && current.Model.ID == input.ModelID && current.Year == input.Year && time.Since(current.UpdatedAt) < marketTTL {
		sendMarketWatch(w, current)
		return
	}
	models, err := a.market.Models(ctx)
	if err != nil {
		marketUnavailable(w)
		return
	}
	i := slices.IndexFunc(models, func(m market.Model) bool { return m.ID == input.ModelID })
	if i < 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите модель из каталога.", "modelId")
		return
	}
	points, err := a.market.History(ctx, input.ModelID, input.Year)
	if errors.Is(err, market.ErrNoData) {
		sendError(w, http.StatusUnprocessableEntity, "market_no_data", "По этой модели и году нет данных за последние 12 месяцев. Проверьте год выпуска.", "year")
		return
	}
	if err != nil {
		marketUnavailable(w)
		return
	}
	watch := store.MarketWatch{Model: models[i], Year: input.Year, Months: points, UpdatedAt: time.Now().UTC()}
	if err := repo.SaveMarketWatch(ctx, watch); err != nil {
		handleError(w, r, err)
		return
	}
	sendMarketWatch(w, &watch)
}

func (a *integrationsAPI) deleteMarketWatch(w http.ResponseWriter, r *http.Request) {
	if err := carRequest(r).integrations.DeleteMarketWatch(r.Context()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
