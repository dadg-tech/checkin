package store

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"
)

func TestTokenExpiryWarningsRecordOnlySuccessfulDelivery(t *testing.T) {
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

	candidates, err := db.DueTokenExpiryWarnings(ctx, now)
	if err != nil || len(candidates) != 2 {
		t.Fatalf("due warnings = %+v, %v", candidates, err)
	}
	warning := candidates[0]
	if warning.Kind != "automation" || warning.TokenID != active.ID || warning.TelegramID != 201 ||
		warning.Name != "Shortcut" || warning.CarID != car.scope.CarID {
		t.Fatalf("automation warning = %+v", warning)
	}
	failed := errors.New("send failed")
	if err := db.DeliverTokenExpiryWarning(ctx, warning, now, func(context.Context) error { return failed }); !errors.Is(err, failed) {
		t.Fatalf("failed send returned %v", err)
	}
	count := migrationValue[int64](t, db, `SELECT COUNT(*) FROM retention_events WHERE event = 'token_expiry_warning'`)
	if count != 0 {
		t.Fatalf("failed send recorded %d warnings", count)
	}
	var sends atomic.Int32
	results := make(chan error, 2)
	for range 2 {
		go func() {
			results <- db.DeliverTokenExpiryWarning(ctx, warning, now, func(context.Context) error {
				sends.Add(1)
				return nil
			})
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Fatal(err)
		}
	}
	count = migrationValue[int64](t, db, `SELECT COUNT(*) FROM retention_events WHERE event = 'token_expiry_warning'`)
	if count != 1 || sends.Load() != 1 {
		t.Fatalf("warning rows = %d, successful sends = %d", count, sends.Load())
	}
}
