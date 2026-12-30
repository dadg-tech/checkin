package store

import (
	"errors"
	"fmt"
	"sync"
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

func TestRevokeAllMCPEndsEveryCredential(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101).scope
	other := provisionTestCar(t, db, 102).scope
	now := time.Now().Truncate(time.Second)
	if _, err := db.IssueMCPToken(ctx, car.UserID, "manual", []byte("manual"), now, MCPRead); err != nil {
		t.Fatal(err)
	}
	if _, err := db.IssueMCPToken(ctx, other.UserID, "other", []byte("other"), now, MCPRead); err != nil {
		t.Fatal(err)
	}
	save := func(code string) {
		t.Helper()
		if err := db.SaveMCPCode(ctx, car.UserID, []byte(code), "client", "challenge", MCPRead, []domain.CarID{car.CarID}, now); err != nil {
			t.Fatal(err)
		}
	}
	oauth := MCPCredentials{"client", []byte("access"), []byte("refresh")}
	save("used")
	if _, err := db.ExchangeMCPCode(ctx, []byte("used"), "challenge", "test", oauth, now); err != nil {
		t.Fatal(err)
	}
	save("pending")

	if err := db.RevokeAllMCP(ctx, car.UserID); err != nil {
		t.Fatal(err)
	}
	for _, digest := range [][]byte{[]byte("manual"), oauth.Access} {
		if _, _, err := db.MCPTokenAccess(ctx, digest, now); !errors.Is(err, ErrNotFound) {
			t.Errorf("%s still works: %v", digest, err)
		}
	}
	next := MCPCredentials{"client", []byte("next"), []byte("next refresh")}
	if _, err := db.RotateMCPToken(ctx, oauth.Refresh, next, now); !errors.Is(err, ErrNotFound) {
		t.Errorf("refresh still works: %v", err)
	}
	if _, err := db.ExchangeMCPCode(ctx, []byte("pending"), "challenge", "test", next, now); !errors.Is(err, ErrNotFound) {
		t.Errorf("unfinished sign-in still works: %v", err)
	}
	if user, _, err := db.MCPTokenAccess(ctx, []byte("other"), now); err != nil || user != other.UserID {
		t.Errorf("other account lost access: %d, %v", user, err)
	}
}

func TestRevokeAllMCPWinsOverConcurrentExchange(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101).scope
	now := time.Now().Truncate(time.Second)
	for attempt := range 25 {
		code := fmt.Appendf(nil, "code-%d", attempt)
		if err := db.SaveMCPCode(ctx, car.UserID, code, "client", "challenge", MCPRead, []domain.CarID{car.CarID}, now); err != nil {
			t.Fatal(err)
		}
		start := make(chan struct{})
		var group sync.WaitGroup
		group.Go(func() {
			<-start
			next := MCPCredentials{"client", fmt.Appendf(nil, "access-%d", attempt), fmt.Appendf(nil, "refresh-%d", attempt)}
			if _, err := db.ExchangeMCPCode(ctx, code, "challenge", "test", next, now); err != nil && !errors.Is(err, ErrNotFound) {
				t.Error(err)
			}
		})
		group.Go(func() {
			<-start
			if err := db.RevokeAllMCP(ctx, car.UserID); err != nil {
				t.Error(err)
			}
		})
		close(start)
		group.Wait()
		if items, err := db.MCPTokens(ctx, car.UserID, now); err != nil || len(items) != 0 {
			t.Fatalf("attempt %d left %d connections, %v", attempt, len(items), err)
		}
	}
}
