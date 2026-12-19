package garagemcp

import (
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestMCPNonRubleLedger(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, owner, _ := newTestGarage(t)
	if _, err := db.DB.ExecContext(ctx, "UPDATE cars SET currency='EUR' WHERE id=?", owner.CarID); err != nil {
		t.Fatal(err)
	}
	client := newScopedTestSession(t, db, owner.UserID, store.MCPRead|store.MCPWrite)
	call := func(name string, args map[string]any, rejected bool, want string) {
		t.Helper()
		args["carId"] = owner.CarID
		result, err := client.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		if err != nil {
			t.Fatal(err)
		}
		payload := fmt.Sprint(result.StructuredContent)
		for _, part := range result.Content {
			if text, ok := part.(*mcp.TextContent); ok {
				payload += text.Text
			}
		}
		if result.IsError != rejected || !strings.Contains(payload, want) {
			t.Fatalf("%s returned %v: %s", name, result.IsError, payload)
		}
	}
	call("get_car", map[string]any{}, false, "EUR")
	call("get_maintenance", map[string]any{}, false, "EUR")
	call("get_summary", map[string]any{}, true, "EUR ledger")
	call("add_expense", map[string]any{
		"idempotencyKey": "eur-write", "date": "2024-01-01", "category": "wash", "amountRubles": "12.50",
	}, true, "EUR ledger")
	call("add_service_log", map[string]any{
		"idempotencyKey": "eur-service", "doneDate": "2024-01-01", "kind": "service", "title": "Check",
	}, false, "created")
}
