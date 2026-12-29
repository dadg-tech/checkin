package store

import (
	"testing"
	"time"
)

func TestClaimTokenExpiryWarningsFiltersAndDeduplicates(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 201)
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)

	active, err := db.IssueAutomationToken(ctx, car.scope, "Shortcut", "fuel", []byte{1}, now)
	if err != nil {
		t.Fatal(err)
	}
	unused, err := db.IssueAutomationToken(ctx, car.scope, "Old", "fuel", []byte{2}, now)
	if err != nil {
		t.Fatal(err)
	}
	mcp, err := db.IssueMCPToken(ctx, car.scope.UserID, "ChatGPT", []byte{3}, now, MCPRead)
	if err != nil {
		t.Fatal(err)
	}
	stale, err := db.IssueMCPToken(ctx, car.scope.UserID, "Stale", []byte{4}, now, MCPRead)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE automation_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(6*24*time.Hour).Unix(), now.Add(-10*24*time.Hour).Unix(), active.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE automation_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(6*24*time.Hour).Unix(), now.Add(-31*24*time.Hour).Unix(), unused.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE mcp_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(7*24*time.Hour).Unix(), now.Add(-1*24*time.Hour).Unix(), mcp.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE mcp_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(8*24*time.Hour).Unix(), now.Add(-1*24*time.Hour).Unix(), stale.ID); err != nil {
		t.Fatal(err)
	}

	claimed, err := db.ClaimTokenExpiryWarnings(ctx, now)
	if err != nil || len(claimed) != 2 {
		t.Fatalf("claimed = %+v, %v", claimed, err)
	}
	again, err := db.ClaimTokenExpiryWarnings(ctx, now)
	if err != nil || len(again) != 0 {
		t.Fatalf("duplicate claims = %+v, %v", again, err)
	}
	var automationWarning TokenExpiryWarning
	for _, w := range claimed {
		if w.Kind == "automation" {
			automationWarning = w
		}
	}
	if automationWarning.TokenID != active.ID || automationWarning.TelegramID != 201 ||
		automationWarning.Name != "Shortcut" || automationWarning.CarID != car.scope.CarID {
		t.Fatalf("automation warning = %+v", automationWarning)
	}
	if err := db.ReleaseTokenExpiryWarning(ctx, automationWarning); err != nil {
		t.Fatal(err)
	}
	retried, err := db.ClaimTokenExpiryWarnings(ctx, now)
	if err != nil || len(retried) != 1 || retried[0].TokenID != active.ID {
		t.Fatalf("retried claims = %+v, %v", retried, err)
	}
}
