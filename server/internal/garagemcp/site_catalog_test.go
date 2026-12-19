package garagemcp

import (
	"bytes"
	"encoding/json"
	"os"
	"testing"

	"checkin/server/internal/store"
)

func TestSiteCatalog(t *testing.T) {
	t.Parallel()
	db, owner, _ := newTestGarage(t)
	session := newScopedTestSession(t, db, owner.UserID, store.MCPAll)
	list, err := session.ListTools(t.Context(), nil)
	if err != nil {
		t.Fatal(err)
	}
	catalog := make([]map[string]any, 0, len(list.Tools))
	for _, tool := range list.Tools {
		if tool.Annotations == nil {
			t.Fatalf("missing annotations for %s", tool.Name)
		}
		if !tool.Annotations.ReadOnlyHint {
			switch tool.Name {
			case "add_expense", "add_odometer_reading", "add_service_log", "add_open_issue", "add_tire_changeover":
				tool.Description = "Show the target car and proposed entry to the user for confirmation before saving. " + tool.Description
			case "update_car", "prepare_car_cover_upload", "initialize_garage", "add_car", "archive_car", "restore_car":
			default:
				if toolPermission(tool.Name) == store.PermRead {
					t.Fatalf("write tool without a permission: %s", tool.Name)
				}
				tool.Description = "Confirm the car and proposed changes before applying them. " + tool.Description
			}
		}
		catalog = append(catalog, map[string]any{"name": tool.Name, "description": tool.Description, "inputSchema": tool.InputSchema, "annotations": tool.Annotations, "_meta": tool.Meta})
	}
	data, err := json.MarshalIndent(catalog, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	data = append(data, '\n')
	const path = "../../../integrations/openai-site/worker/tools.json"
	if os.Getenv("UPDATE_SITE_TOOLS") == "1" {
		if err = os.WriteFile(path, data, 0644); err != nil {
			t.Fatal(err)
		}
	}
	current, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		t.Skip("site sources not present in isolated server checkout")
	}
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(current, data) {
		t.Fatal("refresh the OpenAI Sites catalog with UPDATE_SITE_TOOLS=1 go test ./internal/garagemcp -run TestSiteCatalog")
	}
}
