package garagemcp

import (
	"encoding/json"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPAssistantScenariosAreReadOnlyAndLocal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	car := db.ForCar(owner)
	if _, err := car.UpdateCar(ctx, nil, func(c *domain.Car) error {
		c.Name, c.Spec, c.Plate = "Секретный автомобиль", "X5", "А123МТ116"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Замена масла Иван Петров", new(int64(50_000))
	item.DueDate = new("2020-01-01")
	if _, err := car.CreateMaintenance(ctx, item, domain.Today()); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Date: domain.Today(), Category: domain.Fuel, Amount: 240000, LitersML: new(int64(40000)), Source: domain.Manual}, "", nil); err != nil {
		t.Fatal(err)
	}

	session := newScopedTestSession(t, db, owner.UserID, store.MCPRead)
	tools, err := session.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	found := map[string]bool{}
	for _, tool := range tools.Tools {
		if tool.Name == "list_assistant_scenarios" || tool.Name == "run_assistant_scenario" {
			found[tool.Name] = true
			if tool.Annotations == nil || !tool.Annotations.ReadOnlyHint {
				t.Fatalf("%s missing read-only hint", tool.Name)
			}
		}
	}
	if !found["list_assistant_scenarios"] || !found["run_assistant_scenario"] {
		t.Fatalf("scenario tools missing from list: %+v", tools.Tools)
	}

	call := func(name string, args map[string]any, wantError bool) string {
		t.Helper()
		result, err := session.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		if result.IsError != wantError {
			t.Fatalf("%s needError=%v result=%+v", name, wantError, result.Content)
		}
		raw, err := json.Marshal(result.StructuredContent)
		if err != nil {
			t.Fatal(err)
		}
		return string(raw)
	}

	catalog := call("list_assistant_scenarios", map[string]any{}, false)
	for _, want := range []string{"trip_prep", "fuel_spike_analysis", "two_year_forecast", "resale_readiness", `"provider":"local"`} {
		if !strings.Contains(catalog, want) {
			t.Fatalf("catalog missing %q: %s", want, catalog)
		}
	}
	result := call("run_assistant_scenario", map[string]any{"scenarioId": "trip_prep"}, false)
	if !strings.Contains(result, `"scenarioId":"trip_prep"`) || !strings.Contains(result, `"provider":"local"`) ||
		!strings.Contains(result, `"sourceType":"maintenance"`) || !strings.Contains(result, `"summary"`) {
		t.Fatalf("run result = %s", result)
	}
	for _, secret := range []string{"Секретный автомобиль", "А123МТ116"} {
		if strings.Contains(result, secret) || strings.Contains(catalog, secret) {
			t.Fatalf("scenario output leaked %q: %s", secret, result)
		}
	}
	call("run_assistant_scenario", map[string]any{"scenarioId": "unknown"}, true)
}
