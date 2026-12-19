package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	initdata "github.com/telegram-mini-apps/init-data-golang"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

func TestReadOnlyKeepsReadsAndBlocksWrites(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	car := listCars(t, api, cookie)[0]
	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars", "", cookie), http.StatusOK)
	requireStatus(t, request(api, "GET", fmt.Sprintf("/api/v1/cars/%d/service-book", car.ID), "", cookie), http.StatusOK)
	requireErrorCode(t, request(api, "POST", "/api/v1/cars", `{"name":"Ещё"}`, cookie), http.StatusForbidden, "READ_ONLY", "")
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("/api/v1/cars/%d/expenses", car.ID), `{"category":"wash","amountKopecks":100,"date":"2026-12-01"}`, cookie, "Idempotency-Key", "ro"), http.StatusForbidden, "READ_ONLY", "")
	refresh := request(api, "POST", "/api/v1/auth/access/refresh", "", cookie)
	session := response[auth.Session](t, refresh, http.StatusOK)
	if session.Access == nil || session.Access.Status != domain.AccessReadOnly {
		t.Fatalf("refresh access = %+v", session.Access)
	}
	requireStatus(t, request(api, "POST", "/api/v1/auth/logout", "", cookie), http.StatusNoContent)
}

type formerMember struct{}

func (formerMember) Member(context.Context, int64) (bool, error) { return false, nil }

func TestBearerReadOnly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db := openGarage(t, dir, auth.Config{}, "").db
	const member = 85002
	now := time.Now()
	checker := &channelChecker{members: map[int64]bool{member: true}}
	gate := access.NewGate(db, access.Config{ChatID: -100, Checker: checker, Now: func() time.Time { return now }})
	identity := auth.New(db, auth.Config{Access: gate, BotToken: testBotToken})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir})
	login := miniAppRequest(t, api, signedInitData(t, testBotToken, now, &initdata.User{ID: member}), nil)
	cookie := sessionCookie(t, login)
	session := response[auth.Session](t, login, 200)
	tokens := carPath(session.Cars[0].ID) + "/automation-tokens"
	mcp := response[issuedToken](t, request(api, "POST", tokenEndpoint, `{"name":"agent","scopes":["read","write"]}`, cookie), 201)
	fuel := response[issuedAutomationToken](t, request(api, "POST", tokens, `{"name":"iOS","scope":"fuel"}`, cookie), 201)
	odo := response[issuedAutomationToken](t, request(api, "POST", tokens, `{"name":"HA","scope":"odometer"}`, cookie), 201)
	postFuel := func() *httptest.ResponseRecorder {
		return hookRequest(api, "POST", "/api/v1/hooks/fuel", `{"amountRub":"1.00","liters":"1","odometerKm":"10","tank":"partial"}`, fuel.Token, "Idempotency-Key", "ro-fuel")
	}
	postOdo := func() *httptest.ResponseRecorder {
		return hookRequest(api, "POST", "/api/v1/hooks/odometer", `{"odometerKm":"20"}`, odo.Token, "Idempotency-Key", "ro-odo")
	}

	// The leave event was missed. The first hook must refresh a stale grant.
	checker.members[member] = false
	now = now.Add(access.DefaultTTL + time.Second)
	requireErrorCode(t, postFuel(), 403, "READ_ONLY", "")
	requireErrorCode(t, postOdo(), 403, "READ_ONLY", "")
	requireErrorCode(t, loopbackRequest(api, "POST", mcpEndpoint, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"add_expense","arguments":{}}}`, "Authorization", "Bearer "+mcp.Token), 403, "READ_ONLY", "")
	if reply := garageRPC(t, api, mcp.Token, "tools/call", map[string]any{"name": "list_cars", "arguments": struct{}{}}); reply.Error != nil || reply.Result.IsError {
		t.Fatalf("MCP read after expiry: %+v", reply)
	}
	requireErrorCode(t, request(api, "POST", tokenEndpoint, `{"name":"new"}`, cookie), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "POST", tokens, `{"name":"new","scope":"fuel"}`, cookie), 403, "READ_ONLY", "")
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokenEndpoint, mcp.Item.ID), "", cookie), 204)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", tokens, fuel.Item.ID), "", cookie), 204)
	requireStatus(t, loopbackRequest(api, "POST", mcpEndpoint, `{"jsonrpc":"2.0","id":1,"method":"ping"}`, "Authorization", "Bearer "+mcp.Token), 401)
	requireStatus(t, postFuel(), 401)

	if err := gate.ApplyChatMember(ctx, -100, member, true); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, postOdo(), 201)
	requireStatus(t, postFuel(), 401)
}

func loopbackRequest(api http.Handler, method, path, body string, headers ...string) *httptest.ResponseRecorder {
	r := httptest.NewRequest(method, path, strings.NewReader(body))
	r.RemoteAddr = "127.0.0.1:1234"
	r.Header.Set("Content-Type", "application/json")
	for i := 0; i < len(headers); i += 2 {
		r.Header.Set(headers[i], headers[i+1])
	}
	w := httptest.NewRecorder()
	api.ServeHTTP(w, r)
	return w
}

func TestSubscriptionLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db := openGarage(t, dir, auth.Config{}, "").db
	const member = 85001
	const url = "https://t.me/tribute/app?startapp=test"
	checker := &channelChecker{members: map[int64]bool{}}
	now := time.Now()
	gate := access.NewGate(db, access.Config{ChatID: -100, Checker: checker, TributeURL: url, Now: func() time.Time { return now }})
	invites, err := store.NewInvitations(db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(db, auth.Config{Access: gate, Invitations: invites, BotToken: testBotToken})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
	raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: member})
	denied := miniAppRequest(t, api, raw, nil)
	requireErrorCode(t, denied, 403, "access_required", "")
	if !strings.Contains(denied.Body.String(), `"role":"no_access"`) || !strings.Contains(denied.Body.String(), url) {
		t.Fatalf("missing sign-up information: %s", denied.Body.String())
	}
	requireStatus(t, request(api, "GET", "/api/me", "", nil), 401)
	checker.members[member] = true
	login := miniAppRequest(t, api, raw, nil)
	requireStatus(t, login, 200)
	cookie := sessionCookie(t, login)
	me := func() auth.Session {
		t.Helper()
		return response[auth.Session](t, request(api, "GET", "/api/me", "", cookie), 200)
	}
	a := me().Access
	if a == nil || a.Role != "club_member" || a.ReadOnly || a.MaxCars == nil || *a.MaxCars != 5 || a.InvitesLeft == nil || *a.InvitesLeft != 2 || a.SubscribeURL != url {
		t.Fatalf("new subscription = %+v", a)
	}
	requireStatus(t, request(api, "POST", "/api/invites", "", cookie, "Idempotency-Key", "link-1"), 201)
	requireStatus(t, request(api, "POST", "/api/invites", "", cookie, "Idempotency-Key", "link-2"), 201)
	requireErrorCode(t, request(api, "POST", "/api/invites", "", cookie, "Idempotency-Key", "link-3"), 409, "invite_quota", "")
	for i := 2; i <= 5; i++ {
		requireStatus(t, request(api, "POST", carsPath, fmt.Sprintf(`{"name":"Garage %d"}`, i), cookie), 201)
	}
	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"Extra"}`, cookie), 403, "car_limit_reached", "")
	if err := gate.ApplyChatMember(ctx, -100, member, false); err != nil {
		t.Fatal(err)
	}
	lost := me()
	if lost.Access == nil || lost.Access.Role != "read_only" || !lost.Access.ReadOnly || len(lost.Cars) != 5 {
		t.Fatalf("expired: %+v", lost)
	}
	for _, car := range lost.Cars {
		if car.WritesAllowed {
			t.Fatal("expired garage still writable")
		}
		path := carPath(car.ID)
		requireStatus(t, request(api, "GET", path+"/expenses/csv/export", "", cookie), 200)
		requireStatus(t, request(api, "GET", path+"/service-book", "", cookie), 200)
		requireErrorCode(t, request(api, "PATCH", path, `{"name":"Blocked"}`, cookie), 403, "READ_ONLY", "")
	}
	requireErrorCode(t, request(api, "POST", "/api/invites", "", cookie, "Idempotency-Key", "blocked"), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "POST", "/api/access/recheck", "", cookie, "Origin", "https://other.example"), 403, "forbidden_origin", "")
	checker.err = access.ErrMembershipUnavailable
	requireErrorCode(t, request(api, "POST", "/api/access/recheck", "", cookie), 503, "access_unavailable", "")
	if !me().Access.ReadOnly {
		t.Fatal("renewed access without membership confirmation")
	}
	checker.err = nil
	now = now.Add(access.DefaultRefreshInterval)
	restored := response[auth.Session](t, request(api, "POST", "/api/access/recheck", "", cookie), 200)
	if restored.Access == nil || restored.Access.ReadOnly || restored.Access.InvitesLeft == nil || *restored.Access.InvitesLeft != 0 || len(restored.Cars) != 5 {
		t.Fatalf("restored: %+v", restored)
	}
	requireStatus(t, request(api, "PATCH", carPath(restored.Cars[0].ID), `{"name":"Restored"}`, cookie), 200)
	retry := request(api, "POST", "/api/v1/auth/access/refresh", "", cookie)
	requireErrorCode(t, retry, 429, "access_refresh_limited", "")
	if retry.Header().Get("Retry-After") != "10" {
		t.Fatal("recheck aliases must share a 10s cooldown")
	}
}

func TestCheckoutAvailabilityMatchesSession(t *testing.T) {
	t.Parallel()
	db := openGarage(t, t.TempDir(), auth.Config{}, "").db
	const url = "https://web.tribute.tg/s/test"
	ready := false
	gate := access.NewGate(db, access.Config{ChatID: -101, Checker: formerMember{}, TributeURL: url, CheckoutReady: func() bool { return ready }})
	identity := auth.New(db, auth.Config{Access: gate, BotToken: testBotToken})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{})
	for _, available := range []bool{false, true, false} {
		ready = available
		redirect := request(api, "GET", "/api/v1/access/subscribe?url=https://example.org&start=secret", "", nil)
		requireStatus(t, redirect, http.StatusFound)
		target := "/?auth=access_unavailable"
		if available {
			target = url
		}
		if redirect.Header().Get("Location") != target || redirect.Header().Get("Referrer-Policy") != "no-referrer" || redirect.Header().Get("Cache-Control") != "no-store" || len(redirect.Result().Cookies()) > 0 {
			t.Fatal("unsafe checkout redirect")
		}
		session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", nil), 200)
		if (session.TributeURL == url) != available || !available && session.TributeURL != "" {
			t.Fatal("checkout link inconsistent with readiness")
		}
	}
}
