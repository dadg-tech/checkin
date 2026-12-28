package garagemcp

import (
	"context"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type assistantScenarioCatalog struct {
	Scenarios []ai.ScenarioDefinition `json:"scenarios"`
	Provider  string                  `json:"provider"`
}

type runAssistantScenarioInput struct {
	readCarInput
	ScenarioID string `json:"scenarioId" jsonschema:"Scenario ID returned by list_assistant_scenarios."`
}

func (a *adapter) registerAssistantScenarios(server *mcp.Server) {
	mcp.AddTool(server, readTool("list_assistant_scenarios", "List assistant scenarios",
		"List the fixed read-only owner-assistant scenarios: trip prep, fuel spike analysis, two-year forecast and resale readiness. This MCP tool uses a deterministic local summary and never calls an external AI provider."),
		func(context.Context, *mcp.CallToolRequest, struct{}) (*mcp.CallToolResult, assistantScenarioCatalog, error) {
			return nil, assistantScenarioCatalog{Scenarios: ai.ScenarioDefinitions(), Provider: "local"}, nil
		})
	addCarRead(server, a, readTool("run_assistant_scenario", "Run assistant scenario",
		"Run one fixed read-only assistant scenario over this car's garage data. Returns a deterministic local summary with clickable source record references; no data leaves Check-in and no records are created."), readAssistantScenario)
}

func readAssistantScenario(ctx context.Context, car garageCarReadStore, in runAssistantScenarioInput) (ai.ScenarioResult, error) {
	scenario := ai.ScenarioID(in.ScenarioID)
	if !ai.ValidScenarioID(scenario) {
		return ai.ScenarioResult{}, &domain.ValidationError{Field: "scenarioId", Message: "use an ID from list_assistant_scenarios"}
	}
	input, err := mcpScenarioContext(ctx, car)
	if err != nil {
		return ai.ScenarioResult{}, err
	}
	return ai.RunLocalScenario(scenario, input)
}

func mcpScenarioContext(ctx context.Context, repo garageCarReadStore) (ai.ScenarioContext, error) {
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
	input := ai.ScenarioContext{
		Today: today, CarID: car.ID, CarName: car.Name, CarSpec: car.Spec,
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
			ID: item.ID, Title: item.Title, Kind: string(item.Kind), Status: string(item.Status),
			DueDate: item.DueDate, DueOdometerKm: item.DueOdometerKm, EstimatedDueDate: item.EstimatedDueDate,
			ExpectedAmountKopecks: item.ExpectedAmountKopecks, DaysRemaining: item.DaysRemaining, KmRemaining: item.KmRemaining,
		})
	}
	for _, issue := range issues {
		if len(input.Issues) >= 60 {
			break
		}
		input.Issues = append(input.Issues, ai.ScenarioIssue{
			ID: issue.ID, Title: issue.Title, Severity: string(issue.Severity),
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
			ID: work.ID, Date: work.DoneDate, Kind: string(work.Kind), Title: work.Title,
			AmountKopecks: amount, OdometerKm: work.OdometerKm,
		})
	}
	return input, nil
}
