package httpapi_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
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

const testBotToken = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11"

type errorEnvelope struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Field   string `json:"field"`
	} `json:"error"`
}

func signedInitData(t *testing.T, botToken string, authDate time.Time, user *initdata.User) string {
	t.Helper()
	payload := map[string]string{"query_id": "AAHdF6IQAAAAAN0XohDhrOrc"}
	if user != nil {
		rawUser, err := json.Marshal(user)
		if err != nil {
			t.Fatal(err)
		}
		payload["user"] = string(rawUser)
	}
	hash := initdata.Sign(payload, botToken, authDate)
	values := url.Values{}
	for k, v := range payload {
		values.Set(k, v)
	}
	values.Set("auth_date", strconv.FormatInt(authDate.Unix(), 10))
	values.Set("hash", hash)
	return values.Encode()
}

func miniAppRequest(t *testing.T, api http.Handler, rawInitData string, cookie *http.Cookie, headers ...string) *httptest.ResponseRecorder {
	t.Helper()
	body, err := json.Marshal(struct {
		InitData string `json:"initData"`
	}{InitData: rawInitData})
	if err != nil {
		t.Fatal(err)
	}
	return request(api, "POST", "/api/v1/auth/telegram/miniapp", string(body), cookie, headers...)
}

func requireErrorCode(t *testing.T, w *httptest.ResponseRecorder, status int, code, field string) {
	t.Helper()
	errBody := response[errorEnvelope](t, w, status)
	if errBody.Error.Code != code || errBody.Error.Field != field {
		t.Fatalf("got error %+v, want code=%q field=%q", errBody.Error, code, field)
	}
}

func TestMiniAppUnconfigured(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), auth.Config{}, "").handler

	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", nil), http.StatusOK)
	if session.AuthModes.TelegramMiniApp {
		t.Fatalf("expected telegramMiniApp=false without BotToken: %+v", session)
	}

	raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID, FirstName: "Иван"})
	w := miniAppRequest(t, api, raw, nil)
	requireErrorCode(t, w, http.StatusServiceUnavailable, "miniapp_unavailable", "")
	if len(w.Result().Cookies()) != 0 {
		t.Fatalf("unconfigured miniapp login set cookies: %v", w.Result().Cookies())
	}
}

func TestMiniAppHistoryTransferGuest(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	identity := auth.New(garage.db, auth.Config{
		BotToken: testBotToken, DevBypass: true, Access: access.NewGate(garage.db, access.Config{}),
	})
	t.Cleanup(identity.Close)
	api := httpapi.New(garage.db, identity, httpapi.Config{DataDir: dir})
	seller := devLogin(t, api)
	requireStatus(t, request(api, "PUT", carsPath+"/1/onboarding", `{"name":"Civic","odometerKm":65000}`, seller), 204)
	issue := request(api, "POST", carsPath+"/1/service-book/transfer", "", seller)
	link := response[struct{ Path string }](t, issue, 201)
	token, found := strings.CutPrefix(link.Path, "/#transfer=")
	if !found || token == "" {
		t.Fatal("expected transfer token in URL fragment")
	}

	const miniApp = "/api/v1/auth/telegram/miniapp"
	const accept = "/api/v1/history-transfers/accept"
	const buyerID = ownerID + 1
	user := &initdata.User{ID: buyerID, FirstName: "Ирина", PhotoURL: mockPicture}
	raw := signedInitData(t, testBotToken, time.Now(), user)
	requireErrorCode(t, miniAppRequest(t, api, raw, nil), 403, "access_required", "")
	body := fmt.Sprintf(`{"initData":%q,"transfer":true}`, raw)
	requireStatus(t, request(api, "POST", miniApp, strings.Replace(body, "hash=", "hash=x", 1), nil), 401)

	// Switching Telegram identities must discard the previous garage.
	previous := devLogin(t, api)
	login := request(api, "POST", miniApp, body, previous)
	session := response[auth.Session](t, login, 200)
	pending := sessionCookie(t, login)
	if !session.TransferPending || session.Authenticated || session.User != nil || session.Cars != nil ||
		pending.MaxAge <= 0 || pending.MaxAge > 15*60+1 {
		t.Fatalf("expected short-lived pending identity: %+v, age %d", session, pending.MaxAge)
	}
	requireStatus(t, request(api, "GET", carsPath, "", previous), 401)
	requireStatus(t, request(api, "GET", carsPath, "", pending), 401)
	requireStatus(t, request(api, "POST", carsPath, `{"name":"Test"}`, pending), 401)
	payload := fmt.Sprintf(`{"token":%q}`, token)
	requireStatus(t, request(api, "POST", accept, payload, nil), 401)
	requireStatus(t, request(api, "POST", accept, payload, pending, "Origin", "https://evil.example"), 403)
	requireStatus(t, request(api, "POST", accept, fmt.Sprintf(`{"token":%q}`, strings.Repeat("A", len(token))), pending), 404)
	if _, err := garage.db.UserByTelegram(t.Context(), buyerID); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("buyer account created before redemption: %v", err)
	}

	accepted := request(api, "POST", accept, payload, pending)
	car := response[struct{ Car domain.CarOption }](t, accepted, 201).Car
	buyer := sessionCookie(t, accepted)
	session = response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", buyer), 200)
	if session.TransferPending || !session.Authenticated || session.User == nil || session.User.TelegramID != buyerID ||
		session.User.DisplayName != user.FirstName || session.User.AvatarURL != user.PhotoURL ||
		session.Access == nil || session.Access.Status != domain.AccessInvitedGuest ||
		len(session.Cars) != 1 || session.Cars[0].ID != car.ID || car.ID == 1 || car.Name != "Civic" {
		t.Fatalf("unexpected guest session: %+v, car %+v", session, car)
	}
	requireStatus(t, request(api, "POST", accept, payload, pending), 401)
	requireStatus(t, request(api, "GET", carsPath+"/1", "", buyer), 404)
	if cars := listCars(t, api, seller); len(cars) != 1 || cars[0].ArchivedAt == nil {
		t.Fatalf("seller's car not archived: %+v", cars)
	}
	relogin := response[auth.Session](t, miniAppRequest(t, api, raw, buyer), 200)
	if !relogin.Authenticated || relogin.TransferPending || len(relogin.Cars) != 1 || relogin.Cars[0].ID != car.ID {
		t.Fatalf("guest could not sign in again: %+v", relogin)
	}
}

func TestMiniAppSharedGarageAndDisplayNames(t *testing.T) {
	t.Parallel()
	config := auth.Config{
		DevBypass:     true,
		BotToken:      testBotToken,
		MiniAppMaxAge: time.Hour,
	}
	api := openGarage(t, t.TempDir(), config, "").handler

	// Create an expense from a browser/dev session first.
	browserCookie := devLogin(t, api)
	created := response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, browserCookie), http.StatusCreated)

	// Log in from a fresh Mini App session with full name and verify it sees the exact same garage.
	raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{
		ID:        ownerID,
		FirstName: " Алексей ",
		LastName:  " Петров ",
		Username:  "apetrov",
	})
	login := miniAppRequest(t, api, raw, nil)
	session := response[auth.Session](t, login, http.StatusOK)
	if !session.Authenticated || !session.AuthModes.TelegramMiniApp || session.User == nil ||
		session.User.TelegramID != ownerID || session.User.DisplayName != "Алексей Петров" {
		t.Fatalf("unexpected Mini App session: %+v", session)
	}
	miniAppCookie := sessionCookie(t, login)

	expenses := response[expensesList](t, request(api, "GET", "/api/v1/cars/1/expenses?month=2026-12", "", miniAppCookie), http.StatusOK)
	if len(expenses.Items) != 1 || expenses.Items[0].ID != created.ID || expenses.Items[0].Amount != created.Amount {
		t.Fatalf("Mini App session did not see shared expense: %+v", expenses.Items)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-12", "", miniAppCookie), 320000, 1, 1, 48.5)

	// Re-authenticating with an existing session cookie must renew the session token and support username fallback.
	usernameRaw := signedInitData(t, testBotToken, time.Now(), &initdata.User{
		ID:       ownerID,
		Username: "garage_owner",
	})
	renewed := miniAppRequest(t, api, usernameRaw, miniAppCookie)
	renewedSession := response[auth.Session](t, renewed, http.StatusOK)
	if renewedSession.User == nil || renewedSession.User.DisplayName != "garage_owner" {
		t.Fatalf("expected username fallback display name, got %+v", renewedSession)
	}
	renewedCookie := sessionCookie(t, renewed)
	if renewedCookie.Value == miniAppCookie.Value {
		t.Fatal("Mini App login did not renew pre-existing session token")
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", miniAppCookie), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", renewedCookie), http.StatusOK)

	// A login without profile details does not erase the saved display name.
	namelessRaw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID})
	nameless := miniAppRequest(t, api, namelessRaw, nil)
	namelessSession := response[auth.Session](t, nameless, http.StatusOK)
	if namelessSession.User == nil || namelessSession.User.DisplayName != "garage_owner" {
		t.Fatalf("login without a name erased the saved profile: %+v", namelessSession)
	}
	otherRaw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID + 1, FirstName: "Анна"})
	otherLogin := miniAppRequest(t, api, otherRaw, renewedCookie)
	other := response[auth.Session](t, otherLogin, http.StatusOK)
	if other.User == nil || other.User.ID == session.User.ID || other.User.TelegramID != ownerID+1 {
		t.Fatalf("unexpected second Mini App account: %+v", other)
	}
	if len(session.Cars) != 1 || session.Cars[0].ID != 1 || len(other.Cars) != 1 || other.Cars[0].ID == 1 {
		t.Fatalf("wrong garage after switching Mini App accounts: %+v -> %+v", session.Cars, other.Cars)
	}
	requireStatus(t, request(api, "GET", "/api/v1/cars/1/expenses", "", sessionCookie(t, otherLogin)), http.StatusNotFound)
}

func TestMiniAppAvatarIsSessionOnly(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), auth.Config{BotToken: testBotToken, DevBypass: true}, "").handler
	const photo = "https://t.me/i/userpic/320/owner.svg"
	now := time.Now()
	raw := signedInitData(t, testBotToken, now.Add(-2*time.Second), &initdata.User{ID: ownerID, PhotoURL: photo})
	tampered := strings.Replace(raw, "owner.svg", "other.svg", 1)
	requireStatus(t, miniAppRequest(t, api, tampered, nil), http.StatusUnauthorized)
	login := miniAppRequest(t, api, raw, nil)
	if session := response[auth.Session](t, login, 200); session.User == nil || session.User.AvatarURL != photo {
		t.Fatalf("Mini App login = %+v", session.User)
	}
	cookie := sessionCookie(t, login)
	otherSession := devLogin(t, api)
	checkPhoto := func(cookie *http.Cookie, want string) {
		t.Helper()
		session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), 200)
		if session.User == nil || session.User.AvatarURL != want {
			t.Fatalf("session = %+v, want avatar %q", session.User, want)
		}
	}
	checkPhoto(otherSession, "")
	checkPhoto(cookie, photo)
	relogin := request(api, "POST", "/api/v1/auth/dev-login", `{"telegramId":202}`, cookie)
	requireStatus(t, relogin, 200)
	checkPhoto(sessionCookie(t, relogin), "")

	login = miniAppRequest(t, api, signedInitData(t, testBotToken, now.Add(-time.Second), &initdata.User{ID: ownerID, PhotoURL: photo}), nil)
	requireStatus(t, login, http.StatusOK)
	noPhoto := signedInitData(t, testBotToken, now, &initdata.User{ID: ownerID})
	renewed := miniAppRequest(t, api, noPhoto, sessionCookie(t, login))
	requireStatus(t, renewed, 200)
	checkPhoto(sessionCookie(t, renewed), "")
}

func TestMiniAppIgnoresBadAvatar(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), auth.Config{BotToken: testBotToken}, "").handler
	for _, photo := range []string{
		"http://t.me/user.jpg", "https://t.me.evil.example/avatar", "https://eviltelegram.org/avatar",
		"https://name@t.me/avatar", "https://t.me:8000/avatar", "javascript:alert(1)", "https://%zz",
	} {
		raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID, PhotoURL: photo})
		login := miniAppRequest(t, api, raw, nil)
		session := response[auth.Session](t, login, http.StatusOK)
		if session.User == nil || session.User.TelegramID != ownerID || strings.Contains(login.Body.String(), "avatarUrl") {
			t.Fatalf("login with photo %v = %s", photo, login.Body.String())
		}
	}
}

func TestMiniAppRejections(t *testing.T) {
	t.Parallel()
	config := auth.Config{
		BotToken:      testBotToken,
		MiniAppMaxAge: 10 * time.Minute,
	}
	api := openGarage(t, t.TempDir(), config, "").handler

	validNow := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID, FirstName: "Владелец"})
	tampered := validNow[:len(validNow)-1] + "0"
	if tampered == validNow {
		tampered = validNow[:len(validNow)-1] + "1"
	}

	tests := []struct {
		name     string
		initData string
		headers  []string
		status   int
		code     string
		field    string
	}{
		{
			name:     "tampered signature",
			initData: tampered,
			status:   http.StatusUnauthorized,
			code:     "invalid_init_data",
		},
		{
			name:     "wrong bot token",
			initData: signedInitData(t, "999999:WRONG-TOKEN", time.Now(), &initdata.User{ID: ownerID, FirstName: "Владелец"}),
			status:   http.StatusUnauthorized,
			code:     "invalid_init_data",
		},
		{
			name:     "expired auth_date",
			initData: signedInitData(t, testBotToken, time.Now().Add(-15*time.Minute), &initdata.User{ID: ownerID, FirstName: "Владелец"}),
			status:   http.StatusUnauthorized,
			code:     "init_data_expired",
		},
		{
			name:     "missing user",
			initData: signedInitData(t, testBotToken, time.Now(), nil),
			status:   http.StatusUnauthorized,
			code:     "invalid_init_data",
		},
		{
			name:     "empty initData",
			initData: "   ",
			status:   http.StatusBadRequest,
			code:     "invalid_login",
			field:    "initData",
		},
		{
			name:     "cross-origin request",
			initData: validNow,
			headers:  []string{"Origin", "https://evil.example"},
			status:   http.StatusForbidden,
			code:     "forbidden_origin",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w := miniAppRequest(t, api, tc.initData, nil, tc.headers...)
			requireErrorCode(t, w, tc.status, tc.code, tc.field)
			if len(w.Result().Cookies()) != 0 {
				t.Fatalf("rejected Mini App login created cookie: %v", w.Result().Cookies())
			}
		})
	}
}

func TestMiniAppOneExchangePerWebView(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), auth.Config{BotToken: testBotToken}, "")
	user := &initdata.User{ID: ownerID}
	raw := signedInitData(t, testBotToken, time.Now(), user)
	login := miniAppRequest(t, f.handler, raw, nil)
	requireStatus(t, login, 200)
	cookie := sessionCookie(t, login)
	requireStatus(t, miniAppRequest(t, f.handler, raw, cookie), 200)
	requireStatus(t, miniAppRequest(t, f.handler, raw, nil), 401)
	requireStatus(t, miniAppRequest(t, f.handler, raw+"&auth_date=1", nil), 401)
	requireStatus(t, request(f.handler, "POST", "/api/v1/auth/logout", "", cookie), 204)
	requireStatus(t, miniAppRequest(t, f.handler, raw, cookie), 401)
	for _, age := range []time.Duration{-6 * time.Minute, time.Minute} {
		requireStatus(t, miniAppRequest(t, f.handler, signedInitData(t, testBotToken, time.Now().Add(age), user), nil), 401)
	}
	requireStatus(t, miniAppRequest(t, f.handler, signedInitData(t, testBotToken, time.Now().Add(-2*time.Second), user), nil), 200)
}

func TestMiniAppConcurrentExchange(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), auth.Config{BotToken: testBotToken}, "")
	raw := signedInitData(t, testBotToken, time.Now(), &initdata.User{ID: ownerID})
	body := fmt.Sprintf(`{"initData":%q}`, raw)
	results := make(chan int, 2)
	for range 2 {
		go func() {
			results <- request(f.handler, "POST", "/api/v1/auth/telegram/miniapp", body, nil).Code
		}()
	}
	a, b := <-results, <-results
	if !(a == 200 && b == 401 || a == 401 && b == 200) {
		t.Fatalf("expected exactly one successful exchange, got %d and %d", a, b)
	}
}
