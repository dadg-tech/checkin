package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type partsCompareStore interface {
	PartQuotes(ctx context.Context) ([]domain.PartPriceQuote, error)
	CreatePartQuote(ctx context.Context, input domain.PartQuoteInput) (domain.PartPriceQuote, error)
	DeletePartQuote(ctx context.Context, id int64) error
	PartCrossRefs(ctx context.Context) ([]domain.PartCrossRef, error)
	CreatePartCrossRef(ctx context.Context, input domain.PartCrossRefInput) (domain.PartCrossRef, error)
	DeletePartCrossRef(ctx context.Context, id int64) error
	ComparePartQuotes(ctx context.Context, oemNumber string) (domain.PartQuoteComparison, error)
}

func partsCompareRepo(r *http.Request) (partsCompareStore, bool) {
	repo, ok := any(carRequest(r).maintenance).(partsCompareStore)
	return repo, ok
}

func (a *maintenanceAPI) registerMultibrandParts(registerCar func(string, ...route)) {
	registerCar("/parts/quotes", route{"GET", a.partQuotes}, route{"POST", a.createPartQuote}, route{"DELETE", a.deletePartQuoteCollection})
	registerCar("/parts/quotes/{id}", route{"DELETE", a.deletePartQuote})
	registerCar("/parts/cross-refs", route{"GET", a.partCrossRefs}, route{"POST", a.createPartCrossRef}, route{"DELETE", a.deletePartCrossRefCollection})
	registerCar("/parts/cross-refs/{id}", route{"DELETE", a.deletePartCrossRef})
	registerCar("/parts/compare", route{"GET", a.comparePartQuotes})
	registerCar("/maintenance/apply-template", route{"POST", a.applyMaintenanceTemplate})
}

type MaintenanceTemplatesResponse struct {
	Make      string                              `json:"make,omitempty"`
	Makes     []string                            `json:"makes"`
	Catalogs  []domain.MaintenanceTemplateCatalog `json:"catalogs"`
	Templates []domain.MaintenanceTemplateItem    `json:"templates,omitempty"`
}

func (a *maintenanceAPI) maintenanceTemplates(w http.ResponseWriter, r *http.Request) {
	makeQuery := strings.TrimSpace(r.URL.Query().Get("make"))
	catalogs := domain.MaintenanceTemplateCatalogs()
	out := MaintenanceTemplatesResponse{Makes: make([]string, 0, len(catalogs)), Catalogs: catalogs}
	for _, catalog := range catalogs {
		out.Makes = append(out.Makes, catalog.Make)
	}
	if makeQuery != "" {
		catalog, ok := domain.MaintenanceTemplateCatalogForMake(makeQuery)
		if !ok {
			handleError(w, r, &domain.ValidationError{Field: "make", Message: "Выберите марку из каталога шаблонов ТО."})
			return
		}
		out = MaintenanceTemplatesResponse{
			Make: catalog.Make, Makes: []string{catalog.Make}, Catalogs: []domain.MaintenanceTemplateCatalog{catalog},
			Templates: catalog.Templates,
		}
	}
	sendJSON(w, http.StatusOK, out)
}

func (a *maintenanceAPI) vinDecode(w http.ResponseWriter, r *http.Request) {
	vin := strings.TrimSpace(r.URL.Query().Get("vin"))
	decoded, err := domain.DecodeVIN(vin, time.Now().Year())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, decoded)
}

type applyMaintenanceTemplateInput struct {
	Make    string `json:"make"`
	Severe  bool   `json:"severe"`
	Service string `json:"service"`
}

type ApplyMaintenanceTemplateResponse struct {
	Make    string                   `json:"make"`
	Severe  bool                     `json:"severe"`
	Created []domain.MaintenanceItem `json:"created"`
	Skipped []string                 `json:"skipped"`
}

func (a *maintenanceAPI) applyMaintenanceTemplate(w http.ResponseWriter, r *http.Request) {
	var input applyMaintenanceTemplateInput
	if !decodeJSON(w, r, &input) {
		return
	}
	switch strings.ToLower(strings.TrimSpace(input.Service)) {
	case "", "normal":
	case "severe":
		input.Severe = true
	default:
		handleError(w, r, &domain.ValidationError{Field: "service", Message: "Выберите обычный или тяжёлый режим обслуживания."})
		return
	}
	input.Make = strings.TrimSpace(input.Make)
	catalog, ok := domain.MaintenanceTemplateCatalogForMake(input.Make)
	if !ok {
		handleError(w, r, &domain.ValidationError{Field: "make", Message: "Выберите марку из каталога шаблонов ТО."})
		return
	}
	today := domain.Today()
	repo := carRequest(r).maintenance
	car, items, err := repo.Maintenance(r.Context(), today)
	if err != nil {
		handleError(w, r, err)
		return
	}
	titles := make([]string, 0, len(items))
	for _, item := range items {
		titles = append(titles, item.Title)
	}
	planned, skipped, err := domain.ApplyMaintenanceTemplate(catalog.Make, input.Severe, titles)
	if err != nil {
		handleError(w, r, err)
		return
	}
	created := make([]domain.MaintenanceItem, 0, len(planned))
	for _, item := range planned {
		if car.OdometerKm <= 0 && item.IntervalKm != nil && item.DueOdometerKm == nil {
			next := *item.IntervalKm
			item.DueOdometerKm = &next
		}
		saved, err := repo.CreateMaintenance(r.Context(), item, today)
		if err != nil {
			handleError(w, r, err)
			return
		}
		created = append(created, saved)
	}
	sendJSON(w, http.StatusOK, ApplyMaintenanceTemplateResponse{
		Make: catalog.Make, Severe: input.Severe, Created: created, Skipped: skipped,
	})
}

func (a *maintenanceAPI) partQuotes(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	quotes, err := repo.PartQuotes(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.PartPriceQuote]{quotes})
}

func (a *maintenanceAPI) createPartQuote(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	var input domain.PartQuoteInput
	if !decodeJSON(w, r, &input, "partPlanId", "brand", "seller", "url", "currency", "quotedOn") {
		return
	}
	quote, err := repo.CreatePartQuote(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, quote)
}

func deletePartRecordID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	if raw := strings.TrimSpace(r.URL.Query().Get("id")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID записи.", "id")
			return 0, false
		}
		return id, true
	}
	if r.Body != nil && r.Body != http.NoBody && r.ContentLength != 0 {
		var body struct {
			ID int64 `json:"id"`
		}
		if !decodeJSON(w, r, &body) {
			return 0, false
		}
		if body.ID > 0 {
			return body.ID, true
		}
	}
	sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID записи.", "id")
	return 0, false
}

func (a *maintenanceAPI) deletePartQuoteCollection(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	id, ok := deletePartRecordID(w, r)
	if !ok {
		return
	}
	if err := repo.DeletePartQuote(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) deletePartQuote(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := repo.DeletePartQuote(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) partCrossRefs(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	refs, err := repo.PartCrossRefs(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.PartCrossRef]{refs})
}

func (a *maintenanceAPI) createPartCrossRef(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	var input domain.PartCrossRefInput
	if !decodeJSON(w, r, &input, "note") {
		return
	}
	ref, err := repo.CreatePartCrossRef(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, ref)
}

func (a *maintenanceAPI) deletePartCrossRefCollection(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	id, ok := deletePartRecordID(w, r)
	if !ok {
		return
	}
	if err := repo.DeletePartCrossRef(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) deletePartCrossRef(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := repo.DeletePartCrossRef(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) comparePartQuotes(w http.ResponseWriter, r *http.Request) {
	repo, ok := partsCompareRepo(r)
	if !ok {
		handleError(w, r, errors.New("parts compare repository is unavailable"))
		return
	}
	result, err := repo.ComparePartQuotes(r.Context(), r.URL.Query().Get("oem"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, result)
}
