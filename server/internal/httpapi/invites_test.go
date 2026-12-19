package httpapi_test

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
	initdata "github.com/telegram-mini-apps/init-data-golang"
)

func TestBetaAdmissionAndSessionIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	dir := t.TempDir()
	db := openGarage(t, dir, auth.Config{}, "").db
	if _, err := db.EnsureUserWithDefaultCar(ctx, ownerID, ""); err != nil {
		t.Fatal(err)
	}
	invites, err := store.NewInvitations(db, ownerID, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	identity := auth.New(db, auth.Config{BotToken: testBotToken, OwnerTelegramID: ownerID, Invitations: invites})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir, Invitations: invites})
	const path = "/api/v1/invites"
	for _, method := range []string{"POST", "GET"} {
		requireStatus(t, request(api, method, path, "", nil), http.StatusUnauthorized)
	}
	signed := func(id int64) string { return signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: id}) }
	login := miniAppRequest(t, api, signed(ownerID), nil)
	requireStatus(t, login, 200)
	admin := sessionCookie(t, login)
	requireStatus(t, request(api, "POST", path, "", admin), 400)
	create := func(cookie *http.Cookie, key string) store.IssuedInvite {
		return response[store.IssuedInvite](t, request(api, "POST", path, "", cookie, "Idempotency-Key", key), 201)
	}
	link := create(admin, "first")
	if link.Remaining != nil || create(admin, "first").URL != link.URL {
		t.Fatal("admin retry changed invite or quota")
	}
	raw := signed(ownerID + 1)
	requireErrorCode(t, miniAppRequest(t, api, raw, admin), 403, "closed_beta", "")
	requireStatus(t, request(api, "GET", path, "", admin), 401)
	_, code, ok := strings.Cut(link.URL, "?start=inv_")
	if !ok {
		t.Fatal(link.URL)
	}
	if _, err := db.AdmitTelegramUser(ctx, ownerID+1, "", code); err != nil {
		t.Fatal(err)
	}
	joined := miniAppRequest(t, api, raw, nil)
	requireStatus(t, joined, 200)
	member := sessionCookie(t, joined)
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", member), 404)
	requireErrorCode(t, request(api, "POST", path, "", member, "Idempotency-Key", "guest"), 409, "invite_quota", "")
	if err := db.SaveChannelMember(ctx, ownerID+1, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	first := create(member, "first")
	if first.URL == link.URL {
		t.Fatal("key shared between accounts")
	}
	create(member, "second")
	requireErrorCode(t, request(api, "POST", path, "", member, "Idempotency-Key", "third"), 409, "invite_quota", "")
	history := request(api, "GET", "/api/invites", "", member)
	result := response[struct {
		store.InviteStatus
		Invites []store.FriendInvite `json:"invites"`
	}](t, history, http.StatusOK)
	if result.Remaining == nil || *result.Remaining != 0 || len(result.Invites) != 2 || result.Invites[1].ID != first.ID || strings.Contains(history.Body.String(), "inv_") || strings.Contains(history.Body.String(), "telegramId") {
		t.Fatalf("unexpected invite history: %s", history.Body.String())
	}
	retry := create(member, "first")
	if retry.URL != first.URL || retry.Remaining == nil || *retry.Remaining != 0 {
		t.Fatalf("retry: %+v", retry)
	}
}
