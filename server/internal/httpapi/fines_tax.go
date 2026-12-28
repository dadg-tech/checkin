package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
)

type finesTaxStore interface {
	Fines(ctx context.Context, today string) ([]domain.Fine, error)
	CreateFine(ctx context.Context, input domain.FineInput, today string) (domain.Fine, error)
	UpdateFine(ctx context.Context, id int64, changes domain.FineChanges, today string) (domain.Fine, error)
	DeleteFine(ctx context.Context, id int64) error
	PayFine(ctx context.Context, id int64, today string) (domain.Fine, *domain.Expense, error)
	ImportFines(ctx context.Context, inputs []domain.FineInput, today string) (int, error)
	TaxProfile(ctx context.Context) (domain.TaxProfile, bool, error)
	SaveTaxProfile(ctx context.Context, input domain.TaxProfileInput) (domain.TaxProfile, error)
}

func finesTaxRepo(r *http.Request) (finesTaxStore, bool) {
	repo, ok := any(carRequest(r).maintenance).(finesTaxStore)
	return repo, ok
}

func fineID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("fineId"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID штрафа.", "fineId")
		return 0, false
	}
	return id, true
}

func (a *API) fines(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	items, err := repo.Fines(r.Context(), domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Items []domain.Fine `json:"items"`
	}{Items: items})
}

func (a *API) createFine(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	var input domain.FineInput
	if !decodeJSON(w, r, &input) {
		return
	}
	fine, err := repo.CreateFine(r.Context(), input, domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, fine)
}

func (a *API) updateFine(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	id, ok := fineID(w, r)
	if !ok {
		return
	}
	var changes domain.FineChanges
	if !decodeJSON(w, r, &changes) {
		return
	}
	fine, err := repo.UpdateFine(r.Context(), id, changes, domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, fine)
}

func (a *API) deleteFine(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	id, ok := fineID(w, r)
	if !ok {
		return
	}
	if err := repo.DeleteFine(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) payFine(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	id, ok := fineID(w, r)
	if !ok {
		return
	}
	fine, expense, err := repo.PayFine(r.Context(), id, domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Fine    domain.Fine     `json:"fine"`
		Expense *domain.Expense `json:"expense"`
	}{Fine: fine, Expense: expense})
}

func (a *API) syncFines(w http.ResponseWriter, r *http.Request) {
	provider := a.fineProvider
	if provider == nil {
		provider = fines.Default()
	}
	response := struct {
		Provider string `json:"provider"`
		Enabled  bool   `json:"enabled"`
		Imported int    `json:"imported"`
	}{
		Provider: provider.Name(),
		Enabled:  provider.Enabled(),
		Imported: 0,
	}
	if !provider.Enabled() {
		sendJSON(w, http.StatusOK, response)
		return
	}
	car, err := carRequest(r).vehicle.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	external, err := provider.Fetch(r.Context(), fines.Query{
		CarID: domain.CarID(car.ID), VIN: car.VIN, Plate: car.Plate,
	})
	if err != nil {
		sendError(w, http.StatusBadGateway, "fines_provider_unavailable", "Сервис штрафов временно недоступен.", "")
		return
	}
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	inputs := make([]domain.FineInput, 0, len(external))
	for _, record := range external {
		inputs = append(inputs, domain.FineInput{
			Kind: record.Kind, UIN: record.UIN, AmountKopecks: record.AmountKopecks,
			DiscountAmountKopecks: record.DiscountAmountKopecks, DiscountUntil: record.DiscountUntil,
			IssuedOn: record.IssuedOn, Notes: record.Notes,
		})
	}
	imported, err := repo.ImportFines(r.Context(), inputs, domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	response.Imported = imported
	sendJSON(w, http.StatusOK, response)
}

func (a *API) getTaxProfile(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	profile, found, err := repo.TaxProfile(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	var value *domain.TaxProfile
	if found {
		value = &profile
	}
	sendJSON(w, http.StatusOK, struct {
		Profile *domain.TaxProfile `json:"profile"`
	}{Profile: value})
}

func (a *API) saveTaxProfile(w http.ResponseWriter, r *http.Request) {
	repo, ok := finesTaxRepo(r)
	if !ok {
		handleError(w, r, errors.New("fines repository is unavailable"))
		return
	}
	var input domain.TaxProfileInput
	if !decodeJSON(w, r, &input) {
		return
	}
	profile, err := repo.SaveTaxProfile(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Profile domain.TaxProfile `json:"profile"`
	}{Profile: profile})
}
