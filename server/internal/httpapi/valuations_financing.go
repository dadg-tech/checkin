package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// valuationsFinancingRepo is the narrow car-scoped persistence port for
// valuation history and vehicle financing. It is satisfied by *store.CarStore.
type valuationsFinancingRepo interface {
	CarValuations(context.Context) (domain.ValuationsResponse, error)
	SaveValuation(context.Context, domain.ValuationInput) (domain.CarValuation, error)
	DeleteValuation(context.Context, int64) error
	Financing(context.Context) (*domain.Financing, error)
	SaveFinancing(context.Context, domain.FinancingInput) (domain.Financing, error)
	DeleteFinancing(context.Context) error
}

func valuationsFinancingRepoFor(r *http.Request) (valuationsFinancingRepo, error) {
	repo, ok := carRequest(r).garage.(valuationsFinancingRepo)
	if !ok {
		return nil, errors.New("valuations and financing repository is unavailable")
	}
	return repo, nil
}

func financingResponseFor(fin *domain.Financing) (domain.FinancingResponse, error) {
	if fin == nil {
		return domain.FinancingResponse{}, nil
	}
	schedule, err := domain.BuildAmortizationSchedule(fin.FinancingInput, fin.ExtraPayments)
	if err != nil {
		return domain.FinancingResponse{}, err
	}
	return domain.FinancingResponse{Financing: fin, Schedule: &schedule}, nil
}

func (a *garageAPI) valuations(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	response, err := repo.CarValuations(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) createValuation(w http.ResponseWriter, r *http.Request) {
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	var input domain.ValuationInput
	if !decodeJSON(w, r, &input) {
		return
	}
	valuation, err := repo.SaveValuation(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, valuation)
}

func (a *garageAPI) deleteValuation(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if err := repo.DeleteValuation(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) financing(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	fin, err := repo.Financing(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	response, err := financingResponseFor(fin)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) saveFinancing(w http.ResponseWriter, r *http.Request) {
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	var input domain.FinancingInput
	if !decodeJSON(w, r, &input) {
		return
	}
	saved, err := repo.SaveFinancing(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	response, err := financingResponseFor(&saved)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *garageAPI) deleteFinancing(w http.ResponseWriter, r *http.Request) {
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if err := repo.DeleteFinancing(r.Context()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *garageAPI) simulateFinancing(w http.ResponseWriter, r *http.Request) {
	repo, err := valuationsFinancingRepoFor(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	fin, err := repo.Financing(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if fin == nil {
		handleError(w, r, store.ErrNotFound)
		return
	}
	var input domain.EarlyPayoffSimulationInput
	if !decodeJSON(w, r, &input) {
		return
	}
	simulation, err := domain.SimulateEarlyPayoff(fin.FinancingInput, input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, simulation)
}
