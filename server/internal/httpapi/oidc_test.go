package httpapi_test

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
)

const (
	mockClientID     = "checkin-test"
	mockClientSecret = "test-secret"
	mockCallback     = "http://checkin.example/api/v1/auth/telegram/callback"
	mockPicture      = "https://cdn4.telesco.pe/file/owner.jpg"
)

type authorization struct {
	nonce     string
	challenge string
	owner     int64
	subject   string
	picture   string
}

func mockTelegram(t *testing.T) *httptest.Server {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	codes := make(map[string]authorization)
	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		issuer := "http://" + r.Host
		writeMockJSON(w, map[string]any{
			"issuer":                                issuer,
			"authorization_endpoint":                issuer + "/auth",
			"token_endpoint":                        issuer + "/token",
			"jwks_uri":                              issuer + "/keys",
			"id_token_signing_alg_values_supported": []string{"RS256"},
		})
	})
	mux.HandleFunc("GET /keys", func(w http.ResponseWriter, r *http.Request) {
		writeMockJSON(w, map[string]any{"keys": []map[string]string{{
			"kty": "RSA", "kid": "mock-telegram", "use": "sig", "alg": "RS256",
			"n": base64.RawURLEncoding.EncodeToString(key.N.Bytes()),
			"e": base64.RawURLEncoding.EncodeToString(big.NewInt(int64(key.E)).Bytes()),
		}}})
	})
	mux.HandleFunc("GET /auth", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("client_id") != mockClientID || q.Get("redirect_uri") != mockCallback ||
			q.Get("response_type") != "code" || q.Get("code_challenge_method") != "S256" ||
			q.Get("scope") != "openid profile" || q.Get("state") == "" || q.Get("nonce") == "" ||
			q.Get("code_challenge") == "" {
			http.Error(w, "invalid authorization request", http.StatusBadRequest)
			return
		}
		a := authorization{nonce: q.Get("nonce"), challenge: q.Get("code_challenge"), owner: ownerID, subject: "opaque-subject", picture: mockPicture}
		switch q.Get("identity") {
		case "other":
			a.owner++
			a.subject = fmt.Sprint(ownerID)
			a.picture = "https://example.org/avatar.jpg"
		case "wrong-nonce":
			a.nonce = "different-nonce"
		}
		code := rand.Text()
		mu.Lock()
		codes[code] = a
		mu.Unlock()
		http.Redirect(w, r, mockCallback+"?"+url.Values{"code": {code}, "state": {q.Get("state")}}.Encode(), http.StatusFound)
	})
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
		user, secret, ok := r.BasicAuth()
		if !ok || user != mockClientID || secret != mockClientSecret || r.ParseForm() != nil ||
			r.PostForm.Get("client_id") != mockClientID || r.PostForm.Get("redirect_uri") != mockCallback ||
			r.PostForm.Get("grant_type") != "authorization_code" {
			http.Error(w, "invalid token request", http.StatusBadRequest)
			return
		}
		code := r.PostForm.Get("code")
		mu.Lock()
		a, ok := codes[code]
		delete(codes, code)
		mu.Unlock()

		verifier := r.PostForm.Get("code_verifier")
		challenge := sha256.Sum256([]byte(verifier))
		if !ok || len(verifier) < 43 || a.challenge != base64.RawURLEncoding.EncodeToString(challenge[:]) {
			http.Error(w, "invalid code or verifier", http.StatusBadRequest)
			return
		}
		now := time.Now()
		token, err := signedJWT(key, map[string]any{
			"iss": "http://" + r.Host, "aud": mockClientID, "sub": a.subject,
			"exp": now.Add(time.Hour).Unix(), "iat": now.Unix(), "nonce": a.nonce,
			"id": a.owner, "name": "Владелец из Telegram", "picture": a.picture,
		})
		if err != nil {
			http.Error(w, "sign mock token", http.StatusInternalServerError)
			return
		}
		writeMockJSON(w, map[string]string{"access_token": "mock-token", "token_type": "Bearer", "id_token": token})
	})

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return server
}

func writeMockJSON(w http.ResponseWriter, body any) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(body)
}

func signedJWT(key *rsa.PrivateKey, claims map[string]any) (string, error) {
	body, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	encode := base64.RawURLEncoding.EncodeToString
	header := encode([]byte(`{"alg":"RS256","kid":"mock-telegram"}`))
	payload := header + "." + encode(body)
	sum := sha256.Sum256([]byte(payload))
	signature, err := rsa.SignPKCS1v15(rand.Reader, key, crypto.SHA256, sum[:])
	if err != nil {
		return "", err
	}
	return payload + "." + encode(signature), nil
}

func TestTelegramOIDCMembershipUnavailable(t *testing.T) {
	t.Parallel()
	telegram := mockTelegram(t)
	dir := t.TempDir()
	db := openGarage(t, dir, auth.Config{}, "").db
	identity := auth.New(db, auth.Config{
		Issuer: telegram.URL, ClientID: mockClientID, ClientSecret: mockClientSecret, RedirectURL: mockCallback,
		DevBypass: true, Access: access.NewGate(db, access.Config{
			ChatID: -100, Checker: &channelChecker{err: access.ErrMembershipUnavailable},
		}),
	})
	t.Cleanup(identity.Close)
	api := httpapi.New(db, identity, httpapi.Config{DataDir: dir})
	previous := devLogin(t, api)
	login := request(api, "GET", "/api/v1/auth/telegram/login?tab=journal", "", previous)
	requireStatus(t, login, http.StatusFound)
	client := telegram.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	provider, err := client.Get(login.Header().Get("Location") + "&identity=other")
	if err != nil {
		t.Fatal(err)
	}
	provider.Body.Close()
	callbackURL, err := provider.Location()
	if err != nil {
		t.Fatal(err)
	}
	callback := request(api, "GET", callbackURL.RequestURI(), "", sessionCookie(t, login))
	requireStatus(t, callback, http.StatusFound)
	if got := callback.Header().Get("Location"); got != "/?auth=access_unavailable&tab=journal" {
		t.Fatalf("membership outage redirect: %q", got)
	}
	requireStatus(t, request(api, "GET", carsPath, "", previous), http.StatusUnauthorized)
}

func TestTelegramOIDCAccountIsolation(t *testing.T) {
	t.Parallel()
	telegram := mockTelegram(t)
	config := auth.Config{
		Issuer: telegram.URL, ClientID: mockClientID,
		ClientSecret: mockClientSecret, RedirectURL: mockCallback,
	}
	openAPI := openGarage(t, t.TempDir(), config, "").handler

	for _, test := range []struct {
		closed   bool
		transfer bool
		name     string
		identity string
		badState bool
		noCookie bool
		noCode   bool
		userID   int64
		avatar   string
		admin    string
		wantPath string
	}{
		{name: "uninvited account", identity: "other", closed: true},
		{name: "pending buyer", identity: "other", transfer: true},
		{name: "second Telegram account", identity: "other", userID: ownerID + 1},
		{name: "nonce mismatch", identity: "wrong-nonce"},
		{name: "state mismatch", identity: "owner", badState: true},
		{name: "different browser", identity: "owner", noCookie: true},
		{name: "cancelled login", identity: "owner", noCode: true},
		{name: "original account", identity: "owner", userID: ownerID, avatar: mockPicture},
		{name: "admin members", identity: "owner", userID: ownerID, avatar: mockPicture, admin: "users", wantPath: "/admin"},
		{name: "admin invitations", identity: "owner", userID: ownerID, avatar: mockPicture, admin: "invites", wantPath: "/admin/invites"},
		{name: "admin ops", identity: "owner", userID: ownerID, avatar: mockPicture, admin: "ops", wantPath: "/admin/ops"},
		{name: "admin report", identity: "owner", userID: ownerID, avatar: mockPicture, admin: "analytics", wantPath: "/admin/analytics"},
		{name: "unknown admin section", identity: "owner", userID: ownerID, avatar: mockPicture, admin: "unknown", wantPath: "/"},
	} {
		t.Run(test.name, func(t *testing.T) {
			start, wantReturn := "/api/v1/auth/telegram/login", "/"
			api := openAPI
			if test.closed || test.transfer {
				beta := config
				beta.Invitations = &store.Invitations{}
				api = openGarage(t, t.TempDir(), beta, "").handler
			}
			if test.admin != "" {
				start += "?admin=" + test.admin
				wantReturn = test.wantPath
			} else if test.userID == ownerID || test.closed || test.noCode || test.noCookie {
				start += "?car=2&tab=maintenance&item=5&redirect=https://external.invalid"
				wantReturn = "/?car=2&item=5&tab=maintenance"
			} else if test.transfer {
				start += "?transfer=1"
			}
			login := request(api, "GET", start, "", nil)
			requireStatus(t, login, http.StatusFound)
			preLogin := sessionCookie(t, login)
			authURL, err := url.Parse(login.Header().Get("Location"))
			if err != nil || !strings.HasPrefix(authURL.String(), telegram.URL+"/auth?") {
				t.Fatalf("unexpected authorization URL: %v, %v", authURL, err)
			}
			query := authURL.Query()
			if query.Has("transfer") || query.Has("admin") {
				t.Fatal("login intent forwarded to OIDC provider")
			}
			query.Set("identity", test.identity)
			authURL.RawQuery = query.Encode()

			client := telegram.Client()
			client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
			r, err := http.NewRequestWithContext(t.Context(), "GET", authURL.String(), nil)
			if err != nil {
				t.Fatal(err)
			}
			providerResponse, err := client.Do(r)
			if err != nil {
				t.Fatal(err)
			}
			providerResponse.Body.Close()
			if providerResponse.StatusCode != http.StatusFound {
				t.Fatalf("unexpected provider response: %d", providerResponse.StatusCode)
			}
			callbackURL, err := providerResponse.Location()
			if err != nil {
				t.Fatal(err)
			}
			callbackQuery := callbackURL.Query()
			callbackQuery.Set("admin", "invites")
			if test.closed {
				// Only the intent saved before leaving for Telegram is trusted.
				callbackQuery.Set("transfer", "1")
			}
			if test.badState {
				callbackQuery.Set("state", "mismatched")
			}
			if test.noCode {
				callbackQuery.Del("code")
				callbackQuery.Set("error", "access_denied")
			}
			callbackURL.RawQuery = callbackQuery.Encode()
			if test.noCookie {
				preLogin = nil
			}
			callback := request(api, "GET", callbackURL.RequestURI(), "", preLogin)
			requireStatus(t, callback, http.StatusFound)
			requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", preLogin), http.StatusUnauthorized)
			if test.transfer {
				if got := callback.Header().Get("Location"); got != "/?transfer=1" {
					t.Fatalf("transfer redirect: %q", got)
				}
				pending := sessionCookie(t, callback)
				session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", pending), 200)
				if pending.Value == preLogin.Value || session.Authenticated || !session.TransferPending || session.User != nil {
					t.Fatalf("unexpected pending session: %+v", session)
				}
				requireStatus(t, request(api, "GET", carsPath, "", pending), 401)
				return
			}
			if test.userID == 0 && !test.closed {
				wantLocation := "/?auth=invalid_login"
				if test.noCode {
					wantLocation += "&car=2&item=5&tab=maintenance"
				}
				if got := callback.Header().Get("Location"); got != wantLocation {
					t.Fatalf("failed callback redirected to %q, want %q", got, wantLocation)
				}
				cookie := preLogin
				if len(callback.Result().Cookies()) > 0 {
					if test.noCookie {
						t.Fatal("callback without a session cookie set a new cookie")
					}
					cookie = sessionCookie(t, callback)
				}
				session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
				if session.Authenticated || session.TransferPending || session.User != nil {
					t.Fatal("failed callback authenticated the browser")
				}
				return
			}

			if test.closed {
				if got := callback.Header().Get("Location"); got != "/?auth=closed_beta&car=2&item=5&tab=maintenance" {
					t.Fatalf("closed beta redirect: %q", got)
				}
				return
			}
			if location := callback.Header().Get("Location"); location != wantReturn {
				t.Fatalf("callback redirected to %q", location)
			}
			postLogin := sessionCookie(t, callback)
			if postLogin.Value == preLogin.Value {
				t.Fatal("login did not renew session token")
			}
			session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", postLogin), http.StatusOK)
			if !session.Authenticated || !session.AuthModes.TelegramOIDC || session.AuthModes.DevBypass ||
				session.User == nil || session.User.TelegramID != test.userID || session.User.DisplayName != "Владелец из Telegram" ||
				session.User.AvatarURL != test.avatar {
				t.Fatalf("unexpected authenticated session: %+v", session)
			}
			cars := listCars(t, api, postLogin)
			if len(cars) != 1 {
				t.Fatalf("expected one car on first login: %+v", cars)
			}
			if test.userID == ownerID {
				requireStatus(t, request(api, "GET", "/api/v1/cars/1", "", postLogin), http.StatusNotFound)
			}
		})
	}
}

func TestTelegramOIDCPreservesActionBankAndMonthParams(t *testing.T) {
	t.Parallel()
	telegram := mockTelegram(t)
	config := auth.Config{
		Issuer: telegram.URL, ClientID: mockClientID,
		ClientSecret: mockClientSecret, RedirectURL: mockCallback,
	}
	api := openGarage(t, t.TempDir(), config, "").handler
	login := request(api, "GET", "/api/v1/auth/telegram/login?car=3&tab=expenses&action=receipt&bank=1&month=2026-11&evil=drop", "", nil)
	requireStatus(t, login, http.StatusFound)
	preLogin := sessionCookie(t, login)

	client := telegram.Client()
	client.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	provider, err := client.Get(login.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	provider.Body.Close()
	callbackURL, err := provider.Location()
	if err != nil {
		t.Fatal(err)
	}
	callback := request(api, "GET", callbackURL.RequestURI(), "", preLogin)
	requireStatus(t, callback, http.StatusFound)
	if got := callback.Header().Get("Location"); got != "/?action=receipt&bank=1&car=3&month=2026-11&tab=expenses" {
		t.Fatalf("deep-link redirect = %q, want /?action=receipt&bank=1&car=3&month=2026-11&tab=expenses", got)
	}
}
