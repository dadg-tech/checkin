package httpapi

import (
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

var reportMoscow = time.FixedZone("MSK", 3*60*60)

// latestCompletedReportMonth is the authoritative report month: the previous
// Moscow calendar month, regardless of the browser's or server process's zone.
func latestCompletedReportMonth(now time.Time) time.Time {
	local := now.In(reportMoscow)
	return time.Date(local.Year(), local.Month()-1, 1, 0, 0, 0, 0, time.UTC)
}

func (a *financeAPI) monthlyReport(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	local := time.Now().In(reportMoscow)
	latest := latestCompletedReportMonth(local)
	raw := strings.TrimSpace(r.URL.Query().Get("month"))
	month := latest
	if raw != "" {
		parsed, err := domain.ParseMonth(raw)
		if err != nil {
			handleError(w, r, err)
			return
		}
		// A report never presents an open Moscow month as completed.
		if !parsed.After(latest) {
			month = parsed
		}
	}
	report, err := scope.finance.MonthlyReport(r.Context(), month, local)
	if err != nil {
		handleError(w, r, err)
		return
	}
	history, err := scope.finance.MonthlyReportHistory(r.Context(), latest)
	if err != nil {
		handleError(w, r, err)
		return
	}
	currency, err := scope.finance.Currency(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Month          string `json:"month"`
		CompletedMonth string `json:"completedMonth"`
		Currency       string `json:"currency"`
		*store.MonthlyReport
		History []domain.MonthlyReportHistoryEntry `json:"history"`
	}{
		Month:          month.Format("2006-01"),
		CompletedMonth: latest.Format("2006-01"),
		Currency:       currency,
		MonthlyReport:  report,
		History:        history,
	})
}

func (a *maintenanceAPI) recommendations(w http.ResponseWriter, r *http.Request) {
	list, err := carRequest(r).maintenanceSchedule.Recommendations(r.Context(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	if list.Items == nil {
		list.Items = []domain.Recommendation{}
	}
	sendJSON(w, http.StatusOK, list)
}

func (a *maintenanceAPI) actRecommendation(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Key    string                      `json:"key"`
		Action domain.RecommendationAction `json:"action"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	key := strings.TrimSpace(input.Key)
	if key == "" || len(key) > 300 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите рекомендацию.", "key")
		return
	}
	if !input.Action.Valid() {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите действие: done, snooze или dismiss.", "action")
		return
	}
	now := time.Now()
	scope := carRequest(r)
	if err := scope.maintenanceSchedule.ActRecommendation(r.Context(), key, input.Action, now); err != nil {
		handleError(w, r, err)
		return
	}
	list, err := scope.maintenanceSchedule.Recommendations(r.Context(), now)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if list.Items == nil {
		list.Items = []domain.Recommendation{}
	}
	sendJSON(w, http.StatusOK, list)
}
