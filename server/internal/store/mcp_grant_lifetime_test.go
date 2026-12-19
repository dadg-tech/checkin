package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMCPRefreshCannotExtendGrantPastDay90(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := migrationCar(t, db, 101).scope
	issued := time.Unix(1_700_000_000, 0).UTC()
	deadline := issued.Add(90 * 24 * time.Hour)
	code := []byte("code")
	if err := db.SaveMCPCode(ctx, car.UserID, code, "client", "challenge", MCPRead, []domain.CarID{car.CarID}, issued); err != nil {
		t.Fatal(err)
	}
	first := MCPCredentials{"client", []byte("first"), []byte("refresh")}
	if _, err := db.ExchangeMCPCode(ctx, code, "challenge", "test", first, issued); err != nil {
		t.Fatal(err)
	}
	second := MCPCredentials{"client", []byte("second"), []byte("refresh2")}
	if _, err := db.RotateMCPToken(ctx, first.Refresh, second, deadline.Add(-24*time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExchangeMCPCode(ctx, code, "challenge", "test", MCPCredentials{Client: "other"}, deadline.Add(-time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("wrong client = %v", err)
	}
	last := MCPCredentials{"client", []byte("last"), []byte("refresh3")}
	if got, err := db.RotateMCPToken(ctx, second.Refresh, last, deadline.Add(-30*time.Minute)); err != nil || got.ExpiresIn != 1800 {
		t.Fatalf("last rotation = %+v %v", got, err)
	}
	if _, _, err := db.MCPTokenAccess(ctx, last.Access, deadline.Add(-time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.MCPTokenAccess(ctx, last.Access, deadline); !errors.Is(err, ErrNotFound) {
		t.Fatalf("access after deadline = %v", err)
	}
	if items, err := db.MCPTokens(ctx, car.UserID, deadline); err != nil || len(items) != 0 {
		t.Fatalf("expired grant listed = %v %v", items, err)
	}
	if _, err := db.RotateMCPToken(ctx, last.Refresh, first, deadline); !errors.Is(err, ErrNotFound) {
		t.Fatalf("refresh after deadline = %v", err)
	}
}

func TestMCPOAuthMigrationRequiresVehicleConsent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 73)
	id := migrationCar(t, db, 101).scope.UserID
	now := time.Now()
	for _, name := range []string{"manual", "oauth"} {
		if _, err := db.IssueMCPToken(ctx, id, name, []byte(name), now, MCPRead); err != nil {
			t.Fatal(err)
		}
	}
	migrationExec(t, db, "UPDATE mcp_tokens SET oauth_client='client',refresh_digest=? WHERE name='oauth'", []byte("refresh"))
	migrationExec(t, db, `INSERT INTO mcp_oauth_codes(digest,user_id,client_id,challenge,scopes,expires_at) VALUES(?,?,'client','challenge',2,?)`, []byte("code"), id, now.Add(time.Minute).Unix())
	if _, err := provider.UpTo(ctx, 74); err != nil {
		t.Fatal(err)
	}
	if items, err := db.MCPTokens(ctx, id, now); err != nil || len(items) != 1 || items[0].Name != "manual" {
		t.Fatalf("credentials after upgrade = %v %v", items, err)
	}
	next := MCPCredentials{"client", []byte("next"), []byte("next refresh")}
	if _, err := db.ExchangeMCPCode(ctx, []byte("code"), "challenge", "test", next, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("legacy code = %v", err)
	}
	if _, err := db.RotateMCPToken(ctx, []byte("refresh"), next, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("legacy refresh = %v", err)
	}
}
