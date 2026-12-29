package reminders

import (
	"strings"
	"testing"
	"time"
)

func TestTokenExpiryWarningsSendOnceForActiveTokens(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, _ := activeCar(t, db, 1234)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.FixedZone("Moscow", 3*60*60))
	automation, err := db.IssueAutomationToken(ctx, scope, "Home Assistant", "odometer", []byte{1}, now)
	if err != nil {
		t.Fatal(err)
	}
	unused, err := db.IssueAutomationToken(ctx, scope, "Old key", "fuel", []byte{2}, now)
	if err != nil {
		t.Fatal(err)
	}
	mcp, err := db.IssueMCPToken(ctx, scope.UserID, "ChatGPT", []byte{3}, now, 2)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE automation_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(6*24*time.Hour).Unix(), now.Add(-5*24*time.Hour).Unix(), automation.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE automation_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(6*24*time.Hour).Unix(), now.Add(-40*24*time.Hour).Unix(), unused.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE mcp_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(7*24*time.Hour).Unix(), now.Add(-2*24*time.Hour).Unix(), mcp.ID); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if _, err := service.CheckAll(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if len(sender.sends) != 2 {
		t.Fatalf("token warnings sent = %d, sends = %+v", len(sender.sends), sender.sends)
	}
	var sawAutomation, sawMCP bool
	for _, sent := range sender.sends {
		if sent.chatID != 1234 {
			t.Fatalf("warning sent to chat %d", sent.chatID)
		}
		if strings.Contains(sent.text, "Home Assistant") {
			sawAutomation = true
		}
		if strings.Contains(sent.text, "ChatGPT") {
			sawMCP = true
		}
		if strings.Contains(sent.text, "Old key") {
			t.Fatalf("warned about unused token: %s", sent.text)
		}
	}
	if !sawAutomation || !sawMCP {
		t.Fatalf("missing token warnings: %+v", sender.sends)
	}
}
