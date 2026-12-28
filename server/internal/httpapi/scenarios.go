package httpapi

import (
	"errors"
	"net/http"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func (a *aiAPI) assistantScenarios(w http.ResponseWriter, r *http.Request) {
	available := a.ai.HasAssistant() && a.aiAvailable(r, false)
	response := struct {
		Scenarios   []ai.ScenarioDefinition `json:"scenarios"`
		AIAvailable bool                    `json:"aiAvailable"`
		Provider    string                  `json:"provider,omitempty"`
	}{
		Scenarios:   ai.ScenarioDefinitions(),
		AIAvailable: available,
	}
	if available {
		response.Provider = a.ai.AssistantHost()
	}
	sendJSON(w, http.StatusOK, response)
}

func (a *aiAPI) runAssistantScenario(w http.ResponseWriter, r *http.Request) {
	scenario := ai.ScenarioID(r.PathValue("scenarioId"))
	if !ai.ValidScenarioID(scenario) {
		sendError(w, http.StatusNotFound, "scenario_not_found", "Сценарий не найден.", "")
		return
	}
	var request struct {
		Consent bool `json:"consent"`
	}
	if r.ContentLength != 0 && !decodeJSON(w, r, &request) {
		return
	}
	if a.ai.HasAssistant() {
		if !a.requireAIClub(w, r) {
			return
		}
		if !request.Consent {
			sendError(w, http.StatusBadRequest, "validation_error", "Подтвердите отправку обезличенных данных для обработки ИИ.", "consent")
			return
		}
	}
	input, err := loadScenarioContext(r)
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.ai.RunScenario(r.Context(), aiScope(r), scenario, input)
	var validation *domain.ValidationError
	switch {
	case err == nil:
		sendJSON(w, http.StatusOK, result)
	case errors.Is(err, ai.ErrScenarioUnknown):
		sendError(w, http.StatusNotFound, "scenario_not_found", "Сценарий не найден.", "")
	case errors.As(err, &validation):
		handleError(w, r, err)
	case errors.Is(err, ai.ErrPIIRejected):
		sendError(w, http.StatusBadRequest, "validation_error", "Удалите VIN, госномер, контакты и ссылки перед отправкой.", "")
	case sendAIQuotaError(w, err):
	case errors.Is(err, ai.ErrRateLimited):
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "ai_rate_limit", "Слишком много запросов. Подождите минуту.", "")
	case errors.Is(err, ai.ErrBusy):
		sendError(w, http.StatusTooManyRequests, "ai_busy", "Сервис занят. Повторите позже.", "")
	case errors.Is(err, ai.ErrDisabled):
		sendError(w, http.StatusServiceUnavailable, "ai_disabled", "ИИ не подключён.", "")
	default:
		sendError(w, http.StatusBadGateway, "ai_unavailable", "ИИ не ответил. Попробуйте позже.", "")
	}
}

func loadScenarioContext(r *http.Request) (ai.ScenarioContext, error) {
	ctx := r.Context()
	repo := carRequest(r).aiCar
	today := domain.Today()
	car, maintenance, err := repo.Maintenance(ctx, today)
	if err != nil {
		return ai.ScenarioContext{}, err
	}
	issues, err := repo.Issues(ctx, "all")
	if err != nil {
		return ai.ScenarioContext{}, err
	}
	from := time.Now().AddDate(-2, 0, 0).Format(time.DateOnly)
	expenses, err := repo.ExpensesForExport(ctx, "", from, today, nil)
	if err != nil {
		return ai.ScenarioContext{}, err
	}
	readings, err := repo.Readings(ctx)
	if err != nil {
		return ai.ScenarioContext{}, err
	}
	book, err := repo.ServiceBook(ctx)
	if err != nil {
		return ai.ScenarioContext{}, err
	}
	sanitize := func(text string) string {
		return withoutCarIdentifiers(text, car.Name, car.VIN, car.Plate)
	}
	input := ai.ScenarioContext{
		Today: today, CarID: int64(car.ID), CarName: car.Name, CarSpec: sanitize(car.Spec),
		OdometerKm: car.OdometerKm, Powertrain: string(car.Powertrain),
		Currency: car.Currency, FuelStats: car.FuelStats,
	}
	if input.Currency == "" {
		input.Currency = "RUB"
	}
	for _, item := range maintenance {
		if len(input.Maintenance) >= 60 {
			break
		}
		input.Maintenance = append(input.Maintenance, ai.ScenarioMaintenance{
			ID: item.ID, Title: sanitize(item.Title), Kind: string(item.Kind), Status: string(item.Status),
			DueDate: item.DueDate, DueOdometerKm: item.DueOdometerKm, EstimatedDueDate: item.EstimatedDueDate,
			ExpectedAmountKopecks: item.ExpectedAmountKopecks, DaysRemaining: item.DaysRemaining, KmRemaining: item.KmRemaining,
		})
	}
	for _, issue := range issues {
		if len(input.Issues) >= 60 {
			break
		}
		input.Issues = append(input.Issues, ai.ScenarioIssue{
			ID: issue.ID, Title: sanitize(issue.Title), Severity: string(issue.Severity),
			Status: string(issue.Status), ReportedDate: issue.ReportedDate,
		})
	}
	for _, expense := range expenses {
		if len(input.Expenses) >= 700 {
			break
		}
		input.Expenses = append(input.Expenses, ai.ScenarioExpense{
			ID: expense.ID, Date: expense.Date, Category: expense.Category,
			AmountKopecks: expense.Amount, Refund: expense.RefundOfExpenseID != nil || expense.IsRefund,
			LitersML: expense.LitersML, OdometerKm: expense.OdometerKm,
		})
	}
	for _, reading := range readings {
		if reading.RecordedDate < from {
			continue
		}
		if len(input.Readings) >= 500 {
			break
		}
		input.Readings = append(input.Readings, ai.ScenarioReading{
			ID: reading.ID, Date: reading.RecordedDate, OdometerKm: reading.OdometerKm,
		})
	}
	for _, work := range book.Works {
		if work.DoneDate < from {
			continue
		}
		if len(input.ServiceLogs) >= 300 {
			break
		}
		amount := work.AmountKopecks
		if amount == nil {
			amount = work.PublishedAmount
		}
		input.ServiceLogs = append(input.ServiceLogs, ai.ScenarioServiceLog{
			ID: work.ID, Date: work.DoneDate, Kind: string(work.Kind), Title: sanitize(work.Title),
			AmountKopecks: amount, OdometerKm: work.OdometerKm,
		})
	}
	return input, nil
}
