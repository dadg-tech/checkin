package reminders

import (
	"context"
	"errors"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

type tokenExpirySenderFunc func(context.Context) (int64, error)

func (send tokenExpirySenderFunc) SendReminder(ctx context.Context, _ int64, _, _ string) (int64, error) {
	return send(ctx)
}

func TestTokenExpiryWarningsAllowSQLiteWritesDuringSend(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	db := storetest.OpenSQLite(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	scope, _ := activeCar(t, db, 1234)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	token, err := db.IssueAutomationToken(ctx, scope, "Shortcut", "fuel", []byte{1}, now)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `UPDATE automation_tokens SET expires_at = ?, last_used_at = ? WHERE id = ?`,
		now.Add(24*time.Hour).Unix(), now.Unix(), token.ID); err != nil {
		t.Fatal(err)
	}
	started := make(chan struct{})
	release := make(chan struct{})
	sender := tokenExpirySenderFunc(func(ctx context.Context) (int64, error) {
		close(started)
		select {
		case <-release:
			return 1, nil
		case <-ctx.Done():
			return 0, ctx.Err()
		}
	})
	service, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	delivered := make(chan error, 1)
	go func() { delivered <- service.sendTokenExpiryWarnings(ctx, Hours{end: 24}) }()
	select {
	case <-started:
	case err := <-delivered:
		t.Fatalf("warning pass ended before send: %v", err)
	case <-ctx.Done():
		t.Fatal(ctx.Err())
	}
	writeCtx, cancelWrite := context.WithTimeout(ctx, time.Second)
	defer cancelWrite()
	_, writeErr := db.DB.ExecContext(writeCtx, `UPDATE automation_tokens SET name = 'Renamed' WHERE id = ?`, token.ID)
	close(release)
	if err := <-delivered; err != nil {
		t.Fatalf("send warning: %v", err)
	}
	if writeErr != nil {
		t.Fatalf("SQLite write during send: %v", writeErr)
	}
}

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
	sender := &fakeSender{failChat: 1234}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if err := service.sendTokenExpiryWarnings(ctx, Hours{end: 24}); !errors.Is(err, errSend) {
		t.Fatalf("failed send returned %v", err)
	}
	sender.failChat = 0
	sender.sends = nil
	results := make(chan error, 2)
	for range 2 {
		go func() {
			_, err := service.CheckAll(ctx)
			results <- err
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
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

func TestTokenExpiryWarningNamesUnnamedToken(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	text := tokenExpiryWarningText(store.TokenExpiryWarning{Kind: "mcp", Name: " ", ExpiresAt: now.Add(24 * time.Hour)}, now)
	if !strings.Contains(text, "Ключ «Без названия» (MCP)") {
		t.Fatalf("warning = %q", text)
	}
}
