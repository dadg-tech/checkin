package httpapi_test

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type toolReply struct {
	Error *struct {
		Code int `json:"code"`
	} `json:"error"`
	Result struct {
		Tools []struct {
			Name string `json:"name"`
		} `json:"tools"`
		IsError bool `json:"isError"`
		Receipt struct {
			ID          int64  `json:"id"`
			Created     bool   `json:"created"`
			Archived    bool   `json:"archived"`
			Completed   bool   `json:"completed"`
			UploadToken string `json:"uploadToken"`
			Items       []struct {
				ID                domain.CarID `json:"id"`
				Name              string       `json:"name"`
				ArchivedAt        *string      `json:"archivedAt"`
				OnboardingPending bool         `json:"onboardingPending"`
				AccessRole        string       `json:"accessRole"`
				OwnerDisplayName  string       `json:"ownerDisplayName"`
			} `json:"items"`
		} `json:"structuredContent"`
	} `json:"result"`
}

func garageRPC(t *testing.T, handler http.Handler, token, method string, params any) toolReply {
	t.Helper()
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
	if err != nil {
		t.Fatal(err)
	}
	w := request(handler, "POST", "https://garage.example"+mcpEndpoint, string(body), nil,
		"Accept", "application/json, text/event-stream", "Authorization", "Bearer "+token,
		"MCP-Protocol-Version", "2025-11-25")
	requireStatus(t, w, http.StatusOK)
	var reply toolReply
	if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
		t.Fatal(err)
	}
	return reply
}

func TestMCPScopesControlDiscoveryAndCalls(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	for _, raw := range []string{`[]`, `null`, `["unknown"]`, `["write","read","write"]`, `[""]`, `"manage"`} {
		requireStatus(t, request(api, "POST", tokenEndpoint, `{"name":"invalid","scopes":`+raw+`}`, cookie), http.StatusBadRequest)
	}
	tools := map[string][]string{
		"write":                  {"add_expense", "add_service_log", "add_odometer_reading", "add_open_issue", "add_tire_changeover"},
		"read":                   {"get_garage_overview", "prepare_service_visit", "get_period_analytics", "get_symptoms", "get_service_map", "get_tires", "get_warranties", "get_parts_plan", "get_inspections", "get_reminders", "get_market_valuation", "get_odometer_history", "get_ownership_cost", "get_cost_per_km", "get_expense_forecast", "get_maintenance_forecast", "get_vehicle_health", "get_car_timeline", "get_ownership_report", "compare_ownership", "get_depreciation", "search_bmw", "get_car", "get_summary", "get_expenses", "get_maintenance", "get_service_history", "get_fuel_stats", "get_issues", "list_assistant_scenarios", "run_assistant_scenario"},
		"import_expenses":        {"preview_import_expenses", "commit_import_expenses", "get_import_status", "rollback_import"},
		"edit_records":           {"update_service_log", "delete_service_log", "update_odometer_reading", "restore_record", "get_record_history"},
		"passport edit_passport": {"update_car_passport", "set_ownership_details", "add_insurance_policy", "update_insurance_policy"},
		"attachments":            {"upload_attachment", "attach_file", "get_attachments", "delete_attachment", "restore_attachment"},
		"manage_records":         {"update_tire_set", "add_reminder", "update_reminder", "delete_reminder", "add_maintenance", "update_maintenance", "update_issue", "reopen_issue", "add_part", "update_part", "mark_part_purchased", "add_warranty", "update_warranty", "create_inspection", "complete_inspection", "add_symptom", "update_symptom"},
		"passport":               {"get_car_passport"},
		"edit_expenses":          {"update_expense", "delete_expense"},
		"edit_car":               {"update_car", "get_car_cover_style", "prepare_car_cover_upload"},
		"manage_cars":            {"initialize_garage", "add_car", "archive_car", "restore_car"},
		"manage":                 {"complete_maintenance", "postpone_maintenance", "resolve_issue", "create_reminder"},
	}
	check := func(token string, scopes []string) {
		t.Helper()
		got := garageRPC(t, api, token, "tools/list", struct{}{})
		var names, want []string
		if slices.Contains(scopes, "read") || slices.Contains(scopes, "write") || slices.Contains(scopes, "manage_cars") {
			want = append(want, "list_cars")
		} else if reply := garageRPC(t, api, token, "tools/call", map[string]any{"name": "list_cars", "arguments": struct{}{}}); reply.Error == nil || reply.Error.Code != -32602 {
			t.Fatal("unexpected list_cars access")
		}
		for _, tool := range got.Result.Tools {
			names = append(names, tool.Name)
		}
		for group, all := range tools {
			required := strings.Fields(group)
			if !slices.ContainsFunc(required, func(scope string) bool { return !slices.Contains(scopes, scope) }) {
				want = append(want, all...)
				continue
			}
			for _, name := range all {
				// A disabled tool must be absent from the registry even if the caller
				// bypasses discovery. Invalid arguments would be a different error.
				reply := garageRPC(t, api, token, "tools/call", map[string]any{"name": name, "arguments": struct{}{}})
				if reply.Error == nil || reply.Error.Code != -32602 {
					t.Fatalf("scopes %v exposed %s: %+v", scopes, name, reply)
				}
			}
		}
		slices.Sort(names)
		slices.Sort(want)
		if !slices.Equal(names, want) {
			t.Fatalf("scopes %v: got tools %v, want %v", scopes, names, want)
		}
	}
	for _, scopes := range [][]string{{"write"}, {"read"}, {"passport"}, {"manage"}, {"edit_expenses"}, {"edit_car"}, {"manage_cars"}, {"passport", "edit_car"}, {"passport", "edit_passport"}, {"edit_passport"}, {"import_expenses"}, {"edit_records"}, {"manage_records"}, {"attachments"}, store.MCPAll.Names()} {
		body, _ := json.Marshal(map[string]any{"name": "client", "scopes": scopes})
		issued := response[issuedToken](t, request(api, "POST", tokenEndpoint, string(body), cookie), http.StatusCreated)
		if !slices.Equal(issued.Item.Scopes, scopes) || strings.HasPrefix(issued.Token, "ckm_") {
			t.Fatalf("unexpected token metadata: %+v", issued.Item)
		}
		list := response[struct {
			Items []store.MCPToken `json:"items"`
		}](t, request(api, "GET", tokenEndpoint, "", cookie), http.StatusOK)
		if len(list.Items) == 0 || !slices.Equal(list.Items[0].Scopes, scopes) {
			t.Fatalf("missing persisted scopes: %+v", list.Items)
		}
		check(issued.Token, scopes)
	}
	user, err := garage.db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	legacy := "ckm_" + strings.Repeat("a", 64)
	digest := sha256.Sum256([]byte(legacy))
	_, err = garage.db.DB.ExecContext(t.Context(), `INSERT INTO mcp_tokens (user_id,name,digest,created_at,expires_at) VALUES (?,?,?,?,?)`, user.ID, "legacy", digest[:], time.Now().Unix(), time.Now().Add(time.Hour).Unix())
	if err != nil {
		t.Fatal(err)
	}
	check(legacy, []string{"write"})
}

func TestMCPReminderIsScopedAndReplayable(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	issued := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"Assistant","scopes":["manage"]}`, alice), http.StatusCreated)
	carID, other := listCars(t, api, alice)[0].ID, listCars(t, api, bob)[0].ID
	call := func(car domain.CarID, title, date string) toolReply {
		t.Helper()
		reply := garageRPC(t, api, issued.Token, "tools/call", map[string]any{"name": "create_reminder", "arguments": map[string]any{"carId": car, "title": title, "date": date, "idempotencyKey": "weekend"}})
		if reply.Error != nil {
			t.Fatalf("RPC error %d", reply.Error.Code)
		}
		return reply
	}
	const title = "Проверить колодки"
	today := domain.Today()
	if !call(other, title, today).Result.IsError || !call(carID, title, "2001-01-01").Result.IsError {
		t.Fatal("accepted foreign car or past date")
	}
	saved := call(carID, title, today).Result
	again := call(carID, title, today).Result
	if saved.IsError || !saved.Receipt.Created || saved.Receipt.ID == 0 || again.IsError || again.Receipt.Created || saved.Receipt.ID != again.Receipt.ID {
		t.Fatalf("invalid receipts: %+v, %+v", saved, again)
	}
	if !call(carID, "Другой текст", today).Result.IsError {
		t.Fatal("reused request key with different data")
	}
	var count int
	if err := garage.db.DB.QueryRowContext(t.Context(), "SELECT count(*) FROM scheduled_reminders WHERE car_id = ? AND title = ? AND remind_on = ?", carID, title, today).Scan(&count); err != nil || count != 1 {
		t.Fatalf("reminders=%d, error=%v", count, err)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokenEndpoint, issued.Item.ID), "", alice), http.StatusNoContent)
	w := request(api, "POST", "https://garage.example"+mcpEndpoint, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, nil, "Authorization", "Bearer "+issued.Token)
	requireStatus(t, w, http.StatusUnauthorized)
}
