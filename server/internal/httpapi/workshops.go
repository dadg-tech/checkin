package httpapi

import (
	"net/http"

	"checkin/server/internal/domain"
)

func (a *maintenanceAPI) workshops(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).maintenance.Workshops(r.Context(), domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.WorkshopSummary]{items})
}

func (a *maintenanceAPI) createWorkshop(w http.ResponseWriter, r *http.Request) {
	var input domain.WorkshopInput
	if !decodeJSON(w, r, &input, "rating") {
		return
	}
	item, err := carRequest(r).maintenance.CreateWorkshop(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, item)
}

func (a *maintenanceAPI) updateWorkshop(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var patch struct {
		Name       *string            `json:"name"`
		MasterName *string            `json:"masterName"`
		Phone      *string            `json:"phone"`
		Address    *string            `json:"address"`
		Notes      *string            `json:"notes"`
		Rating     nullableField[int] `json:"rating"`
	}
	if !decodeJSON(w, r, &patch, "rating") {
		return
	}
	item, err := carRequest(r).maintenance.PatchWorkshop(r.Context(), id, func(input *domain.WorkshopInput) {
		for _, field := range []struct{ value, dest *string }{
			{patch.Name, &input.Name}, {patch.MasterName, &input.MasterName},
			{patch.Phone, &input.Phone}, {patch.Address, &input.Address}, {patch.Notes, &input.Notes},
		} {
			if field.value != nil {
				*field.dest = *field.value
			}
		}
		patch.Rating.apply(&input.Rating)
	})
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, item)
}

func (a *maintenanceAPI) deleteWorkshop(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).maintenance.DeleteWorkshop(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
