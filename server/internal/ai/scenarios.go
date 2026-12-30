package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

var ErrScenarioUnknown = errors.New("unknown assistant scenario")

type ScenarioID string

const (
	ScenarioTripPrep        ScenarioID = "trip_prep"
	ScenarioFuelSpike       ScenarioID = "fuel_spike_analysis"
	ScenarioTwoYearForecast ScenarioID = "two_year_forecast"
	ScenarioResaleReadiness ScenarioID = "resale_readiness"
)

type ScenarioDefinition struct {
	ID          ScenarioID `json:"id"`
	Title       string     `json:"title"`
	Description string     `json:"description"`
}

var scenarioDefinitions = []ScenarioDefinition{
	{
		ID: ScenarioTripPrep, Title: "Подготовка к поездке",
		Description: "Срочные работы, открытые проблемы и последние показания пробега перед выездом.",
	},
	{
		ID: ScenarioFuelSpike, Title: "Разбор роста расхода топлива",
		Description: "Сравнение текущего расхода и цен на топливо с предыдущим периодом.",
	},
	{
		ID: ScenarioTwoYearForecast, Title: "Прогноз расходов на два года",
		Description: "Ориентир по расходам на 12 и 24 месяца по истории записей без обязательств.",
	},
	{
		ID: ScenarioResaleReadiness, Title: "Готовность к продаже",
		Description: "История обслуживания, открытые проблемы и просроченные работы перед продажей.",
	},
}

// ScenarioDefinitions returns the fixed read-only catalog.
func ScenarioDefinitions() []ScenarioDefinition {
	out := make([]ScenarioDefinition, len(scenarioDefinitions))
	copy(out, scenarioDefinitions)
	return out
}

func ValidScenarioID(id ScenarioID) bool {
	for _, definition := range scenarioDefinitions {
		if definition.ID == id {
			return true
		}
	}
	return false
}

func scenarioDefinition(id ScenarioID) ScenarioDefinition {
	for _, definition := range scenarioDefinitions {
		if definition.ID == id {
			return definition
		}
	}
	return ScenarioDefinition{}
}

type ScenarioSource struct {
	SourceType string `json:"sourceType"`
	SourceID   int64  `json:"sourceId"`
	Label      string `json:"label"`
}

type ScenarioInsight struct {
	Text   string         `json:"text"`
	Source ScenarioSource `json:"source"`
}

type ScenarioResult struct {
	ScenarioID ScenarioID        `json:"scenarioId"`
	Title      string            `json:"title"`
	Summary    string            `json:"summary"`
	Insights   []ScenarioInsight `json:"insights"`
	Sources    []ScenarioSource  `json:"sources"`
	Provider   string            `json:"provider"`
}

type ScenarioMaintenance struct {
	ID                    int64
	Title                 string
	Kind                  string
	Status                string
	DueDate               *string
	DueOdometerKm         *int64
	EstimatedDueDate      *string
	ExpectedAmountKopecks *domain.Kopecks
	DaysRemaining         *int64
	KmRemaining           *int64
}

type ScenarioIssue struct {
	ID           int64
	Title        string
	Severity     string
	Status       string
	ReportedDate string
}

type ScenarioExpense struct {
	ID            int64
	Date          string
	Category      domain.Category
	AmountKopecks domain.Kopecks
	Refund        bool
	LitersML      *int64
	OdometerKm    *int64
}

type ScenarioReading struct {
	ID         int64
	Date       string
	OdometerKm int64
}

type ScenarioServiceLog struct {
	ID            int64
	Date          string
	Kind          string
	Title         string
	AmountKopecks *domain.Kopecks
	OdometerKm    *int64
}

// ScenarioContext carries only sanitized, read-only garage data. It must never
// contain the car name, VIN, plate, photos, private notes or locations.
type ScenarioContext struct {
	Today       string
	CarID       int64
	CarName     string
	CarSpec     string
	OdometerKm  int64
	Powertrain  string
	Currency    string
	FuelStats   domain.FuelStats
	Maintenance []ScenarioMaintenance
	Issues      []ScenarioIssue
	Expenses    []ScenarioExpense
	Readings    []ScenarioReading
	ServiceLogs []ScenarioServiceLog
}

// RunLocalScenario returns the deterministic self-hosted scenario summary.
// It never calls an external provider.
func RunLocalScenario(scenario ScenarioID, input ScenarioContext) (ScenarioResult, error) {
	if !ValidScenarioID(scenario) {
		return ScenarioResult{}, ErrScenarioUnknown
	}
	return buildLocalScenario(scenario, input), nil
}

func (s *Service) RunScenario(ctx context.Context, scope Scope, scenario ScenarioID, input ScenarioContext) (ScenarioResult, int64, error) {
	if !ValidScenarioID(scenario) {
		return ScenarioResult{}, 0, ErrScenarioUnknown
	}
	local := buildLocalScenario(scenario, input)
	if !s.HasAssistant() {
		return local, 0, nil
	}
	aiInput, allowed, err := buildScenarioAIInput(scenario, input)
	if err != nil {
		return ScenarioResult{}, 0, err
	}
	encoded, err := json.Marshal(aiInput)
	if err != nil {
		return ScenarioResult{}, 0, ErrUpstream
	}
	if ContainsDocumentPII(string(encoded)) || containsScenarioCarName(string(encoded), input.CarName) {
		return ScenarioResult{}, 0, ErrPIIRejected
	}
	spec := callSpec{
		feature: "assistant_scenario", model: s.config.AssistantModel,
		bucket: domain.AIQuotaText, timeout: 25 * time.Second,
	}
	var result ScenarioResult
	id, err := s.chatJSON(ctx, scope, spec, scenarioPrompt, string(encoded), 1200, func(raw []byte) error {
		var parsed scenarioAIOutput
		if decodeDocumentJSON(raw, &parsed) != nil {
			return ErrUpstream
		}
		parsed.Summary = sanitizeScenarioOutputText(parsed.Summary, input.CarName)
		if !validScenarioText(parsed.Summary, 600, input.CarName) || len(parsed.Insights) == 0 || len(parsed.Insights) > 5 {
			return ErrUpstream
		}
		insights := make([]ScenarioInsight, 0, len(parsed.Insights))
		for _, item := range parsed.Insights {
			text := sanitizeScenarioOutputText(item.Text, input.CarName)
			if !validScenarioText(text, 300, input.CarName) {
				return ErrUpstream
			}
			source, ok := allowed[scenarioSourceKey(item.SourceType, item.SourceID)]
			if !ok {
				return ErrUpstream
			}
			source.Label = sanitizeScenarioOutputText(source.Label, input.CarName)
			if source.Label == "" {
				source.Label = source.SourceType
			}
			insights = append(insights, ScenarioInsight{Text: text, Source: source})
		}
		result = ScenarioResult{
			ScenarioID: scenario, Title: scenarioDefinition(scenario).Title,
			Summary: parsed.Summary, Insights: insights, Provider: "ai",
		}
		result = sanitizeScenarioResult(result, input.CarName)
		return nil
	})
	if err != nil {
		return ScenarioResult{}, id, err
	}
	return result, id, nil
}

func scenarioSourceKey(kind string, id int64) string {
	return strings.TrimSpace(kind) + ":" + fmt.Sprintf("%d", id)
}
