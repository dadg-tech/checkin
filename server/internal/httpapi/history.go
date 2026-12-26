package httpapi

import (
	"net/http"
	"time"

	"checkin/server/internal/domain"
)

func (a *garageAPI) carHistory(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	year := query.Get("year")
	if query.Has("year") {
		if date, err := time.Parse("2006", year); err != nil || date.Year() < 1 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите год в формате ГГГГ.", "year")
			return
		}
	}
	data, err := carRequest(r).garage.History(r.Context(), year)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Year           string                  `json:"year"`
		AvailableYears []string                `json:"availableYears"`
		Expenses       []expenseResponse       `json:"expenses"`
		ServiceLogs    []domain.ServiceLog     `json:"serviceLogs"`
		Readings       []domain.Reading        `json:"readings"`
		Issues         []domain.CarIssue       `json:"issues"`
		Inspections    []domain.Inspection     `json:"inspections"`
		Changeovers    []domain.TireChangeover `json:"changeovers"`
	}{
		Year: data.Year, AvailableYears: data.AvailableYears,
		Expenses: expenseListJSON(data.Expenses).Items, ServiceLogs: data.ServiceLogs,
		Readings: data.Readings, Issues: data.Issues, Inspections: data.Inspections, Changeovers: data.Changeovers,
	})
}
