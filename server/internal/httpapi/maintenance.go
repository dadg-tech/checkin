package httpapi

import (
	"context"
	"net/http"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type maintenancePatch struct {
	AssignedUserID     nullableField[domain.UserID]  `json:"assignedUserId"`
	Kind               *domain.MaintenanceKind       `json:"kind"`
	Title              *string                       `json:"title"`
	Notes              *string                       `json:"notes"`
	IntervalMonths     nullableField[int64]          `json:"intervalMonths"`
	IntervalKm         nullableField[int64]          `json:"intervalKm"`
	LastDoneDate       nullableField[string]         `json:"lastDoneDate"`
	LastDoneOdometerKm nullableField[int64]          `json:"lastDoneOdometerKm"`
	DueDate            nullableField[string]         `json:"dueDate"`
	DueOdometerKm      nullableField[int64]          `json:"dueOdometerKm"`
	ExpectedAmount     nullableField[domain.Kopecks] `json:"expectedAmountKopecks"`
	RemindDaysBefore   *int64                        `json:"remindDaysBefore"`
	RemindKmBefore     *int64                        `json:"remindKmBefore"`
}

func decodeMaintenance(w http.ResponseWriter, r *http.Request, p any) bool {
	return decodeJSON(w, r, p, "intervalMonths", "intervalKm", "lastDoneDate", "lastDoneOdometerKm", "dueDate", "dueOdometerKm", "expectedAmountKopecks", "assignedUserId")
}

func (p maintenancePatch) apply(item *domain.MaintenanceItem) {
	changes := domain.MaintenanceChanges{
		Kind: p.Kind, Title: p.Title, Notes: p.Notes,
		RemindDaysBefore: p.RemindDaysBefore, RemindKmBefore: p.RemindKmBefore,
	}
	changes.Apply(item)
	if p.Title == nil {
		item.Title = strings.TrimSpace(item.Title)
	}
	p.IntervalMonths.apply(&item.IntervalMonths)
	p.IntervalKm.apply(&item.IntervalKm)
	p.LastDoneDate.apply(&item.LastDoneDate)
	p.LastDoneOdometerKm.apply(&item.LastDoneOdometerKm)
	p.DueDate.apply(&item.DueDate)
	p.DueOdometerKm.apply(&item.DueOdometerKm)
	p.ExpectedAmount.apply(&item.ExpectedAmountKopecks)
	p.AssignedUserID.apply(&item.AssignedUserID)
}

func (a *maintenanceAPI) maintenance(w http.ResponseWriter, r *http.Request) {
	repo := carRequest(r).maintenanceSchedule
	today := domain.Today()
	car, items, err := repo.Maintenance(r.Context(), today)
	if err != nil {
		handleError(w, r, err)
		return
	}
	history, err := repo.MaintenanceServiceHistory(r.Context(), today)
	if err != nil {
		handleError(w, r, err)
		return
	}
	subsystems, err := repo.SubsystemSummary(r.Context(), items)
	if err != nil {
		handleError(w, r, err)
		return
	}
	assignees, err := repo.MaintenanceAssignees(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	out := domain.MaintenanceOverview{
		Assignees:         assignees,
		OdometerKm:        car.OdometerKm,
		OdometerUpdatedAt: car.OdometerUpdatedAt,
		Items:             items,
		ServiceHistory:    history,
		Subsystems:        &subsystems,
	}
	for _, item := range items {
		if item.Status != domain.MaintenanceOK {
			out.UrgentCount++
		}
		if item.Status == domain.MaintenanceOverdue {
			out.OverdueCount++
		}
	}
	sendJSON(w, http.StatusOK, out)
}

func (a *maintenanceAPI) createMaintenance(w http.ResponseWriter, r *http.Request) {
	var input struct {
		maintenancePatch
		Zones       []domain.ServiceZone `json:"zones"`
		Unscheduled bool                 `json:"unscheduled"`
	}
	if !decodeMaintenance(w, r, &input) {
		return
	}
	var kind domain.MaintenanceKind
	applyValue(&kind, input.Kind)
	item := domain.NewMaintenance(kind)
	input.apply(&item)
	repo := carRequest(r).maintenanceSchedule
	create := repo.CreateMaintenance
	if input.Unscheduled {
		create = repo.CreateUnscheduledMaintenance
	}
	item, err := create(r.Context(), item, domain.Today(), input.Zones...)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, item)
}

func (a *maintenanceAPI) updateMaintenance(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input maintenancePatch
	if !decodeMaintenance(w, r, &input) {
		return
	}
	repo := carRequest(r).maintenanceSchedule
	var item domain.MaintenanceItem
	var err error
	if input.AssignedUserID.Set && input == (maintenancePatch{AssignedUserID: input.AssignedUserID}) {
		item, err = repo.AssignMaintenance(r.Context(), id, input.AssignedUserID.Value, domain.Today())
	} else {
		item, err = repo.UpdateMaintenance(r.Context(), id, domain.Today(), input.apply)
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, item)
}

func (a *maintenanceAPI) deleteMaintenance(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).maintenanceSchedule.DeleteMaintenance(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) postponeMaintenance(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input domain.PostponeMaintenanceInput
	if !decodeJSON(w, r, &input, "dueDate", "dueOdometerKm") {
		return
	}
	item, err := carRequest(r).maintenanceSchedule.PostponeMaintenance(r.Context(), id, input, domain.Today())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, item)
}

type serviceLogResponse struct {
	Log     domain.ServiceLog `json:"log"`
	Expense *expenseResponse  `json:"expense"`
	Car     carResponse       `json:"car"`
}

func (a *maintenanceAPI) serviceLogJSON(ctx context.Context, result store.ServiceLogResult) serviceLogResponse {
	out := serviceLogResponse{Log: result.Log, Car: a.carJSON(ctx, result.Car)}
	if result.Expense != nil {
		expense := expenseJSON(*result.Expense)
		out.Expense = &expense
	}
	return out
}

func (a *maintenanceAPI) completeMaintenance(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	today := domain.Today()
	input := domain.CompleteMaintenanceInput{WorkInput: domain.WorkInput{DoneDate: today}}
	staged, ok := a.decodeWithAttachment(w, r, &input, "odometerKm", "amountKopecks", "nextDueDate", "nextDueOdometerKm")
	if !ok {
		return
	}
	keepStaged := false
	if staged != nil {
		defer func() {
			if !keepStaged {
				a.media.removeFiles(carRequest(r).CarScope, []string{staged.FilePath})
			}
		}()
	}

	result, created, err := carRequest(r).maintenanceSchedule.CompleteMaintenance(r.Context(), id, input, key, today, staged)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if created {
		keepStaged = true
	}

	sendJSON(w, creationStatus(created), struct {
		serviceLogResponse
		Item domain.MaintenanceItem `json:"item"`
	}{a.serviceLogJSON(r.Context(), result.ServiceLogResult), result.Item})
}

func (a *maintenanceAPI) serviceLogs(w http.ResponseWriter, r *http.Request) {
	logs, err := carRequest(r).maintenanceSchedule.ServiceLogs(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.ServiceLog]{logs})
}

func (a *maintenanceAPI) serviceBook(w http.ResponseWriter, r *http.Request) {
	book, err := carRequest(r).maintenanceSchedule.ServiceBook(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	presented := a.carJSON(r.Context(), domain.Car{
		ID: int64(scope.CarID), PhotoPath: book.Car.PhotoPath, PhotoUpdatedAt: book.Car.PhotoUpdatedAt,
		BodyCode: book.Car.BodyCode, CoverCatalogID: book.Car.CoverCatalogID, CoverSource: book.Car.CoverSource,
	})
	book.Car.BodyCode = presented.BodyCode
	book.Car.CoverCatalogID = presented.CoverCatalogID
	book.Car.CoverSource = presented.CoverSource
	book.Car.CoverURL = presented.CoverURL
	book.Car.CoverShareURL = presented.CoverShareURL
	sendJSON(w, http.StatusOK, book)
}

func (a *maintenanceAPI) createServiceLog(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	input := domain.CreateServiceLogInput{WorkInput: domain.WorkInput{DoneDate: domain.Today()}, Kind: domain.LogService}
	if !decodeJSON(w, r, &input, "odometerKm", "amountKopecks", "maintenanceItemId") {
		return
	}
	result, created, err := carRequest(r).maintenanceSchedule.CreateServiceLog(r.Context(), input, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), a.serviceLogJSON(r.Context(), result))
}

func (a *maintenanceAPI) deleteServiceLog(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	paths, err := carRequest(r).maintenanceSchedule.DeleteServiceLogWithAttachments(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, paths)
	w.WriteHeader(http.StatusNoContent)
}

func recordID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID записи.", "id")
		return 0, false
	}
	return id, true
}

func requestIdempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key := r.Header.Get("Idempotency-Key")
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		handleError(w, r, err)
		return "", false
	}
	return key, true
}

func requiredIdempotencyKey(w http.ResponseWriter, r *http.Request) (string, bool) {
	key, ok := requestIdempotencyKey(w, r)
	if ok && strings.TrimSpace(key) == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ записи.", "Idempotency-Key")
		return "", false
	}
	return key, ok
}

func creationStatus(created bool) int {
	if created {
		return http.StatusCreated
	}
	return http.StatusOK
}
