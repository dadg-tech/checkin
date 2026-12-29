package httpapi

import (
	"net/http"
	"strings"

	"checkin/server/internal/domain"
)

type issuePatch struct {
	Title              *string               `json:"title"`
	Description        *string               `json:"description"`
	Severity           *domain.IssueSeverity `json:"severity"`
	ReportedDate       *string               `json:"reportedDate"`
	ReportedOdometerKm nullableField[int64]  `json:"reportedOdometerKm"`
	MaintenanceItemID  nullableField[int64]  `json:"maintenanceItemId"`
}

func decodeIssue(w http.ResponseWriter, r *http.Request, p any) bool {
	return decodeJSON(w, r, p, "reportedOdometerKm", "maintenanceItemId")
}

func (p issuePatch) apply(issue *domain.CarIssue) {
	changes := domain.IssueChanges{
		Title: p.Title, Description: p.Description, Severity: p.Severity, ReportedDate: p.ReportedDate,
	}
	changes.Apply(issue)
	if p.Title == nil {
		issue.Title = strings.TrimSpace(issue.Title)
	}
	p.ReportedOdometerKm.apply(&issue.ReportedOdometerKm)
	p.MaintenanceItemID.apply(&issue.MaintenanceItemID)
}

func (a *maintenanceAPI) issues(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).issuesInspections.Issues(r.Context(), r.URL.Query().Get("status"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.CarIssue]{items})
}

func (a *maintenanceAPI) createIssue(w http.ResponseWriter, r *http.Request) {
	var input struct {
		issuePatch
		Zones []domain.ServiceZone `json:"zones"`
	}
	if !decodeIssue(w, r, &input) {
		return
	}
	issue := domain.CarIssue{Severity: domain.SeverityMedium, ReportedDate: domain.Today()}
	input.apply(&issue)
	issue, err := carRequest(r).issuesInspections.CreateIssue(r.Context(), issue, input.Zones...)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, issue)
}

func (a *maintenanceAPI) updateIssue(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input issuePatch
	if !decodeIssue(w, r, &input) {
		return
	}
	issue, err := carRequest(r).issuesInspections.UpdateIssue(r.Context(), id, input.apply)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, issue)
}

func (a *maintenanceAPI) deleteIssue(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).issuesInspections.DeleteIssue(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *maintenanceAPI) resolveIssue(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}

	today := domain.Today()
	input := struct {
		domain.WorkInput
		MaintenanceItemID *int64               `json:"maintenanceItemId"`
		IntervalMonths    nullableField[int64] `json:"intervalMonths"`
		IntervalKm        nullableField[int64] `json:"intervalKm"`
	}{WorkInput: domain.WorkInput{DoneDate: today}}
	if !decodeJSON(w, r, &input, "odometerKm", "amountKopecks", "maintenanceItemId", "intervalMonths", "intervalKm") {
		return
	}
	result, created, err := carRequest(r).issuesInspections.ResolveIssue(r.Context(), id, domain.ResolveIssueInput{
		WorkInput: input.WorkInput, MaintenanceItemID: input.MaintenanceItemID,
		IntervalMonths: input.IntervalMonths.Value, IntervalKm: input.IntervalKm.Value,
		IntervalMonthsSet: input.IntervalMonths.Set, IntervalKmSet: input.IntervalKm.Set,
	}, key, today)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), struct {
		serviceLogResponse
		Issue           domain.CarIssue         `json:"issue"`
		MaintenanceItem *domain.MaintenanceItem `json:"maintenanceItem"`
	}{a.serviceLogJSON(r.Context(), result.ServiceLogResult), result.Issue, result.MaintenanceItem})
}
