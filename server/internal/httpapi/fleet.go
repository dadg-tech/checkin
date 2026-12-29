package httpapi

import (
	"bytes"
	"context"
	"net/http"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type fleetStore interface {
	FleetOverview(context.Context, domain.UserID, time.Time) (domain.FleetOverview, error)
	FleetProfile(context.Context, domain.UserID) (domain.FleetProfile, error)
	SaveFleetProfile(context.Context, domain.UserID, domain.FleetProfileInput) (domain.FleetProfile, error)
	FleetExpensesForExport(context.Context, domain.UserID, store.FleetExportFilter) ([]domain.FleetExportRow, error)
}

type fleetAPI struct {
	store fleetStore
	auth  *auth.Service
}

func (a *fleetAPI) fleetOverview(w http.ResponseWriter, r *http.Request) {
	overview, err := a.store.FleetOverview(r.Context(), a.auth.UserID(r.Context()), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, overview)
}

func (a *fleetAPI) getFleetProfile(w http.ResponseWriter, r *http.Request) {
	profile, err := a.store.FleetProfile(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, profile)
}

func (a *fleetAPI) saveFleetProfile(w http.ResponseWriter, r *http.Request) {
	var input domain.FleetProfileInput
	if !decodeJSON(w, r, &input) {
		return
	}
	profile, err := a.store.SaveFleetProfile(r.Context(), a.auth.UserID(r.Context()), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, profile)
}

func (a *fleetAPI) exportFleetCSV(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	from := strings.TrimSpace(query.Get("from"))
	to := strings.TrimSpace(query.Get("to"))
	if from != "" {
		if err := domain.ValidateDate("from", from); err != nil {
			handleError(w, r, err)
			return
		}
	}
	if to != "" {
		if err := domain.ValidateDate("to", to); err != nil {
			handleError(w, r, err)
			return
		}
	}
	if from != "" && to != "" && from > to {
		sendError(w, http.StatusBadRequest, "validation_error", "Дата начала не может быть позже даты окончания.", "from")
		return
	}
	filter := store.FleetExportFilter{From: from, To: to}
	if raw := strings.TrimSpace(query.Get("carId")); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите корректный идентификатор автомобиля.", "carId")
			return
		}
		carID := domain.CarID(id)
		filter.CarID = &carID
	}
	rows, err := a.store.FleetExpensesForExport(r.Context(), a.auth.UserID(r.Context()), filter)
	if err != nil {
		handleError(w, r, err)
		return
	}
	var buf bytes.Buffer
	if err := domain.WriteFleetExpenseCSV(&buf, rows); err != nil {
		internalError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="checkin-fleet-expenses.csv"`)
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}
