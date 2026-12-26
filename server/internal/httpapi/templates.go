package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type templateResponse struct {
	domain.ExpenseTemplate
	Liters    *float64 `json:"liters"`
	CanManage bool     `json:"canManage"`
}

func templateJSON(r *http.Request, t domain.ExpenseTemplate) templateResponse {
	scope := carRequest(r)
	own := t.CreatedByUserID != nil && *t.CreatedByUserID == scope.ActorID
	return templateResponse{ExpenseTemplate: t, Liters: domain.Liters(t.LitersML),
		CanManage: scope.WritesAllowed && (scope.ActorID == scope.UserID || own)}
}

type templatePatch struct {
	RecurrenceKind  *string                       `json:"recurrenceKind"`
	RecurrenceDay   nullableField[int]            `json:"recurrenceDay"`
	RecurrenceMonth nullableField[int]            `json:"recurrenceMonth"`
	Name            *string                       `json:"name"`
	Category        *domain.Category              `json:"category"`
	Amount          nullableField[domain.Kopecks] `json:"amountKopecks"`
	Liters          nullableField[float64]        `json:"liters"`
	Comment         *string                       `json:"comment"`
}

func (p templatePatch) apply(t *domain.ExpenseTemplate) error {
	applyValue(&t.Name, p.Name)
	applyValue(&t.Category, p.Category)
	applyValue(&t.Comment, p.Comment)
	p.Amount.apply(&t.Amount)
	if p.Liters.Set {
		ml, err := domain.Milliliters(p.Liters.Value)
		if err != nil {
			return err
		}
		t.LitersML = ml
	}
	applyValue(&t.RecurrenceKind, p.RecurrenceKind)
	p.RecurrenceDay.apply(&t.RecurrenceDay)
	p.RecurrenceMonth.apply(&t.RecurrenceMonth)
	return nil
}

func (a *maintenanceAPI) templates(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).maintenance.Templates(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	response := make([]templateResponse, 0, len(items))
	for _, t := range items {
		response = append(response, templateJSON(r, t))
	}
	sendJSON(w, http.StatusOK, itemList[templateResponse]{response})
}

func (a *maintenanceAPI) createTemplate(w http.ResponseWriter, r *http.Request) {
	key := r.Header.Get("Idempotency-Key")
	if utf8.RuneCountInString(key) > 128 {
		sendError(w, http.StatusBadRequest, "validation_error", "Ключ записи должен содержать до 128 символов.", "Idempotency-Key")
		return
	}
	if key != "" {
		t, err := carRequest(r).maintenance.TemplateByKey(r.Context(), key)
		switch {
		case err == nil:
			sendJSON(w, http.StatusOK, templateJSON(r, t))
			return
		case !errors.Is(err, store.ErrNotFound):
			handleError(w, r, err)
			return
		}
	}
	var input templatePatch
	if !decodeJSON(w, r, &input, "amountKopecks", "liters", "recurrenceDay", "recurrenceMonth") {
		return
	}
	var t domain.ExpenseTemplate
	if err := input.apply(&t); err != nil {
		handleError(w, r, err)
		return
	}
	created, inserted, err := carRequest(r).maintenance.CreateTemplateWithKey(r.Context(), t, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	status := http.StatusOK
	if inserted {
		status = http.StatusCreated
	}
	sendJSON(w, status, templateJSON(r, created))
}

func (a *maintenanceAPI) updateTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	if !ok {
		return
	}
	var input templatePatch
	if !decodeJSON(w, r, &input, "amountKopecks", "liters", "recurrenceDay", "recurrenceMonth") {
		return
	}
	updated, err := carRequest(r).maintenance.UpdateTemplate(r.Context(), id, input.apply)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, templateJSON(r, updated))
}

func (a *maintenanceAPI) deleteTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).maintenance.DeleteTemplate(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func templateID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID шаблона.", "id")
		return 0, false
	}
	return id, true
}

func (a *maintenanceAPI) confirmRecurringTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	if !ok {
		return
	}
	key := r.Header.Get("Idempotency-Key")
	if strings.TrimSpace(key) == "" || utf8.RuneCountInString(key) > 128 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ записи до 128 символов.", "Idempotency-Key")
		return
	}
	dueDate, ok := recurringTemplateDueDate(w, r, false)
	if !ok {
		return
	}
	expenseID, created, err := carRequest(r).maintenance.ConfirmRecurringTemplate(r.Context(), id, key, dueDate, "", time.Now())
	if errors.Is(err, store.ErrIdempotencyConflict) {
		sendError(w, http.StatusConflict, "idempotency_conflict", "Ключ уже использован для другой даты платежа.", "Idempotency-Key")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
	}
	sendJSON(w, status, struct {
		ExpenseID int64 `json:"expenseId"`
	}{expenseID})
}

func (a *maintenanceAPI) skipRecurringTemplate(w http.ResponseWriter, r *http.Request) {
	id, ok := templateID(w, r)
	if !ok {
		return
	}
	dueDate, ok := recurringTemplateDueDate(w, r, true)
	if !ok {
		return
	}
	t, err := carRequest(r).maintenance.SkipRecurringTemplate(r.Context(), id, dueDate, "", time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, templateJSON(r, t))
}

func recurringTemplateDueDate(w http.ResponseWriter, r *http.Request, required bool) (string, bool) {
	var input struct {
		DueDate *string `json:"dueDate"`
	}
	if r.ContentLength != 0 && !decodeJSON(w, r, &input) {
		return "", false
	}
	if input.DueDate == nil {
		if required {
			handleError(w, r, domain.ValidateDate("dueDate", ""))
			return "", false
		}
		return "", true
	}
	if err := domain.ValidateDate("dueDate", *input.DueDate); err != nil {
		handleError(w, r, err)
		return "", false
	}
	return *input.DueDate, true
}
