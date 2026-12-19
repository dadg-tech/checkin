package httpapi_test

import (
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	initdata "github.com/telegram-mini-apps/init-data-golang"
)

const adminPath = "/api/v1/admin"

func openBetaAdmin(t *testing.T, whitelistIDs ...int64) (*store.Store, http.Handler) {
	t.Helper()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	db.SetWhitelistTelegramIDs(whitelistIDs)
	for _, id := range whitelistIDs {
		if _, err := db.EnsureUserWithDefaultCar(t.Context(), id, ""); err != nil {
			t.Fatal(err)
		}
	}
	invites, err := store.NewInvitations(db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID, Invitations: invites})
	t.Cleanup(identity.Close)
	return db, httpapi.New(db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
}

func TestAdminRequiresOwnerSession(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), auth.Config{BotToken: testBotToken, OwnerTelegramID: ownerID}, "")
	api := garage.handler
	login := func(id int64, admin bool) *http.Cookie {
		t.Helper()
		raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: id})
		w := miniAppRequest(t, api, raw, nil)
		if got := response[auth.Session](t, w, 200).IsAdmin; got != admin {
			t.Fatalf("isAdmin for Telegram ID %d = %v", id, got)
		}
		return sessionCookie(t, w)
	}
	member := login(ownerID+1, false)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID+1); err != nil {
		t.Fatal(err)
	}
	owner := login(ownerID, true)
	for _, route := range []struct{ method, path string }{
		{"GET", "/summary"}, {"GET", "/users"}, {"GET", "/invites"}, {"GET", "/analytics"}, {"GET", "/ops"}, {"GET", "/errors"},
		{"PUT", "/users/1/whitelist"}, {"DELETE", "/invites/1"},
	} {
		path := adminPath + route.path
		requireStatus(t, request(api, route.method, path, "", nil), 401)
		requireErrorCode(t, request(api, route.method, path, "", member), 403, "admin_required", "")
		if route.method != "GET" {
			requireErrorCode(t, request(api, route.method, path, "", owner, "Origin", "https://another.example"), 403, "forbidden_origin", "")
		}
	}
	requireStatus(t, request(api, "GET", adminPath+"/summary", "", owner), 200)
	car := listCars(t, api, member)[0]
	requireStatus(t, request(api, "GET", fmt.Sprintf("%s/%d", carsPath, car.ID), "", owner), 404)

	// The default dev-login ID must not become an implicit administrator.
	unconfigured := openGarage(t, t.TempDir(), devConfig(), "").handler
	requireErrorCode(t, request(unconfigured, "GET", adminPath+"/summary", "", devLogin(t, unconfigured)), 403, "admin_required", "")
}

func TestAdminUserPlans(t *testing.T) {
	t.Parallel()
	const pinnedID = 99887766
	db, api := openBetaAdmin(t, pinnedID)
	admin := devLogin(t, api)
	user, err := db.EnsureUserWithDefaultCar(t.Context(), 101, "Анна")
	if err != nil {
		t.Fatal(err)
	}
	member := loginAs(t, api, user.TelegramID)
	type account struct {
		store.AdminUser
		WhitelistLocked bool
	}
	find := func(q string) account {
		t.Helper()
		w := request(api, "GET", adminPath+"/users?q="+url.QueryEscape(q), "", admin)
		page := response[struct{ Users []account }](t, w, 200)
		if len(page.Users) != 1 || strings.Contains(w.Body.String(), "Секрет") || strings.Contains(w.Body.String(), "notifications") {
			t.Fatalf("unexpected user listing: %s", w.Body.String())
		}
		return page.Users[0]
	}
	locked := find("998877")
	if locked.TelegramID != pinnedID || !locked.WhitelistLocked || !locked.Whitelisted || locked.AccessStatus != domain.AccessClubMember || locked.AccessSource != domain.AccessSourceWhitelist {
		t.Fatalf("wrong configured whitelist: %+v", locked)
	}
	pathOf := func(id domain.UserID) string { return fmt.Sprintf("%s/users/%d/whitelist", adminPath, id) }
	const off = `{"whitelisted":false}`
	requireErrorCode(t, request(api, "PUT", pathOf(locked.ID), off, admin), 409, "whitelist_locked", "")
	requireErrorCode(t, request(api, "PUT", pathOf(0), off, admin), 400, "validation_error", "id")
	requireStatus(t, request(api, "PUT", pathOf(9999), off, admin), 404)
	path := pathOf(user.ID)
	for _, body := range []string{`{}`, `{"whitelisted":"yes"}`, `{"note":"слишком` + strings.Repeat("а", 200) + `","whitelisted":true}`} {
		requireStatus(t, request(api, "PUT", path, body, admin), 400)
	}
	requireStatus(t, request(api, "PUT", path, `{"whitelisted":true,"note":"друг"}`, admin), 204)
	requireErrorCode(t, request(api, "GET", adminPath+"/users", "", member), 403, "admin_required", "")
	requireStatus(t, request(api, "POST", carsPath, `{"name":"Секрет"}`, member), 201)
	requireStatus(t, request(api, "PUT", path, off, admin), 204)
	if got := find("аНН"); got.ID != user.ID || got.WhitelistLocked || got.Whitelisted || got.AccessStatus != domain.AccessInvitedGuest || got.ActiveCarCount != 2 || got.WhitelistNote != "друг" {
		t.Fatalf("unexpected member after whitelist removal: %+v", got)
	}
	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", member), 200)
	if session.User == nil || session.Access == nil || session.Access.Status != domain.AccessInvitedGuest || session.User.CarLimit != 1 || session.IsAdmin {
		t.Fatalf("incorrect member session: %+v", session)
	}
	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"Третья"}`, member), 403, "car_limit_reached", "")
}

func TestAdminInvites(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	admin := devLogin(t, api)
	member := loginAs(t, api, 101)
	if err := db.SaveChannelMember(t.Context(), 101, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	issue := func(key string) (int64, string) {
		t.Helper()
		w := request(api, "POST", "/api/v1/invites", "", member, "Idempotency-Key", key)
		invite := response[store.IssuedInvite](t, w, 201)
		_, code, ok := strings.Cut(invite.URL, "?start=inv_")
		if !ok || invite.ID <= 0 {
			t.Fatal("missing invite code or ID")
		}
		return invite.ID, code
	}
	usedID, used := issue("first-private-key")
	pendingID, pending := issue("second-private-key")
	if _, err := db.AdmitTelegramUser(t.Context(), 102, "Анна", used); err != nil {
		t.Fatal(err)
	}
	const path = adminPath + "/invites"
	list := func() []store.AdminInvite {
		t.Helper()
		w := request(api, "GET", path, "", admin)
		page := response[struct{ Invites []store.AdminInvite }](t, w, 200)
		if len(page.Invites) != 2 || w.Header().Get("Cache-Control") != "no-store" ||
			strings.Contains(w.Body.String(), used) || strings.Contains(w.Body.String(), pending) || strings.Contains(w.Body.String(), "private-key") {
			t.Fatal("invite list incomplete, cacheable or exposes private data")
		}
		return page.Invites
	}
	rows := list()
	if rows[0].ID != pendingID || rows[0].Creator.TelegramID != 101 || rows[0].RevokedAt != nil ||
		rows[1].ID != usedID || rows[1].RedeemedBy == nil || rows[1].RedeemedBy.TelegramID != 102 {
		t.Fatalf("wrong invitation state: %+v", rows)
	}
	requireErrorCode(t, request(api, "DELETE", path+"/invalid", "", admin), 400, "validation_error", "id")
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, usedID), "", admin), 409, "invite_redeemed", "")
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, pendingID), "", admin), 204)
	if list()[0].RevokedAt == nil {
		t.Fatal("revocation missing from list")
	}
	if _, err := db.AdmitTelegramUser(t.Context(), 103, "", pending); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("admission with revoked link: %v", err)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/invites", "", member, "Idempotency-Key", "second-private-key"), 409, "invite_revoked", "")
	requireErrorCode(t, request(api, "POST", "/api/v1/invites", "", member, "Idempotency-Key", "third"), 409, "invite_quota", "")
	summary := response[map[string]int](t, request(api, "GET", adminPath+"/summary", "", admin), 200)
	if !maps.Equal(summary, map[string]int{"users": 3, "clubMembers": 2, "invitedGuests": 1, "readOnlyUsers": 0, "activeInvites": 0, "redeemedInvites": 1, "revokedInvites": 1}) {
		t.Fatalf("wrong beta summary: %v", summary)
	}
}

func TestAdminPagination(t *testing.T) {
	t.Parallel()
	db, api := openBetaAdmin(t)
	admin := devLogin(t, api)
	for i := range 20 {
		if _, err := db.EnsureUserWithDefaultCar(t.Context(), int64(100+i), ""); err != nil {
			t.Fatal(err)
		}
	}
	type page struct {
		Users   []store.AdminUser
		HasMore bool
	}
	first := response[page](t, request(api, "GET", adminPath+"/users", "", admin), 200)
	last := response[page](t, request(api, "GET", adminPath+"/users?offset=20", "", admin), 200)
	if len(first.Users) != 20 || !first.HasMore || len(last.Users) != 1 || last.HasMore || last.Users[0].TelegramID != ownerID {
		t.Fatalf("bad user pages: %+v, %+v", first, last)
	}
	for _, path := range []string{"/users?offset=-1", "/invites?offset=abc", "/users?q=" + strings.Repeat("a", 101)} {
		requireStatus(t, request(api, "GET", adminPath+path, "", admin), 400)
	}
}

func TestAdminEnvWhitelistRevocationAndManualIndependence(t *testing.T) {
	t.Parallel()
	const pinnedID = 44556677
	db, api := openBetaAdmin(t, pinnedID)
	admin := devLogin(t, api)

	var rawFlag int
	if err := db.DB.QueryRowContext(t.Context(), `SELECT whitelisted FROM users WHERE telegram_id = ?`, pinnedID).Scan(&rawFlag); err != nil || rawFlag != 0 {
		t.Fatalf("env whitelist mutated SQLite whitelisted = %d, err = %v", rawFlag, err)
	}

	pinnedCookie := loginAs(t, api, pinnedID)
	inviteStatus := response[store.InviteStatus](t, request(api, "GET", "/api/v1/invites", "", pinnedCookie), 200)
	if inviteStatus.Quota == nil || *inviteStatus.Quota != 0 || inviteStatus.Remaining == nil || *inviteStatus.Remaining != 0 {
		t.Fatalf("pinned invite quota = %+v", inviteStatus)
	}
	summary := response[store.AdminSummary](t, request(api, "GET", adminPath+"/summary", "", admin), 200)
	if summary.ClubMembers != 2 || summary.ReadOnlyUsers != 0 {
		t.Fatalf("summary before env removal = %+v", summary)
	}

	type account struct {
		store.AdminUser
		WhitelistLocked bool `json:"whitelistLocked"`
	}
	findPinned := func() account {
		t.Helper()
		w := request(api, "GET", adminPath+"/users?q=44556677", "", admin)
		page := response[struct{ Users []account }](t, w, 200)
		if len(page.Users) != 1 {
			t.Fatalf("expected 1 user, got %+v", page.Users)
		}
		return page.Users[0]
	}
	before := findPinned()
	if !before.Whitelisted || !before.WhitelistLocked || before.AccessStatus != domain.AccessClubMember || before.AccessSource != domain.AccessSourceWhitelist {
		t.Fatalf("before env removal = %+v", before)
	}

	// Simulate removing pinnedID from WHITELIST_TELEGRAM_IDS.
	db.SetWhitelistTelegramIDs(nil)

	after := findPinned()
	if after.Whitelisted || after.WhitelistLocked || after.AccessStatus != domain.AccessReadOnly || after.AccessSource != domain.AccessSourceNone {
		t.Fatalf("after env removal = %+v", after)
	}
	summary = response[store.AdminSummary](t, request(api, "GET", adminPath+"/summary", "", admin), 200)
	if summary.ClubMembers != 1 || summary.ReadOnlyUsers != 1 {
		t.Fatalf("summary after env removal = %+v", summary)
	}
	inviteStatus = response[store.InviteStatus](t, request(api, "GET", "/api/v1/invites", "", pinnedCookie), 200)
	if inviteStatus.Quota == nil || *inviteStatus.Quota != 0 {
		t.Fatalf("quota after env removal = %+v", inviteStatus)
	}
	sess := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", pinnedCookie), 200)
	if sess.Access == nil || sess.Access.Status != domain.AccessReadOnly {
		t.Fatalf("session after env removal = %+v", sess.Access)
	}

	// Manual whitelist persists in SQLite independently.
	whitelistURL := fmt.Sprintf("%s/users/%d/whitelist", adminPath, after.ID)
	requireStatus(t, request(api, "PUT", whitelistURL, `{"whitelisted":true,"note":"вручную"}`, admin), 204)
	manual := findPinned()
	if !manual.Whitelisted || manual.WhitelistLocked || manual.AccessStatus != domain.AccessClubMember || manual.WhitelistNote != "вручную" {
		t.Fatalf("manual whitelist = %+v", manual)
	}
}
