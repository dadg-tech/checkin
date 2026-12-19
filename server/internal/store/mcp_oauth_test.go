package store

import (
	"crypto/sha256"
	"database/sql"
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMCPAccessMigrationAndExpiry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 63)
	id := migrationCar(t, db, 101).scope.UserID
	now := time.Now().Truncate(time.Second)
	original := MCPWrite | MCPRead | MCPPassport | MCPManage
	if _, err := db.IssueMCPToken(ctx, id, "existing", []byte("manual"), now, original); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 64); err != nil {
		t.Fatal(err)
	}
	if user, scope, err := db.MCPTokenAccess(ctx, []byte("manual"), now); err != nil || user != id || scope != original {
		t.Fatalf("existing token = %d, %d, %v", user, scope, err)
	}
	if _, err := db.IssueMCPToken(ctx, id, "changes", []byte("changes"), now, MCPEditExpenses); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.UpTo(ctx, 74); err != nil {
		t.Fatal(err)
	}
	credentials := MCPCredentials{Client: "test", Access: []byte("access"), Refresh: []byte("refresh")}
	code := []byte("once")
	if err := db.SaveMCPCode(ctx, id, code, "test", "challenge", MCPRead, []domain.CarID{1}, now); err != nil {
		t.Fatal(err)
	}
	if _, err := db.ExchangeMCPCode(ctx, code, "challenge", "client", credentials, now.Add(2*time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired code = %v", err)
	}
	if err := db.SaveMCPCode(ctx, id, code, "test", "challenge", MCPRead, []domain.CarID{1}, now.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	now = now.Add(3 * time.Minute)
	if _, err := db.ExchangeMCPCode(ctx, code, "challenge", "client", credentials, now); err != nil {
		t.Fatal(err)
	}
	if _, _, err := db.MCPTokenAccess(ctx, credentials.Access, now.Add(time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired access = %v", err)
	}
	next := MCPCredentials{Client: "test", Access: []byte("access2"), Refresh: []byte("refresh2")}
	if _, err := db.RotateMCPToken(ctx, credentials.Refresh, next, now.Add(time.Hour)); err != nil {
		t.Fatal(err)
	}
	if _, err := db.RotateMCPToken(ctx, next.Refresh, credentials, now.Add(time.Hour+90*24*time.Hour)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired refresh = %v", err)
	}
	if _, err := provider.DownTo(ctx, 63); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if got := migrationValue[int](t, db, "SELECT count(*) FROM mcp_tokens"); got != 1 {
		t.Fatalf("rollback left %d credentials", got)
	}
	if got := migrationValue[int](t, db, "SELECT scopes FROM mcp_tokens WHERE digest=?", []byte("manual")); got != int(original) {
		t.Fatalf("rollback changed permissions: %d", got)
	}
}

func TestMCPCarScopeMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 64)
	id := migrationCar(t, db, 101).scope.UserID
	now := time.Now()
	legacy := MCPWrite | MCPRead | MCPPassport | MCPManage | MCPEditExpenses
	if _, err := db.IssueMCPToken(ctx, id, "old", []byte("old"), now, legacy); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO mcp_oauth_codes(digest,user_id,client_id,challenge,scopes,expires_at) VALUES(?,?,'client','challenge',?,?)`, []byte("code"), id, legacy, now.Add(time.Minute).Unix())
	if _, err := provider.UpTo(ctx, 65); err != nil {
		t.Fatal(err)
	}
	if _, scopes, err := db.MCPTokenAccess(ctx, []byte("old"), now); err != nil || scopes != legacy {
		t.Fatalf("existing token: %v %v", scopes, err)
	}
	if got := migrationValue[MCPScopes](t, db, "SELECT scopes FROM mcp_oauth_codes WHERE digest=?", []byte("code")); got != legacy {
		t.Fatalf("pending code: %v", got)
	}
	if _, err := db.IssueMCPToken(ctx, id, "legacy", []byte("legacy"), now, legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := db.IssueMCPToken(ctx, id, "new", []byte("new"), now, legacy|MCPEditCar); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 64); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if n := migrationValue[int](t, db, "SELECT count(*) FROM mcp_tokens WHERE scopes=31"); n != 2 {
		t.Fatalf("rollback left %d legacy grants", n)
	}
}

func TestMCPManageCarsMigration(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 65)
	id := migrationCar(t, db, 101).scope.UserID
	if err := db.GrantWhitelist(ctx, 101); err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	legacy := MCPManageCars - 1
	if _, err := db.IssueMCPToken(ctx, id, "old", []byte("old"), now, legacy); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO mcp_oauth_codes(digest,user_id,client_id,challenge,scopes,expires_at) VALUES(?,?,'client','challenge',?,?)`, []byte("code"), id, legacy, now.Add(time.Minute).Unix())
	if _, err := provider.UpTo(ctx, 66); err != nil {
		t.Fatal(err)
	}
	if _, scopes, err := db.MCPTokenAccess(ctx, []byte("old"), now); err != nil || scopes != legacy {
		t.Fatalf("existing token: %v %v", scopes, err)
	}
	if got := migrationValue[MCPScopes](t, db, "SELECT scopes FROM mcp_oauth_codes WHERE digest=?", []byte("code")); got != legacy {
		t.Fatalf("pending code: %v", got)
	}
	if _, err := db.IssueMCPToken(ctx, id, "legacy", []byte("legacy"), now, legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := db.IssueMCPToken(ctx, id, "new", []byte("new"), now, legacy|MCPManageCars); err != nil {
		t.Fatal(err)
	}
	// Run contemporary ledger queries against the historical schema under test.
	if _, err := provider.ApplyVersion(ctx, 110, true); err != nil {
		t.Fatal(err)
	}
	carID, created, err := db.MCPCreateCar(ctx, id, domain.CarSetup{CarProfileInput: domain.CarProfileInput{Name: "BMW X3"}}, "mcp:add_car:mig", MCPCarGrant{})
	if err != nil || !created || carID <= 0 {
		t.Fatalf("MCPCreateCar = %d, %v, %v", carID, created, err)
	}
	replayID, replayCreated, err := db.MCPCreateCar(ctx, id, domain.CarSetup{CarProfileInput: domain.CarProfileInput{Name: " BMW X3 "}}, "mcp:add_car:mig", MCPCarGrant{})
	if err != nil || replayCreated || replayID != carID {
		t.Fatalf("MCPCreateCar replay = %d, %v, %v", replayID, replayCreated, err)
	}
	if _, err := provider.ApplyVersion(ctx, 110, false); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 65); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if n := migrationValue[int](t, db, "SELECT count(*) FROM mcp_tokens WHERE scopes=63"); n != 2 {
		t.Fatalf("rollback left %d legacy grants", n)
	}
}

func TestMCPAdditionalPermissionsRequireConsent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 74)
	car := migrationCar(t, db, 101).scope
	now := time.Now()
	const old = MCPImportExpenses - 1
	if _, err := db.IssueMCPToken(ctx, car.UserID, "original", []byte("original"), now, old); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveMCPCode(ctx, car.UserID, []byte("pending"), "client", "challenge", old, []domain.CarID{car.CarID}, now); err != nil {
		t.Fatal(err)
	}
	digest := sha256.Sum256([]byte("[1,2]"))
	migrationExec(t, db, "INSERT INTO mcp_action_receipts(car_id,request_key,request_digest,result_id) VALUES (?, 'legacy-key', ?, 42)", car.CarID, digest[:])
	if _, err := provider.UpTo(ctx, 77); err != nil {
		t.Fatal(err)
	}
	id, created, err := db.ForCar(car).mcpAction(ctx, "legacy-key", 1, 2, func(*sql.Tx) (int64, error) { t.Fatal("reapplied a legacy receipt"); return 0, nil })
	if err != nil || created || id != 42 {
		t.Fatalf("legacy replay: %d %v %v", id, created, err)
	}
	credentials := MCPCredentials{Client: "client", Access: []byte("access"), Refresh: []byte("refresh")}
	if scopes, err := db.ExchangeMCPCode(ctx, []byte("pending"), "challenge", "client", credentials, now); err != nil || scopes != old {
		t.Fatalf("pending grant = %v, %v", scopes, err)
	}
	if _, err := db.IssueMCPToken(ctx, car.UserID, "new", []byte("new"), now, MCPAll); err != nil {
		t.Fatal(err)
	}
	for token, want := range map[string]MCPScopes{"original": old, "access": old, "new": MCPAll} {
		if _, got, err := db.MCPTokenAccess(ctx, []byte(token), now); err != nil || got != want {
			t.Fatalf("%s = %v, %v", token, got, err)
		}
	}
	if _, err := provider.DownTo(ctx, 74); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	if _, _, err := db.MCPTokenAccess(ctx, []byte("new"), now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("grant survived downgrade: %v", err)
	}
}
