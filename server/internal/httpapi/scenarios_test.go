package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func seedScenarioData(t *testing.T, garage fixture, carID int64) int64 {
	t.Helper()
	ctx := t.Context()
	if _, err := garage.db.DB.ExecContext(ctx, "UPDATE cars SET name = 'Секретное имя', plate = 'А123МТ116', vin = 'WBA5V71000A123456', odometer_km = 84000 WHERE id = ?", carID); err != nil {
		t.Fatal(err)
	}
	var maintenanceID int64
	if err := garage.db.DB.QueryRowContext(ctx, `INSERT INTO maintenance_items (car_id, kind, title, notes, due_date, due_odometer_km, remind_days_before, remind_km_before, created_at, updated_at) VALUES (?, 'service', 'Замена масла +7 (999) 555-55-55', 'личная заметка', '2020-01-01', 90000, 14, 1000, '', '') RETURNING id`, carID).Scan(&maintenanceID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(ctx, "INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, liters_ml, comment, created_at, updated_at) VALUES (?, ?, 'fuel', 300000, 45000, 'Лукойл, секретная заметка', '', '')", carID, domain.Today()); err != nil {
		t.Fatal(err)
	}
	return maintenanceID
}

func TestAssistantScenariosLocalFallbackSelfHost(t *testing.T) {
	t.Parallel()
	garage := openOpenAIGarage(t, nil)
	owner := devLogin(t, garage.handler)
	carID := int64(listCars(t, garage.handler, owner)[0].ID)
	seedScenarioData(t, garage, carID)
	path := fmt.Sprintf("/api/v1/cars/%d/assistant/scenarios", carID)

	catalog := response[struct {
		Scenarios   []ai.ScenarioDefinition `json:"scenarios"`
		AIAvailable bool                    `json:"aiAvailable"`
		Provider    string                  `json:"provider"`
	}](t, request(garage.handler, "GET", path, "", owner), http.StatusOK)
	if len(catalog.Scenarios) != 4 || catalog.AIAvailable || catalog.Provider != "" {
		t.Fatalf("catalog = %+v", catalog)
	}
	for _, scenario := range catalog.Scenarios {
		run := path + "/" + string(scenario.ID) + "/run"
		result := response[ai.ScenarioResult](t, request(garage.handler, "POST", run, "", owner), http.StatusOK)
		if result.Provider != "local" || result.ScenarioID != scenario.ID || result.Summary == "" || len(result.Insights) == 0 || len(result.Sources) == 0 {
			t.Fatalf("%s result = %+v", scenario.ID, result)
		}
		for _, insight := range result.Insights {
			if insight.Source.SourceType == "" || insight.Source.SourceID == 0 || insight.Source.Label == "" {
				t.Fatalf("%s ungrounded = %+v", scenario.ID, insight)
			}
		}
		raw, _ := json.Marshal(result)
		for _, secret := range []string{"WBA5V71000A123456", "А123МТ116", "Секретное имя", "+7 (999)", "555-55-55", "секретная заметка", "личная заметка"} {
			if strings.Contains(string(raw), secret) {
				t.Fatalf("%s leaked %q: %s", scenario.ID, secret, raw)
			}
		}
	}
	requireStatus(t, request(garage.handler, "POST", path+"/unknown/run", "", owner), http.StatusNotFound)
	requireStatus(t, request(garage.handler, "GET", path, "", nil), http.StatusUnauthorized)
}

func TestAssistantScenariosReadOnlyActors(t *testing.T) {
	t.Parallel()
	garage := openOpenAIGarage(t, nil)
	owner := devLogin(t, garage.handler)
	carID := int64(listCars(t, garage.handler, owner)[0].ID)
	seedScenarioData(t, garage, carID)
	path := fmt.Sprintf("/api/v1/cars/%d/assistant/scenarios/trip_prep/run", carID)

	editor := loginAs(t, garage.handler, 991123)
	grantCarEditor(t, garage, domain.CarID(carID), ownerID, 991123)
	editorResult := response[ai.ScenarioResult](t, request(garage.handler, "POST", path, "", editor), http.StatusOK)
	if editorResult.Provider != "local" || editorResult.Summary == "" || len(editorResult.Insights) == 0 {
		t.Fatalf("family editor result = %+v", editorResult)
	}

	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE users SET whitelisted = 0, channel_member = 0, has_joined_channel = 1 WHERE telegram_id = ?`, ownerID); err != nil {
		t.Fatal(err)
	}
	ownerResult := response[ai.ScenarioResult](t, request(garage.handler, "POST", path, "", owner), http.StatusOK)
	if ownerResult.Provider != "local" || ownerResult.Summary == "" || len(ownerResult.Insights) == 0 {
		t.Fatalf("read-only owner result = %+v", ownerResult)
	}
}

func TestAssistantScenariosExternalAIRequiresConsentAndRedacts(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	var captured atomic.Value
	var maintenanceID atomic.Int64
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Messages []struct{ Role, Content string }
		}
		if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Messages) != 2 {
			t.Errorf("provider payload: %s", raw)
		} else {
			captured.Store(payload.Messages[1].Content)
		}
		content := fmt.Sprintf(`{"summary":"Просрочена замена масла.","insights":[{"text":"Замена масла просрочена.","sourceType":"maintenance","sourceId":%d}]}`, maintenanceID.Load())
		encoded, _ := json.Marshal(content)
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%s}}]}`, encoded)
	}))
	defer upstream.Close()
	garage := openOpenAIGarage(t, assistantSettings(upstream.URL))
	owner := devLogin(t, garage.handler)
	carID := int64(listCars(t, garage.handler, owner)[0].ID)
	maintenanceID.Store(seedScenarioData(t, garage, carID))
	path := fmt.Sprintf("/api/v1/cars/%d/assistant/scenarios/trip_prep/run", carID)
	requireStatus(t, request(garage.handler, "POST", path, `{"consent":false}`, owner), http.StatusBadRequest)
	if calls.Load() != 0 {
		t.Fatal("provider called without consent")
	}
	result := response[ai.ScenarioResult](t, request(garage.handler, "POST", path, `{"consent":true}`, owner), http.StatusOK)
	if calls.Load() != 1 || result.Provider != "ai" || result.Summary == "" || len(result.Insights) != 1 || result.Insights[0].Source.SourceID != maintenanceID.Load() {
		t.Fatalf("result = %+v calls=%d", result, calls.Load())
	}
	prompt, _ := captured.Load().(string)
	for _, secret := range []string{"WBA5V71000A123456", "А123МТ116", "Секретное имя", "+7 (999)", "555-55-55", "секретная заметка", "личная заметка", "300000", "3 000"} {
		if strings.Contains(prompt, secret) {
			t.Fatalf("AI prompt leaked %q: %s", secret, prompt)
		}
	}
	if ai.ContainsDocumentPII(prompt) {
		t.Fatalf("AI prompt contains PII: %s", prompt)
	}
	catalog := response[struct {
		AIAvailable bool   `json:"aiAvailable"`
		Provider    string `json:"provider"`
	}](t, request(garage.handler, "GET", fmt.Sprintf("/api/v1/cars/%d/assistant/scenarios", carID), "", owner), http.StatusOK)
	if !catalog.AIAvailable || catalog.Provider == "" {
		t.Fatalf("catalog = %+v", catalog)
	}
}
