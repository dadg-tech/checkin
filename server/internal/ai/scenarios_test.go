package ai

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/domain"
)

type scenarioQuota struct{}

func (scenarioQuota) ReserveAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int, string) (bool, error) {
	return true, nil
}
func (scenarioQuota) RefundAIQuota(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, string) error {
	return nil
}
func (scenarioQuota) AIQuotaStatus(context.Context, domain.UserID, domain.CarID, domain.AIQuotaBucket, string, int) (domain.AIQuotaState, error) {
	return domain.AIQuotaState{}, nil
}

type scenarioMetrics struct{}

func (scenarioMetrics) RecordAICallMetric(context.Context, domain.AICallMetric) (int64, error) {
	return 1, nil
}

func scenarioProvider(t *testing.T, body func() string, requests *atomic.Int32) *Service {
	t.Helper()
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if requests != nil {
			requests.Add(1)
		}
		_, _ = io.ReadAll(r.Body)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, mustJSON(t, body()))
	}))
	t.Cleanup(service.Close)
	return New(Config{BaseURL: service.URL + "/v1/", APIKey: "test-key", AssistantModel: "test-model"}, scenarioQuota{}, scenarioMetrics{})
}

func mustJSON(t *testing.T, value any) string {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func providerResponse(t *testing.T, content any) string {
	t.Helper()
	return fmt.Sprintf(`{"choices":[{"message":{"content":%s}}]}`, mustJSON(t, mustJSON(t, content)))
}

func sampleScenarioContext() ScenarioContext {
	due := "2026-02-01"
	amount := domain.Kopecks(500000)
	liters := int64(45000)
	return ScenarioContext{
		Today: "2026-12-28", CarID: 42, CarSpec: "X5 xDrive40i WBA5V71000A123456", OdometerKm: 84000, Powertrain: "ice", Currency: "RUB",
		FuelStats: domain.FuelStats{},
		Maintenance: []ScenarioMaintenance{{
			ID: 5, Title: "Замена масла, звонить +7 (999) 555-55-55", Status: "overdue", DueDate: &due,
			ExpectedAmountKopecks: &amount,
		}},
		Issues: []ScenarioIssue{{ID: 6, Title: "Стук в подвеске", Severity: "high", Status: "open", ReportedDate: "2026-11-01"}},
		Expenses: []ScenarioExpense{
			{ID: 9, Date: "2026-12-10", Category: domain.Fuel, AmountKopecks: 300000, LitersML: &liters},
			{ID: 10, Date: "2026-01-10", Category: domain.Service, AmountKopecks: amount},
		},
		Readings:    []ScenarioReading{{ID: 11, Date: "2026-12-01", OdometerKm: 84000}},
		ServiceLogs: []ScenarioServiceLog{{ID: 12, Date: "2026-11-20", Kind: "repair", Title: "Замена радиатора", AmountKopecks: &amount}},
	}
}

func TestScenarioCatalogLocalFallbackAndGrounding(t *testing.T) {
	t.Parallel()
	definitions := ScenarioDefinitions()
	if len(definitions) != 4 {
		t.Fatalf("scenario definitions = %d", len(definitions))
	}
	want := map[ScenarioID]bool{
		ScenarioTripPrep: true, ScenarioFuelSpike: true, ScenarioTwoYearForecast: true, ScenarioResaleReadiness: true,
	}
	for _, definition := range definitions {
		if !want[definition.ID] || definition.Title == "" || definition.Description == "" {
			t.Fatalf("definition = %+v", definition)
		}
	}
	input := sampleScenarioContext()
	var service *Service
	for _, definition := range definitions {
		result, id, err := service.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, definition.ID, input)
		if err != nil || id != 0 {
			t.Fatalf("%s local fallback: id=%d err=%v", definition.ID, id, err)
		}
		if result.Provider != "local" || result.ScenarioID != definition.ID || result.Summary == "" || len(result.Insights) == 0 || len(result.Sources) == 0 {
			t.Fatalf("%s result = %+v", definition.ID, result)
		}
		for _, insight := range result.Insights {
			if insight.Text == "" || insight.Source.SourceType == "" || insight.Source.SourceID == 0 || insight.Source.Label == "" {
				t.Fatalf("%s ungrounded insight = %+v", definition.ID, insight)
			}
			if ContainsDocumentPII(insight.Text) || ContainsDocumentPII(insight.Source.Label) {
				t.Fatalf("%s PII leaked: %+v", definition.ID, insight)
			}
		}
	}
	if _, _, err := service.RunScenario(t.Context(), Scope{}, "unknown", input); !errors.Is(err, ErrScenarioUnknown) {
		t.Fatalf("unknown scenario error = %v", err)
	}
}

func TestRunScenarioExternalAIPromptHasNoPIIOrAmountsAndResolvesSources(t *testing.T) {
	t.Parallel()
	var captured string
	var requests atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct {
				Role    string
				Content string
			}
		}
		if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Messages) != 2 {
			t.Errorf("provider payload: %s", raw)
		}
		captured = payload.Messages[1].Content
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, providerResponse(t, map[string]any{
			"summary": "Просрочена замена масла; проверьте подвеску.",
			"insights": []map[string]any{
				{"text": "Замена масла просрочена.", "sourceType": "maintenance", "sourceId": 5},
				{"text": "Есть открытая проблема.", "sourceType": "issue", "sourceId": 6},
			},
		}))
	}))
	defer service.Close()
	aiService := New(Config{BaseURL: service.URL + "/v1/", APIKey: "test-key", AssistantModel: "test-model"}, scenarioQuota{}, scenarioMetrics{})
	result, id, err := aiService.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, ScenarioTripPrep, sampleScenarioContext())
	if err != nil {
		t.Fatal(err)
	}
	if requests.Load() != 1 || id <= 0 || result.Provider != "ai" || result.Summary == "" || len(result.Insights) != 2 || len(result.Sources) != 2 {
		t.Fatalf("result = %+v id=%d requests=%d", result, id, requests.Load())
	}
	if result.Insights[0].Source.SourceID != 5 || result.Insights[0].Source.SourceType != "maintenance" || result.Insights[1].Source.SourceID != 6 {
		t.Fatalf("sources = %+v", result.Insights)
	}
	for _, secret := range []string{"WBA5V71000A123456", "А123МТ116", "+7 (999)", "555-55-55", "300000", "500000", "3 000", "5 000", "Лукойл"} {
		if strings.Contains(captured, secret) {
			t.Fatalf("AI prompt leaked %q: %s", secret, captured)
		}
	}
	if ContainsDocumentPII(captured) {
		t.Fatalf("AI prompt contains PII: %s", captured)
	}
}

func TestRunScenarioRedactsCarNameAndFreeTextTitlesBeforeProvider(t *testing.T) {
	t.Parallel()
	var captured string
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct{ Role, Content string }
		}
		_ = json.Unmarshal(raw, &payload)
		if len(payload.Messages) == 2 {
			captured = payload.Messages[1].Content
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, providerResponse(t, map[string]any{
			"summary": "Владелец Иван Петров, звонить +7 (999) 555-55-55, адрес: Москва, ул. Тверская 1",
			"insights": []map[string]any{
				{"text": "Владелец Иван Петров; адрес: Москва, ул. Тверская 1", "sourceType": "maintenance", "sourceId": 5},
			},
		}))
	}))
	defer service.Close()
	aiService := New(Config{BaseURL: service.URL + "/v1/", APIKey: "test-key", AssistantModel: "test-model"}, scenarioQuota{}, scenarioMetrics{})
	input := sampleScenarioContext()
	input.CarName = "Иван Петров"
	input.CarSpec = "BMW X5, Иван Петров"
	input.Maintenance[0].Title = "Замена масла Иван Петров, адрес: Москва, ул. Тверская 1, +7 (999) 555-55-55"
	input.Issues[0].Title = "Стук в подвеске, Иван Петров"
	input.ServiceLogs[0].Title = "Замена радиатора Иван Петров"
	result, _, err := aiService.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, ScenarioTripPrep, input)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"Иван Петров", "Замена масла", "Тверская", "555-55-55", "Замена радиатора", "Стук в подвеске", "адрес:"} {
		if strings.Contains(captured, secret) {
			t.Fatalf("AI prompt leaked free text or PII %q: %s", secret, captured)
		}
	}
	if ContainsDocumentPII(captured) {
		t.Fatalf("AI prompt contains PII: %s", captured)
	}
	raw, _ := json.Marshal(result)
	for _, secret := range []string{"Иван Петров", "Замена масла", "Тверская", "555-55-55", "адрес:"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("AI response leaked %q: %s", secret, raw)
		}
	}
	if ContainsDocumentPII(result.Summary) || ContainsDocumentPII(result.Insights[0].Text) {
		t.Fatalf("AI response retains PII: %+v", result)
	}
	if result.Insights[0].Source.Label != "Работа обслуживания #5" {
		t.Fatalf("source label = %q", result.Insights[0].Source.Label)
	}
}

func TestRunScenarioRedactsOutputAndRejectsUngroundedSources(t *testing.T) {
	t.Parallel()
	var reply any
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, providerResponse(t, reply))
	}))
	defer service.Close()
	aiService := New(Config{BaseURL: service.URL + "/v1/", APIKey: "test-key", AssistantModel: "test-model"}, scenarioQuota{}, scenarioMetrics{})

	reply = map[string]any{
		"summary": "Владелец WBA5V71000A123456, звонить +7 (999) 555-55-55",
		"insights": []map[string]any{
			{"text": "Проверьте подвеску.", "sourceType": "issue", "sourceId": 6},
		},
	}
	result, _, err := aiService.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, ScenarioTripPrep, sampleScenarioContext())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(result.Summary, "WBA5V71000A123456") || strings.Contains(result.Summary, "555-55-55") || ContainsDocumentPII(result.Summary) {
		t.Fatalf("AI output PII not redacted: %q", result.Summary)
	}
	if !strings.Contains(result.Summary, "скрыто") {
		t.Fatalf("redaction marker missing: %q", result.Summary)
	}

	reply = map[string]any{
		"summary": "Совет без опоры на запись.",
		"insights": []map[string]any{
			{"text": "Выдуманная запись.", "sourceType": "expense", "sourceId": 999999},
		},
	}
	if _, _, err := aiService.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, ScenarioTripPrep, sampleScenarioContext()); !errors.Is(err, ErrUpstream) {
		t.Fatalf("ungrounded source error = %v", err)
	}

	reply = map[string]any{"summary": "", "insights": []map[string]any{}}
	if _, _, err := aiService.RunScenario(t.Context(), Scope{UserID: 1, CarID: 42}, ScenarioTripPrep, sampleScenarioContext()); !errors.Is(err, ErrUpstream) {
		t.Fatalf("invalid output error = %v", err)
	}
}

func TestTwoYearForecastIncludesExpensesDatedToday(t *testing.T) {
	t.Parallel()
	input := ScenarioContext{
		Today: "2026-12-28", CarID: 42, Currency: "RUB",
		Expenses: []ScenarioExpense{{ID: 1, Date: "2026-12-28", Category: domain.Fuel, AmountKopecks: 100000}},
	}
	result := ScenarioResult{}
	buildTwoYearForecast(&result, input)
	if !strings.Contains(result.Summary, "1000,00 ₽") || !strings.Contains(result.Summary, "2000,00 ₽") {
		t.Fatalf("summary = %q, want non-zero 12 and 24 month forecast from today's expense", result.Summary)
	}
}
