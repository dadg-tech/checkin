package httpapi_test

import (
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/storetest"
)

func TestRevokeAllSessions(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	first, second := devLogin(t, f.handler), devLogin(t, f.handler)
	other := sessionCookie(t, request(f.handler, "POST", "/api/v1/auth/dev-login", `{"telegramId":202}`, nil))
	var total, raw int
	if err := f.db.DB.QueryRow("SELECT COUNT(*), COUNT(*) FILTER (WHERE token IN (?, ?, ?)) FROM sessions", first.Value, second.Value, other.Value).Scan(&total, &raw); err != nil || total != 3 || raw != 0 {
		t.Fatalf("stored sessions %d, raw tokens %d: %v", total, raw, err)
	}
	requireStatus(t, request(f.handler, "POST", "/api/v1/auth/logout-all", "", first), 204)
	for _, cookie := range []*http.Cookie{first, second} {
		requireStatus(t, request(f.handler, "GET", carsPath, "", cookie), 401)
	}
	requireStatus(t, request(f.handler, "GET", carsPath, "", other), 200)
	requireStatus(t, request(f.handler, "GET", carsPath, "", devLogin(t, f.handler)), 200)
}

func TestSessionDeadlinesAndFreshLogin(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	s := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID})
	defer s.Close()
	api := httpapi.New(db, s, httpapi.Config{DataDir: dir})
	admin := devLogin(t, api)
	guest := sessionCookie(t, request(api, "POST", "/api/v1/auth/dev-login", `{"telegramId":202}`, nil))
	for _, tc := range []struct {
		cookie         *http.Cookie
		idle, absolute time.Duration
	}{
		{admin, 30 * time.Minute, 12 * time.Hour}, {guest, 7 * 24 * time.Hour, 30 * 24 * time.Hour},
	} {
		if d := time.Duration(tc.cookie.MaxAge)*time.Second - tc.idle; d < -2*time.Second || d > 2*time.Second {
			t.Fatalf("idle cookie lifetime %d", tc.cookie.MaxAge)
		}
		for _, age := range []time.Duration{16 * time.Minute, tc.absolute + time.Minute} {
			ctx, err := s.Sessions.Load(t.Context(), tc.cookie.Value)
			if err != nil {
				t.Fatal(err)
			}
			s.Sessions.Put(ctx, "auth.at", time.Now().Add(-age).Unix())
			s.Sessions.Put(ctx, "auth.freshAt", time.Now().Add(-age).Unix())
			if _, _, err := s.Sessions.Commit(ctx); err != nil {
				t.Fatal(err)
			}
			if age < tc.absolute {
				requireErrorCode(t, request(api, "POST", "/api/v1/settings/mcp-tokens", "{}", tc.cookie), 403, "reauth_required", "")
				requireStatus(t, request(api, "GET", carsPath, "", tc.cookie), 200)
			} else {
				requireStatus(t, request(api, "GET", carsPath, "", tc.cookie), 401)
			}
		}
	}
}

func TestExpiredIdleSessionCannotResume(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, f.handler)
	expireSQL := "UPDATE sessions SET expiry = julianday('now','-1 minute')"
	if f.db.IsPostgres() {
		expireSQL = "UPDATE sessions SET expiry = NOW() - INTERVAL '1 minute'"
	}
	if _, err := f.db.DB.Exec(expireSQL); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(f.handler, "GET", carsPath, "", cookie), http.StatusUnauthorized)
}
