package httpapi

import (
	"context"
	"errors"
	"net/http"
	"time"

	"checkin/server/internal/domain"
)

type tireTrackingStore interface {
	TreadLogs(ctx context.Context) ([]domain.TireTreadLog, error)
	CreateTreadLog(ctx context.Context, input domain.TireTreadLogInput) (domain.TireTreadLog, error)
	DeleteTreadLog(ctx context.Context, id int64) error
	RotateTires(ctx context.Context, season domain.TireSeason) error
}

func tireTrackingRepo(r *http.Request) (tireTrackingStore, bool) {
	repo, ok := any(carRequest(r).maintenance).(tireTrackingStore)
	return repo, ok
}

func (a *maintenanceAPI) tires(w http.ResponseWriter, r *http.Request) {
	tires, err := carRequest(r).maintenance.Tires(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	activeSeason := domain.SummerTires
	if len(tires.Changeovers) > 0 {
		activeSeason = tires.Changeovers[0].Season
	}
	tires.WeatherChangeover = domain.TireWeatherChangeover{CurrentSeason: activeSeason}
	user, err := a.aiAccess.store.User(r.Context(), carRequest(r).ActorID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if a.reminders != nil && user.CityCode != "" {
		tires.WeatherChangeover = a.reminders.TireWeatherStatus(user.CityCode, activeSeason, time.Now())
	}
	sendJSON(w, http.StatusOK, tires)
}

func (a *maintenanceAPI) updateTireSet(w http.ResponseWriter, r *http.Request) {
	season := domain.TireSeason(r.PathValue("season"))
	if !season.Valid() {
		sendError(w, http.StatusNotFound, "not_found", "Комплект шин не найден.", "season")
		return
	}
	var details domain.TireSetDetails
	if !decodeJSON(w, r, &details, "purchaseDate", "purchaseExpenseId", "lifespanKm") {
		return
	}
	if err := details.Validate(); err != nil {
		handleError(w, r, err)
		return
	}
	if err := carRequest(r).maintenance.UpdateTireSet(r.Context(), season, details); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) saveTireChangeover(w http.ResponseWriter, r *http.Request) {
	var id int64
	if r.Method == http.MethodPut {
		var ok bool
		id, ok = recordID(w, r)
		if !ok {
			return
		}
	}
	var change domain.TireChangeoverInput
	if !decodeJSON(w, r, &change) {
		return
	}
	if err := change.Validate(); err != nil {
		handleError(w, r, err)
		return
	}
	if err := carRequest(r).maintenance.SaveTireChangeover(r.Context(), id, change); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) tiresTreadLogs(w http.ResponseWriter, r *http.Request) {
	repo, ok := tireTrackingRepo(r)
	if !ok {
		handleError(w, r, errors.New("tire repository is unavailable"))
		return
	}
	logs, err := repo.TreadLogs(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, domain.TireTreadLogs{Logs: logs})
}

func (a *maintenanceAPI) createTireTreadLog(w http.ResponseWriter, r *http.Request) {
	repo, ok := tireTrackingRepo(r)
	if !ok {
		handleError(w, r, errors.New("tire repository is unavailable"))
		return
	}
	var input domain.TireTreadLogInput
	if !decodeJSON(w, r, &input) {
		return
	}
	log, err := repo.CreateTreadLog(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, log)
}

func (a *maintenanceAPI) deleteTireTreadLog(w http.ResponseWriter, r *http.Request) {
	repo, ok := tireTrackingRepo(r)
	if !ok {
		handleError(w, r, errors.New("tire repository is unavailable"))
		return
	}
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := repo.DeleteTreadLog(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) rotateTires(w http.ResponseWriter, r *http.Request) {
	repo, ok := tireTrackingRepo(r)
	if !ok {
		handleError(w, r, errors.New("tire repository is unavailable"))
		return
	}
	var input domain.TireRotationInput
	if r.Body != nil && r.Body != http.NoBody && r.ContentLength != 0 {
		if !decodeJSON(w, r, &input, "season") {
			return
		}
	}
	if input.Season != "" && !input.Season.Valid() {
		handleError(w, r, &domain.ValidationError{Field: "season", Message: "Выберите летний или зимний комплект."})
		return
	}
	if err := repo.RotateTires(r.Context(), input.Season); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
