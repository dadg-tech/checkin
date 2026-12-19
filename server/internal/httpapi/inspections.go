package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *API) inspectionTemplates(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.InspectionTemplates(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.InspectionTemplate]{items})
}

func (a *API) createInspectionTemplate(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input domain.Checklist
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	t, created, err := carRequest(r).repo.CreateInspectionTemplate(r.Context(), input, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), t)
}

func (a *API) updateInspectionTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	var input domain.Checklist
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	t, err := carRequest(r).repo.UpdateInspectionTemplate(r.Context(), domain.InspectionTemplate{ID: id, Checklist: input})
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, t)
}

func (a *API) deleteInspectionTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).repo.DeleteInspectionTemplate(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *API) inspections(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.Inspections(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Inspection]{items})
}

func (a *API) createInspection(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	var input struct {
		domain.Checklist
		TemplateID    int64  `json:"templateId"`
		FailedIndexes []*int `json:"failedIndexes"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	// Do not let JSON null silently become an issue for the first checklist item.
	var failed []int
	if input.FailedIndexes != nil {
		failed = make([]int, len(input.FailedIndexes))
		for i, index := range input.FailedIndexes {
			if index == nil {
				sendError(w, http.StatusBadRequest, "validation_error", "Укажите номер пункта.", "failedIndexes")
				return
			}
			failed[i] = *index
		}
	}
	t := domain.InspectionTemplate{ID: input.TemplateID, Checklist: input.Checklist}
	result, created, err := carRequest(r).repo.CreateInspection(r.Context(), t, failed, key)
	if errors.Is(err, store.ErrInspectionTemplateChanged) {
		sendError(w, http.StatusConflict, "inspection_template_changed", "Шаблон изменился. Откройте его заново и проверьте отметки.", "templateId")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), result)
}
