package httpapi_test

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"

	jose "github.com/go-jose/go-jose/v4"
)

const (
	mockDADGClientID = "checkin-web"
	mockDADGCallback = "http://checkin.example/api/v1/auth/dadg/callback"
)

type dadgAuthCode struct {
	nonce     string
	challenge string
	subject   string
	acr       string
	reauth    bool
}

type dadgMock struct {
	server *httptest.Server
	priv   ed25519.PrivateKey
}

func (m *dadgMock) URL() string { return m.server.URL }

func (m *dadgMock) signLinkProof(t *testing.T, typ string, claims map[string]any) string {
	t.Helper()
	header, _ := json.Marshal(map[string]any{"alg": "EdDSA", "typ": typ, "kid": "dadg-test-1"})
	payload, _ := json.Marshal(claims)
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
	sig := ed25519.Sign(m.priv, []byte(signingInput))
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)
}

type dadgMockOptions struct {
	subject        string
	acr            string
	authTime       int64
	linkID         string
	linkGeneration int64
}

func mockDADGID(t *testing.T, subject, acr string) *httptest.Server {
	t.Helper()
	return mockDADGIDWithAuthTime(t, subject, acr, 0)
}

func mockDADGIDWithAuthTime(t *testing.T, subject, acr string, authTime int64) *httptest.Server {
	t.Helper()
	return newDADGMock(t, dadgMockOptions{subject: subject, acr: acr, authTime: authTime}).server
}

func newDADGMock(t *testing.T, opts dadgMockOptions) *dadgMock {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	var mu sync.Mutex
	codes := make(map[string]dadgAuthCode)

	mux := http.NewServeMux()
	mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, r *http.Request) {
		issuer := "http://" + r.Host
		writeMockJSON(w, map[string]any{
			"issuer":                                issuer,
			"authorization_endpoint":                issuer + "/oauth2/authorize",
			"token_endpoint":                        issuer + "/oauth2/token",
			"jwks_uri":                              issuer + "/.well-known/jwks.json",
			"id_token_signing_alg_values_supported": []string{"EdDSA"},
		})
	})
	mux.HandleFunc("GET /.well-known/jwks.json", func(w http.ResponseWriter, _ *http.Request) {
		writeMockJSON(w, map[string]any{
			"keys": []map[string]any{{
				"kty": "OKP",
				"crv": "Ed25519",
				"alg": "EdDSA",
				"use": "sig",
				"kid": "dadg-test-1",
				"x":   base64.RawURLEncoding.EncodeToString(pub),
			}},
		})
	})
	mux.HandleFunc("GET /oauth2/authorize", func(w http.ResponseWriter, r *http.Request) {
		q := r.URL.Query()
		if q.Get("client_id") != mockDADGClientID || q.Get("redirect_uri") != mockDADGCallback ||
			q.Get("response_type") != "code" || q.Get("scope") != "openid" ||
			q.Get("code_challenge_method") != "S256" || q.Get("code_challenge") == "" ||
			q.Get("state") == "" || q.Get("nonce") == "" {
			http.Error(w, "invalid authorize request", http.StatusBadRequest)
			return
		}
		code := "dadg-code-" + rand.Text()
		mu.Lock()
		codes[code] = dadgAuthCode{
			nonce:     q.Get("nonce"),
			challenge: q.Get("code_challenge"),
			subject:   opts.subject,
			acr:       opts.acr,
			reauth:    q.Get("prompt") == "login",
		}
		mu.Unlock()
		target, _ := url.Parse(mockDADGCallback)
		params := url.Values{
			"code":  {code},
			"state": {q.Get("state")},
			"iss":   {"http://" + r.Host},
		}
		target.RawQuery = params.Encode()
		http.Redirect(w, r, target.String(), http.StatusFound)
	})
	mux.HandleFunc("POST /oauth2/token", func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseForm(); err != nil {
			http.Error(w, "bad form", http.StatusBadRequest)
			return
		}
		if r.Header.Get("Authorization") != "" {
			http.Error(w, "unexpected client auth header", http.StatusBadRequest)
			return
		}
		code := r.FormValue("code")
		mu.Lock()
		entry, ok := codes[code]
		delete(codes, code)
		mu.Unlock()
		if !ok || r.FormValue("client_id") != mockDADGClientID || r.FormValue("redirect_uri") != mockDADGCallback {
			http.Error(w, "invalid code", http.StatusBadRequest)
			return
		}
		sum := sha256.Sum256([]byte(r.FormValue("code_verifier")))
		if base64.RawURLEncoding.EncodeToString(sum[:]) != entry.challenge {
			http.Error(w, "pkce mismatch", http.StatusBadRequest)
			return
		}
		now := time.Now().Unix()
		issuedAuthTime := now
		if opts.authTime != 0 && !entry.reauth {
			issuedAuthTime = opts.authTime
		}
		claims := map[string]any{
			"iss":       "http://" + r.Host,
			"aud":       []string{mockDADGClientID},
			"sub":       entry.subject,
			"nonce":     entry.nonce,
			"acr":       entry.acr,
			"iat":       now,
			"exp":       now + 300,
			"auth_time": issuedAuthTime,
		}
		if opts.linkID != "" && opts.linkGeneration > 0 {
			claims["link_id"] = opts.linkID
			claims["link_generation"] = opts.linkGeneration
		}
		header, _ := json.Marshal(map[string]any{"alg": "EdDSA", "typ": "JWT", "kid": "dadg-test-1"})
		payload, _ := json.Marshal(claims)
		signingInput := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
		sig := ed25519.Sign(priv, []byte(signingInput))
		token := signingInput + "." + base64.RawURLEncoding.EncodeToString(sig)
		writeMockJSON(w, map[string]any{
			"access_token": "unused",
			"token_type":   "Bearer",
			"id_token":     token,
		})
	})

	server := httptest.NewServer(mux)
	t.Cleanup(server.Close)
	return &dadgMock{server: server, priv: priv}
}

func TestDADGIDLoginAndSessionPersistence(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_driver_1", "urn:dadg:acr:passkey-uv")
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "garage.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	authService := auth.New(db, auth.Config{
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	// 1. Unauthenticated session advertises dadgId auth mode.
	before := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", nil), http.StatusOK)
	if before.Authenticated || !before.AuthModes.DADGID {
		t.Fatalf("expected unauthenticated session with dadgId=true, got %+v", before)
	}

	// 2. Start DADG ID login -> follow mock authorize -> callback.
	start := request(api, "GET", "/api/v1/auth/dadg/login", "", nil)
	requireStatus(t, start, http.StatusFound)
	cookie := sessionCookie(t, start)

	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	authResp, err := noRedirect.Get(start.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	authResp.Body.Close()
	if authResp.StatusCode != http.StatusFound {
		t.Fatalf("mock authorize returned %d", authResp.StatusCode)
	}
	callbackURL, err := url.Parse(authResp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	finish := request(api, "GET", callbackURL.RequestURI(), "", cookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/" {
		t.Fatalf("expected redirect to /, got %q", got)
	}
	loggedCookie := sessionCookie(t, finish)

	// 3. Session is now authenticated with a default car and no Telegram ID.
	after := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loggedCookie), http.StatusOK)
	if !after.Authenticated || after.User == nil || after.User.ID <= 0 || len(after.Cars) != 1 {
		t.Fatalf("expected authenticated DADG ID user with default car, got %+v", after)
	}
	firstUserID := after.User.ID

	// 3b. DADG ID owner can authorize and open their own car, and deletion guard does not treat them as unclaimed legacy.
	requireStatus(t, request(api, "GET", fmt.Sprintf("/api/v1/cars/%d", after.Cars[0].ID), "", loggedCookie), http.StatusOK)
	if err := db.RequireClaimedLegacyGarage(t.Context()); err != nil {
		t.Fatalf("RequireClaimedLegacyGarage failed with DADG ID user: %v", err)
	}

	// 4. Replaying the same callback fails.
	replay := request(api, "GET", callbackURL.RequestURI(), "", cookie)
	requireStatus(t, replay, http.StatusFound)
	if got := replay.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected replay redirect to /?auth=invalid_login, got %q", got)
	}

	// 5. Signing in again with the same (iss, sub) reuses the same user account.
	start2 := request(api, "GET", "/api/v1/auth/dadg/login", "", nil)
	requireStatus(t, start2, http.StatusFound)
	cookie2 := sessionCookie(t, start2)
	authResp2, err := noRedirect.Get(start2.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	authResp2.Body.Close()
	cb2, _ := url.Parse(authResp2.Header.Get("Location"))
	finish2 := request(api, "GET", cb2.RequestURI(), "", cookie2)
	requireStatus(t, finish2, http.StatusFound)
	if got := finish2.Header().Get("Location"); got != "/" {
		t.Fatalf("expected second login redirect to /, got %q", got)
	}
	after2 := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", sessionCookie(t, finish2)), http.StatusOK)
	if after2.User == nil || after2.User.ID != firstUserID {
		t.Fatalf("expected same user ID %d, got %+v", firstUserID, after2.User)
	}
}

func openDADGTestDB(t *testing.T) *store.Store {
	t.Helper()
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "garage.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	return db
}

func flowCookieOr(t *testing.T, w *httptest.ResponseRecorder, fallback *http.Cookie) *http.Cookie {
	t.Helper()
	if len(w.Result().Cookies()) == 0 && fallback != nil {
		return fallback
	}
	return sessionCookie(t, w)
}

func beginDADGLoginFlow(t *testing.T, api http.Handler, path string, cookie *http.Cookie) (*url.URL, *http.Cookie) {
	t.Helper()
	start := request(api, "GET", path, "", cookie)
	requireStatus(t, start, http.StatusFound)
	return followDADGAuthorize(t, start.Header().Get("Location")), flowCookieOr(t, start, cookie)
}

func beginDADGLinkFlow(t *testing.T, api http.Handler, returnTo string, cookie *http.Cookie) (*url.URL, *http.Cookie) {
	t.Helper()
	body := fmt.Sprintf(`{"returnTo":%q}`, returnTo)
	start := request(api, "POST", "/api/v1/auth/dadg/link", body, cookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	if result.URL == "" {
		t.Fatal("expected non-empty authorize URL")
	}
	return followDADGAuthorize(t, result.URL), flowCookieOr(t, start, cookie)
}

func followDADGAuthorize(t *testing.T, authorizeURL string) *url.URL {
	t.Helper()
	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	authResp, err := noRedirect.Get(authorizeURL)
	if err != nil {
		t.Fatal(err)
	}
	authResp.Body.Close()
	if authResp.StatusCode != http.StatusFound {
		t.Fatalf("mock authorize returned %d", authResp.StatusCode)
	}
	callbackURL, err := url.Parse(authResp.Header.Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	return callbackURL
}

func devLoginAs(t *testing.T, api http.Handler, telegramID int64) *http.Cookie {
	t.Helper()
	body := fmt.Sprintf(`{"telegramId":%d,"displayName":"User %d"}`, telegramID, telegramID)
	w := request(api, "POST", "/api/v1/auth/dev-login", body, nil)
	session := response[auth.Session](t, w, http.StatusOK)
	if !session.Authenticated || session.User == nil || session.User.TelegramID != telegramID {
		t.Fatalf("unexpected login response: %+v", session)
	}
	return sessionCookie(t, w)
}

func TestDADGIDLinkExistingUserOnGatedDeployment(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_link_1", "urn:dadg:acr:passkey-uv")
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		Access:          access.NewGate(db, access.Config{}),
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	loginCookie := devLoginAs(t, api, 777001)
	before := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loginCookie), http.StatusOK)
	if before.DADGLinked {
		t.Fatalf("expected dadgLinked=false before link, got %+v", before)
	}
	userID := before.User.ID

	callbackURL, flowCookie := beginDADGLinkFlow(t, api, "/app", loginCookie)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected link redirect to /app?auth=dadg_linked, got %q", got)
	}
	afterLink := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loginCookie), http.StatusOK)
	if !afterLink.Authenticated || afterLink.User == nil || afterLink.User.ID != userID || !afterLink.DADGLinked {
		t.Fatalf("expected same authenticated user with dadgLinked=true, got %+v", afterLink)
	}

	// Logout, then sign in with the linked DADG ID on the same gated deployment.
	logout := request(api, "POST", "/api/v1/auth/logout", "", loginCookie)
	requireStatus(t, logout, http.StatusNoContent)

	callbackURL2, flowCookie2 := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login", nil)
	finish2 := request(api, "GET", callbackURL2.RequestURI(), "", flowCookie2)
	requireStatus(t, finish2, http.StatusFound)
	if got := finish2.Header().Get("Location"); got != "/" {
		t.Fatalf("expected DADG login redirect to /, got %q", got)
	}
	relogin := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", sessionCookie(t, finish2)), http.StatusOK)
	if !relogin.Authenticated || relogin.User == nil || relogin.User.ID != userID {
		t.Fatalf("expected DADG sign-in to reuse user %d, got %+v", userID, relogin)
	}
}

func TestDADGIDUnlinkedLoginOnGatedDeploymentRequiresAccess(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_gated_unlinked", "urn:dadg:acr:passkey-uv")
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		Access:          access.NewGate(db, access.Config{}),
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login", nil)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/?auth=access_required" {
		t.Fatalf("expected access_required redirect, got %q", got)
	}
}

func TestDADGIDLinkTakenByAnotherAccount(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_taken", "urn:dadg:acr:passkey-uv")
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		Access:          access.NewGate(db, access.Config{}),
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	firstCookie := devLoginAs(t, api, 777101)
	callbackURL, flowCookie := beginDADGLinkFlow(t, api, "/app", firstCookie)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected first link redirect to /app?auth=dadg_linked, got %q", got)
	}

	secondCookie := devLoginAs(t, api, 777102)
	callbackURL2, flowCookie2 := beginDADGLinkFlow(t, api, "/app", secondCookie)
	finish2 := request(api, "GET", callbackURL2.RequestURI(), "", flowCookie2)
	requireStatus(t, finish2, http.StatusFound)
	if got := finish2.Header().Get("Location"); got != "/app?auth=dadg_taken" {
		t.Fatalf("expected dadg_taken redirect to /app, got %q", got)
	}
}

func TestDADGIDReturnToHandling(t *testing.T) {
	t.Run("success uses return_to", func(t *testing.T) {
		provider := mockDADGID(t, "sub_dadg_return_to", "urn:dadg:acr:passkey-uv")
		db := openDADGTestDB(t)
		authService := auth.New(db, auth.Config{
			DADGIssuer:      provider.URL,
			DADGClientID:    mockDADGClientID,
			DADGRedirectURL: mockDADGCallback,
		})
		t.Cleanup(authService.Close)
		api := httpapi.New(db, authService, httpapi.Config{})

		callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login?return_to=/app", nil)
		finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
		requireStatus(t, finish, http.StatusFound)
		if got := finish.Header().Get("Location"); got != "/app" {
			t.Fatalf("expected redirect to /app, got %q", got)
		}
	})

	t.Run("error uses return_to", func(t *testing.T) {
		provider := mockDADGID(t, "sub_dadg_return_to_err", "urn:dadg:acr:email-otp")
		db := openDADGTestDB(t)
		authService := auth.New(db, auth.Config{
			DADGIssuer:         provider.URL,
			DADGClientID:       mockDADGClientID,
			DADGRedirectURL:    mockDADGCallback,
			DADGRequirePasskey: true,
		})
		t.Cleanup(authService.Close)
		api := httpapi.New(db, authService, httpapi.Config{})

		callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login?return_to=/app", nil)
		finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
		requireStatus(t, finish, http.StatusFound)
		if got := finish.Header().Get("Location"); got != "/app?auth=invalid_login" {
			t.Fatalf("expected error redirect to /app, got %q", got)
		}
	})

	t.Run("unsafe return_to falls back to root", func(t *testing.T) {
		provider := mockDADGID(t, "sub_dadg_unsafe_return", "urn:dadg:acr:passkey-uv")
		db := openDADGTestDB(t)
		authService := auth.New(db, auth.Config{
			DADGIssuer:      provider.URL,
			DADGClientID:    mockDADGClientID,
			DADGRedirectURL: mockDADGCallback,
		})
		t.Cleanup(authService.Close)
		api := httpapi.New(db, authService, httpapi.Config{})

		callbackURL, flowCookie := beginDADGLoginFlow(t, api,
			"/api/v1/auth/dadg/login?return_to="+url.QueryEscape("https://evil.example/app"), nil)
		finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
		requireStatus(t, finish, http.StatusFound)
		if got := finish.Header().Get("Location"); got != "/" {
			t.Fatalf("expected unsafe return_to fallback to /, got %q", got)
		}
	})

	t.Run("app entry path default", func(t *testing.T) {
		provider := mockDADGID(t, "sub_dadg_app_entry", "urn:dadg:acr:passkey-uv")
		db := openDADGTestDB(t)
		authService := auth.New(db, auth.Config{
			AppEntryPath:    "/app",
			DADGIssuer:      provider.URL,
			DADGClientID:    mockDADGClientID,
			DADGRedirectURL: mockDADGCallback,
		})
		t.Cleanup(authService.Close)
		api := httpapi.New(db, authService, httpapi.Config{})

		callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login", nil)
		finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
		requireStatus(t, finish, http.StatusFound)
		if got := finish.Header().Get("Location"); got != "/app" {
			t.Fatalf("expected APP_ENTRY_PATH redirect to /app, got %q", got)
		}
	})

	for _, raw := range []string{"/app/../admin", "/app//evil"} {
		t.Run("canonical return_to rejects "+raw, func(t *testing.T) {
			provider := mockDADGID(t, "sub_dadg_noncanonical", "urn:dadg:acr:passkey-uv")
			db := openDADGTestDB(t)
			authService := auth.New(db, auth.Config{
				DADGIssuer:      provider.URL,
				DADGClientID:    mockDADGClientID,
				DADGRedirectURL: mockDADGCallback,
			})
			t.Cleanup(authService.Close)
			api := httpapi.New(db, authService, httpapi.Config{})

			callbackURL, flowCookie := beginDADGLoginFlow(t, api,
				"/api/v1/auth/dadg/login?return_to="+url.QueryEscape(raw), nil)
			finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
			requireStatus(t, finish, http.StatusFound)
			if got := finish.Header().Get("Location"); got != "/" {
				t.Fatalf("expected non-canonical return_to %q to fall back to /, got %q", raw, got)
			}
		})
	}
}

func TestDADGIDLinkEndpointSecurity(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_link_endpoint", "urn:dadg:acr:passkey-uv")
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	// Unauthenticated callers are rejected.
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, nil),
		http.StatusUnauthorized, "unauthorized", "")

	// A stale Check-in session requires re-authentication.
	cookie := devLoginAs(t, api, 777201)
	ctx, err := authService.Sessions.Load(t.Context(), cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	authService.Sessions.Put(ctx, "auth.freshAt", time.Now().Add(-16*time.Minute).Unix())
	if _, _, err := authService.Sessions.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, cookie),
		http.StatusForbidden, "reauth_required", "")

	// Fresh session returns the authorize URL and the callback reports success.
	freshCookie := devLoginAs(t, api, 777202)
	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, freshCookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	if result.URL == "" {
		t.Fatal("expected authorize URL")
	}
	flowCookie := sessionCookie(t, start)
	callbackURL := followDADGAuthorize(t, result.URL)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected /app?auth=dadg_linked, got %q", got)
	}
}

func TestDADGIDInterleavedLoginAndLinkTransactions(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_interleaved", "urn:dadg:acr:passkey-uv")
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777301)
	loginCallback, loginCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login?return_to=/app/login", cookie)
	linkCallback, linkCookie := beginDADGLinkFlow(t, api, "/app/link", loginCookie)

	// An unknown/replayed callback must fail with the default path and must not
	// consume either pending transaction or its metadata.
	invalid := request(api, "GET", "/api/v1/auth/dadg/callback?state=unknown&code=unknown", "", linkCookie)
	requireStatus(t, invalid, http.StatusFound)
	if got := invalid.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected invalid callback to use default path, got %q", got)
	}

	// The link transaction finishes as a link.
	finishLink := request(api, "GET", linkCallback.RequestURI(), "", linkCookie)
	requireStatus(t, finishLink, http.StatusFound)
	if got := finishLink.Header().Get("Location"); got != "/app/link?auth=dadg_linked" {
		t.Fatalf("expected link callback to report dadg_linked, got %q", got)
	}
	afterLink := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", linkCookie), http.StatusOK)
	if !afterLink.Authenticated || !afterLink.DADGLinked || afterLink.User == nil || afterLink.User.TelegramID != 777301 {
		t.Fatalf("expected original account linked after link callback, got %+v", afterLink)
	}

	// The interleaved login transaction is still intact and finishes as a login.
	finishLogin := request(api, "GET", loginCallback.RequestURI(), "", linkCookie)
	requireStatus(t, finishLogin, http.StatusFound)
	if got := finishLogin.Header().Get("Location"); got != "/app/login" {
		t.Fatalf("expected login callback to redirect without link notice, got %q", got)
	}
}

func TestDADGIDOldAuthTimeDoesNotSatisfyFreshLogin(t *testing.T) {
	provider := mockDADGIDWithAuthTime(t, "sub_dadg_old_auth", "urn:dadg:acr:passkey-uv",
		time.Now().Add(-24*time.Hour).Unix())
	db := openDADGTestDB(t)
	owner, err := db.EnsureUserWithDefaultCar(t.Context(), ownerID, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.LinkDADGIdentity(t.Context(), owner.ID, provider.URL, "sub_dadg_old_auth"); err != nil {
		t.Fatal(err)
	}
	authService := auth.New(db, auth.Config{
		OwnerTelegramID: ownerID,
		DADGIssuer:      provider.URL,
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login", nil)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	loggedCookie := sessionCookie(t, finish)
	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loggedCookie), http.StatusOK)
	if !session.Authenticated {
		t.Fatal("expected DADG login to authenticate")
	}
	if session.User.ID != owner.ID {
		t.Fatal("expected to return to the linked owner account")
	}
	requireErrorCode(t, request(api, "GET", adminPath+"/summary", "", loggedCookie),
		http.StatusForbidden, "reauth_required", "")
	requireErrorCode(t, request(api, "POST", "/api/v1/settings/mcp-tokens", "{}", loggedCookie),
		http.StatusForbidden, "reauth_required", "")
	start := request(api, "GET", "/api/v1/auth/dadg/login?reauth=1&return_to=/admin/ops", "", loggedCookie)
	requireStatus(t, start, http.StatusFound)
	location, err := url.Parse(start.Header().Get("Location"))
	if err != nil || location.Query().Get("prompt") != "login" {
		t.Fatal("admin reauthentication must request fresh sign-in")
	}
	callback := followDADGAuthorize(t, location.String())
	finish = request(api, "GET", callback.RequestURI(), "", flowCookieOr(t, start, loggedCookie))
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/admin/ops" {
		t.Fatalf("unexpected return path %q", got)
	}
	confirmed := sessionCookie(t, finish)
	requireStatus(t, request(api, "GET", adminPath+"/summary", "", confirmed), http.StatusOK)
	requireStatus(t, request(api, "GET", carsPath, "", confirmed), http.StatusOK)
	requireStatus(t, request(api, "GET", carsPath, "", loggedCookie), http.StatusUnauthorized)
}

func TestDADGIDLoginSyncsLinkMetadata(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{
		subject:        "sub_login_link_meta",
		acr:            "urn:dadg:acr:passkey-uv",
		linkID:         "link_login_meta",
		linkGeneration: 4,
	})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	callbackURL, flowCookie := beginDADGLoginFlow(t, api, "/api/v1/auth/dadg/login", nil)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	linkID, generation, err := db.DADGIdentityLink(t.Context(), mock.URL(), "sub_login_link_meta")
	if err != nil {
		t.Fatal(err)
	}
	if linkID != "link_login_meta" || generation != 4 {
		t.Fatalf("stored link metadata = (%q, %d)", linkID, generation)
	}
}

func TestDADGIDRequirePasskeyRejectsEmailOTP(t *testing.T) {
	provider := mockDADGID(t, "sub_dadg_email", "urn:dadg:acr:email-otp")
	db, err := store.Open(t.Context(), filepath.Join(t.TempDir(), "garage.db"))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Migrate(t.Context()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	authService := auth.New(db, auth.Config{
		DADGIssuer:         provider.URL,
		DADGClientID:       mockDADGClientID,
		DADGRedirectURL:    mockDADGCallback,
		DADGRequirePasskey: true,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	start := request(api, "GET", "/api/v1/auth/dadg/login", "", nil)
	requireStatus(t, start, http.StatusFound)
	cookie := sessionCookie(t, start)

	noRedirect := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	authResp, err := noRedirect.Get(start.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	authResp.Body.Close()
	cb, _ := url.Parse(authResp.Header.Get("Location"))
	finish := request(api, "GET", cb.RequestURI(), "", cookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected invalid_login when passkey required, got %q", got)
	}
}

func testDADGClientPrivateKey(t *testing.T) (ed25519.PublicKey, string) {
	t.Helper()
	pub, priv, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	jwk := jose.JSONWebKey{Key: priv, KeyID: "checkin-test-1", Algorithm: "EdDSA", Use: "sig"}
	raw, err := json.Marshal(jwk)
	if err != nil {
		t.Fatal(err)
	}
	return pub, string(raw)
}

func splitDADGLinkConfirmURL(t *testing.T, location string) (string, string) {
	t.Helper()
	parsed, err := url.Parse(location)
	if err != nil {
		t.Fatalf("parse link confirm URL: %v", err)
	}
	if parsed.Path != "/oauth2/link" {
		t.Fatalf("expected /oauth2/link link confirm path, got %q", location)
	}
	if !strings.HasPrefix(parsed.Fragment, "proof=") {
		t.Fatalf("expected /oauth2/link#proof= fragment, got %q", location)
	}
	return parsed.Scheme + "://" + parsed.Host, strings.TrimPrefix(parsed.Fragment, "proof=")
}

var dadgIdentifierPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)

func verifyLocalLinkProof(t *testing.T, token string, pub ed25519.PublicKey, issuer, subject string) map[string]any {
	t.Helper()
	jws, err := jose.ParseSignedCompact(token, []jose.SignatureAlgorithm{jose.EdDSA})
	if err != nil || len(jws.Signatures) != 1 {
		t.Fatalf("parse local proof: %v", err)
	}
	payload, err := jws.Verify(pub)
	if err != nil {
		t.Fatalf("verify local proof signature: %v", err)
	}
	var claims map[string]any
	if err := json.Unmarshal(payload, &claims); err != nil {
		t.Fatal(err)
	}
	now := time.Now().Unix()
	if claims["iss"] != mockDADGClientID || claims["sub"] != mockDADGClientID {
		t.Fatalf("unexpected iss/sub in local proof: %v", claims)
	}
	aud, ok := claims["aud"].([]any)
	expectedAud := issuer + "/api/v1/apps/link-confirm"
	if !ok || len(aud) != 1 || aud[0] != expectedAud {
		t.Fatalf("unexpected aud %v, want [%s]", claims["aud"], expectedAud)
	}
	jti, _ := claims["jti"].(string)
	if !dadgIdentifierPattern.MatchString(jti) || len(jti) != 32 {
		t.Fatalf("invalid jti %q", jti)
	}
	exp, _ := claims["exp"].(float64)
	iat, _ := claims["iat"].(float64)
	if int64(exp) <= now || int64(exp) > now+120 || int64(iat) > now || int64(exp)-int64(iat) > 120 {
		t.Fatalf("invalid iat/exp in local proof: iat=%v exp=%v now=%d", claims["iat"], claims["exp"], now)
	}
	if claims["dadg_sub"] != subject {
		t.Fatalf("dadg_sub = %v, want %q", claims["dadg_sub"], subject)
	}
	authTime, _ := claims["local_auth_time"].(float64)
	if authTime <= 0 || int64(authTime) > now || int64(authTime) <= now-300 {
		t.Fatalf("invalid local_auth_time %v (now=%d)", claims["local_auth_time"], now)
	}
	if claims["link_callback"] != mockDADGCallback {
		t.Fatalf("link_callback = %v, want %q", claims["link_callback"], mockDADGCallback)
	}
	linkState, _ := claims["link_state"].(string)
	if !dadgIdentifierPattern.MatchString(linkState) || len(linkState) != 32 {
		t.Fatalf("invalid link_state %q", linkState)
	}
	if typ, _ := jws.Signatures[0].Header.ExtraHeaders[jose.HeaderType].(string); typ != "dadg-link-confirm+jwt" {
		t.Fatalf("local proof typ = %q", typ)
	}
	return claims
}

func TestDADGIDMiniAppLinkHandoff(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_handoff_1", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	miniAppCookie := devLoginAs(t, api, 777401)
	before := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", miniAppCookie), http.StatusOK)
	if before.User == nil || before.DADGLinked {
		t.Fatalf("unexpected initial session: %+v", before)
	}
	userID := before.User.ID

	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, miniAppCookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	handoffURL, err := url.Parse(result.URL)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(result.URL, "http://checkin.example/api/v1/auth/dadg/link-handoff?token=") {
		t.Fatalf("unexpected handoff URL %q", result.URL)
	}
	token := handoffURL.Query().Get("token")
	if token == "" {
		t.Fatal("expected handoff token")
	}

	// HEAD is rejected before the single-use token is redeemed.
	head := request(api, "HEAD", handoffURL.RequestURI(), "", nil)
	requireStatus(t, head, http.StatusMethodNotAllowed)
	if got := head.Header().Get("Allow"); got != "GET, POST" {
		t.Fatalf("Allow = %q, want GET, POST", got)
	}

	// The external browser starts with no Check-in cookie at all.
	external := confirmHandoff(api, handoffURL, nil)
	requireStatus(t, external, http.StatusSeeOther)
	authorizeURL, err := url.Parse(external.Header().Get("Location"))
	if err != nil {
		t.Fatal(err)
	}
	if got := authorizeURL.Query().Get("prompt"); got != "login" {
		t.Fatalf("handoff authorize prompt = %q, want login", got)
	}
	if got := external.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if got := external.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q", got)
	}
	externalCookie := sessionCookie(t, external)
	callbackURL := followDADGAuthorize(t, external.Header().Get("Location"))
	finish := request(api, "GET", callbackURL.RequestURI(), "", externalCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected /app?auth=dadg_linked, got %q", got)
	}
	loggedInCookie := sessionCookie(t, finish)
	after := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loggedInCookie), http.StatusOK)
	if !after.Authenticated || after.User == nil || after.User.ID != userID || !after.DADGLinked {
		t.Fatalf("expected external browser signed in to user %d with DADG linked, got %+v", userID, after)
	}

	// Replaying the same handoff token is rejected.
	requireStatus(t, request(api, "GET", handoffURL.RequestURI(), "", nil), http.StatusSeeOther)
	replay := confirmHandoff(api, handoffURL, nil)
	requireStatus(t, replay, http.StatusSeeOther)
	if got := replay.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected replay redirect to /?auth=invalid_login, got %q", got)
	}

	// An expired handoff token is rejected.
	start2 := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, miniAppCookie)
	result2 := response[struct {
		URL string `json:"url"`
	}](t, start2, http.StatusOK)
	parsed2, _ := url.Parse(result2.URL)
	if _, err := db.DB.ExecContext(t.Context(), `UPDATE dadg_link_handoffs SET expires_at = ?`, time.Now().Add(-time.Minute).Unix()); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", parsed2.RequestURI(), "", nil), http.StatusSeeOther)
	expired := confirmHandoff(api, parsed2, nil)
	requireStatus(t, expired, http.StatusSeeOther)
	if got := expired.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected expired redirect to /?auth=invalid_login, got %q", got)
	}
}

// confirmHandoff submits the confirmation form as the browser that opened the link.
func confirmHandoff(api http.Handler, handoffURL *url.URL, cookie *http.Cookie, headers ...string) *httptest.ResponseRecorder {
	form := url.Values{"token": {handoffURL.Query().Get("token")}}.Encode()
	headers = append([]string{"Content-Type", "application/x-www-form-urlencoded"}, headers...)
	return request(api, "POST", handoffURL.Path, form, cookie, headers...)
}

func TestDADGIDLinkHandoffNeedsConsentForNamedAccount(t *testing.T) {
	const subject = "sub_handoff_consent"
	mock := newDADGMock(t, dadgMockOptions{subject: subject, acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass: true, DADGIssuer: mock.URL(), DADGClientID: mockDADGClientID, DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	sender := devLoginAs(t, api, 777411)
	if _, err := db.DB.ExecContext(t.Context(), `UPDATE users SET display_name = '<b>Отправитель</b>' WHERE telegram_id = 777411`); err != nil {
		t.Fatal(err)
	}
	recipient := devLoginAs(t, api, 777412)
	recipientID := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", recipient), http.StatusOK).User.ID
	link := response[struct {
		URL string `json:"url"`
	}](t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, sender), http.StatusOK)
	handoffURL, err := url.Parse(link.URL)
	if err != nil {
		t.Fatal(err)
	}

	// Opening the link, even twice, only shows which account would be linked.
	for range 2 {
		page := request(api, "GET", handoffURL.RequestURI(), "", recipient)
		requireStatus(t, page, http.StatusOK)
		body := page.Body.String()
		if !strings.Contains(body, "&lt;b&gt;Отправитель&lt;/b&gt;") || !strings.Contains(body, "777411") || strings.Contains(body, "<b>Отправитель") {
			t.Fatalf("consent page does not name the account safely:\n%s", body)
		}
		if csp := page.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "frame-ancestors 'none'") {
			t.Fatalf("Content-Security-Policy = %q", csp)
		}
		if page.Header().Get("Cache-Control") != "no-store" || page.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("consent page headers = %v", page.Header())
		}
	}
	requireStatus(t, confirmHandoff(api, handoffURL, recipient, "Sec-Fetch-Site", "cross-site"), http.StatusForbidden)
	if _, err := db.FindDADGUser(t.Context(), mock.URL(), subject); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("identity was linked without consent: %v", err)
	}
	session := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", recipient), http.StatusOK)
	if session.User == nil || session.User.ID != recipientID || session.DADGLinked {
		t.Fatalf("recipient session changed: %+v", session)
	}

	// A rejected cross-site request must not use up the link.
	confirmed := confirmHandoff(api, handoffURL, recipient, "Sec-Fetch-Site", "same-origin")
	requireStatus(t, confirmed, http.StatusSeeOther)
	if !strings.HasPrefix(confirmed.Header().Get("Location"), mock.URL()) {
		t.Fatalf("Location = %q", confirmed.Header().Get("Location"))
	}
}

func TestDADGIDMiniAppLinkHandoffRequiresFreshSession(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_handoff_fresh", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777402)
	ctx, err := authService.Sessions.Load(t.Context(), cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	authService.Sessions.Put(ctx, "auth.freshAt", time.Now().Add(-16*time.Minute).Unix())
	if _, _, err := authService.Sessions.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, cookie),
		http.StatusForbidden, "reauth_required", "")

	// A handoff requires freshness within 5 minutes, not 15.
	ctx, err = authService.Sessions.Load(t.Context(), cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	authService.Sessions.Put(ctx, "auth.freshAt", time.Now().Add(-6*time.Minute).Unix())
	if _, _, err := authService.Sessions.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, cookie),
		http.StatusForbidden, "reauth_required", "")
}

func TestDADGIDLinkHubConfirmRequiresFiveMinuteFreshness(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_hub_fresh", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	_, keyJSON := testDADGClientPrivateKey(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
		DADGPrivateKey:  keyJSON,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777403)
	ctx, err := authService.Sessions.Load(t.Context(), cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	authService.Sessions.Put(ctx, "auth.freshAt", time.Now().Add(-6*time.Minute).Unix())
	if _, _, err := authService.Sessions.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, cookie),
		http.StatusForbidden, "reauth_required", "")
}

func TestDADGIDLinkRejectsStaleLocalAuthTime(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_stale_local", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	_, keyJSON := testDADGClientPrivateKey(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
		DADGPrivateKey:  keyJSON,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777404)
	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, cookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	flowCookie := flowCookieOr(t, start, cookie)
	if _, err := db.DB.ExecContext(t.Context(),
		`UPDATE dadg_oidc_transactions SET local_auth_time = ?`,
		time.Now().Add(-301*time.Second).Unix()); err != nil {
		t.Fatal(err)
	}
	callbackURL := followDADGAuthorize(t, result.URL)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=invalid_login" {
		t.Fatalf("expected /app?auth=invalid_login, got %q", got)
	}
}

func TestDADGIDLinkHandoffFailsClosedWithoutValidRedirectOrigin(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_bad_origin", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: "not-a-valid-url",
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777405)
	requireErrorCode(t, request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, cookie),
		http.StatusServiceUnavailable, "dadg_unavailable", "")
}

func TestDADGIDLinkHandoffInvalidatedByLogoutAll(t *testing.T) {
	mock := newDADGMock(t, dadgMockOptions{subject: "sub_handoff_epoch", acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, 777406)
	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, cookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	handoffURL, err := url.Parse(result.URL)
	if err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", "/api/v1/auth/logout-all", "", cookie), http.StatusNoContent)
	requireStatus(t, request(api, "GET", handoffURL.RequestURI(), "", nil), http.StatusSeeOther)
	expired := confirmHandoff(api, handoffURL, nil)
	requireStatus(t, expired, http.StatusSeeOther)
	if got := expired.Header().Get("Location"); got != "/?auth=invalid_login" {
		t.Fatalf("expected /?auth=invalid_login, got %q", got)
	}
}

type twoWayLinkFixture struct {
	api       http.Handler
	mock      *dadgMock
	db        *store.Store
	cookie    *http.Cookie
	userID    int64
	subject   string
	linkState string
	clientPub ed25519.PublicKey
}

func startDADGTwoWayLinkFixture(t *testing.T, subject string, telegramID int64) *twoWayLinkFixture {
	t.Helper()
	mock := newDADGMock(t, dadgMockOptions{subject: subject, acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	clientPub, keyJSON := testDADGClientPrivateKey(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
		DADGPrivateKey:  keyJSON,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	cookie := devLoginAs(t, api, telegramID)
	before := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", cookie), http.StatusOK)
	if before.User == nil {
		t.Fatalf("expected logged in user, got %+v", before)
	}
	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, cookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	authorizeURL, err := url.Parse(result.URL)
	if err != nil {
		t.Fatal(err)
	}
	if got := authorizeURL.Query().Get("prompt"); got != "login" {
		t.Fatalf("hub-confirmed link authorize prompt = %q, want login", got)
	}
	flowCookie := flowCookieOr(t, start, cookie)
	callbackURL := followDADGAuthorize(t, result.URL)
	finish := request(api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	if got := finish.Header().Get("Referrer-Policy"); got != "no-referrer" {
		t.Fatalf("Referrer-Policy = %q", got)
	}
	issuer, proof := splitDADGLinkConfirmURL(t, finish.Header().Get("Location"))
	if issuer != mock.URL() {
		t.Fatalf("link confirm issuer = %q, want %q", issuer, mock.URL())
	}
	claims := verifyLocalLinkProof(t, proof, clientPub, mock.URL(), subject)
	linkState, _ := claims["link_state"].(string)
	return &twoWayLinkFixture{
		api: api, mock: mock, db: db, cookie: flowCookie, userID: int64(before.User.ID),
		subject: subject, linkState: linkState, clientPub: clientPub,
	}
}

func (f *twoWayLinkFixture) callbackRequest(proof, state, linkID string, generation int64) *httptest.ResponseRecorder {
	q := url.Values{
		"link_id":         {linkID},
		"link_generation": {fmt.Sprintf("%d", generation)},
		"state":           {state},
		"link_proof":      {proof},
	}
	return request(f.api, "GET", mockDADGCallback+"?"+q.Encode(), "", f.cookie)
}

func TestDADGIDTwoWayLinkConfirm(t *testing.T) {
	const subject = "sub_two_way_1"
	f := startDADGTwoWayLinkFixture(t, subject, 777501)
	const linkID = "link_abc123"
	proof := f.mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
		"iss":             f.mock.URL(),
		"aud":             mockDADGClientID,
		"sub":             subject,
		"link_id":         linkID,
		"link_generation": 3,
		"state":           f.linkState,
		"iat":             time.Now().Unix(),
		"exp":             time.Now().Unix() + 120,
		"jti":             "0123456789abcdef0123456789abcdef",
	})
	finish := f.callbackRequest(proof, f.linkState, linkID, 3)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected /app?auth=dadg_linked, got %q", got)
	}
	persistedID, persistedGen, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject)
	if err != nil {
		t.Fatal(err)
	}
	if persistedID != linkID || persistedGen != 3 {
		t.Fatalf("stored link = (%q, %d), want (%q, 3)", persistedID, persistedGen, linkID)
	}
	after := response[auth.Session](t, request(f.api, "GET", "/api/v1/auth/session", "", f.cookie), http.StatusOK)
	if !after.DADGLinked || after.User == nil || int64(after.User.ID) != f.userID {
		t.Fatalf("expected linked session for user %d, got %+v", f.userID, after)
	}
}

func TestDADGIDLinkConfirmRejectsDuplicateJTI(t *testing.T) {
	const subject = "sub_dup_jti"
	const jti = "cccccccccccccccccccccccccccccccc"
	now := time.Now().Unix()
	f := startDADGTwoWayLinkFixture(t, subject, 777701)
	proof := f.mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
		"iss": f.mock.URL(), "aud": mockDADGClientID, "sub": subject,
		"link_id": "link_dup_jti_1", "link_generation": 1, "state": f.linkState,
		"iat": now, "exp": now + 120, "jti": jti,
	})
	finish := f.callbackRequest(proof, f.linkState, "link_dup_jti_1", 1)
	requireStatus(t, finish, http.StatusFound)
	if got := finish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("first link redirect = %q", got)
	}

	start := request(f.api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app"}`, f.cookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	flowCookie := flowCookieOr(t, start, f.cookie)
	callbackURL := followDADGAuthorize(t, result.URL)
	secondFinish := request(f.api, "GET", callbackURL.RequestURI(), "", flowCookie)
	requireStatus(t, secondFinish, http.StatusFound)
	issuer, secondProof := splitDADGLinkConfirmURL(t, secondFinish.Header().Get("Location"))
	if issuer != f.mock.URL() {
		t.Fatalf("second link confirm issuer = %q", issuer)
	}
	claims := verifyLocalLinkProof(t, secondProof, f.clientPub, f.mock.URL(), subject)
	secondState, _ := claims["link_state"].(string)
	proof2 := f.mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
		"iss": f.mock.URL(), "aud": mockDADGClientID, "sub": subject,
		"link_id": "link_dup_jti_2", "link_generation": 2, "state": secondState,
		"iat": now, "exp": now + 120, "jti": jti,
	})
	replay := request(f.api, "GET", mockDADGCallback+"?"+url.Values{
		"link_id":         {"link_dup_jti_2"},
		"link_generation": {"2"},
		"state":           {secondState},
		"link_proof":      {proof2},
	}.Encode(), "", f.cookie)
	requireStatus(t, replay, http.StatusFound)
	if got := replay.Header().Get("Location"); got != "/app?auth=invalid_login" {
		t.Fatalf("duplicate jti redirect = %q", got)
	}
	linkID, gen, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject)
	if err != nil {
		t.Fatal(err)
	}
	if linkID != "link_dup_jti_1" || gen != 1 {
		t.Fatalf("duplicate jti changed link metadata to (%q, %d)", linkID, gen)
	}
}

func TestDADGIDLinkConfirmProofValidation(t *testing.T) {
	const subject = "sub_two_way_neg"
	const linkID = "link_neg_1"

	run := func(t *testing.T, mutation func(state string, claims map[string]any) (string, string), useNoCookie bool, expectLocation string) (*twoWayLinkFixture, *httptest.ResponseRecorder) {
		t.Helper()
		f := startDADGTwoWayLinkFixture(t, subject, 777502)
		typ, state := mutation(f.linkState, map[string]any{})
		now := time.Now().Unix()
		proof := f.mock.signLinkProof(t, typ, map[string]any{
			"iss":             f.mock.URL(),
			"aud":             mockDADGClientID,
			"sub":             subject,
			"link_id":         linkID,
			"link_generation": 1,
			"state":           state,
			"iat":             now,
			"exp":             now + 120,
			"jti":             "fedcba9876543210fedcba9876543210",
		})
		q := url.Values{
			"link_id":         {linkID},
			"link_generation": {"1"},
			"state":           {f.linkState},
			"link_proof":      {proof},
		}
		var cookie *http.Cookie
		if !useNoCookie {
			cookie = f.cookie
		}
		resp := request(f.api, "GET", mockDADGCallback+"?"+q.Encode(), "", cookie)
		requireStatus(t, resp, http.StatusFound)
		if got := resp.Header().Get("Location"); got != expectLocation {
			t.Fatalf("Location = %q, want %q", got, expectLocation)
		}
		return f, resp
	}

	t.Run("wrong typ", func(t *testing.T) {
		f, _ := run(t, func(state string, _ map[string]any) (string, string) {
			return "JWT", state
		}, false, "/app?auth=invalid_login")
		if _, _, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("expected no linked identity, got err=%v", err)
		}
	})

	t.Run("wrong subject", func(t *testing.T) {
		f, _ := run(t, func(state string, _ map[string]any) (string, string) {
			return "dadg-link-confirm+jwt", "other_sub"
		}, false, "/app?auth=invalid_login")
		if _, _, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("expected no linked identity, got err=%v", err)
		}
	})

	t.Run("wrong state", func(t *testing.T) {
		f, _ := run(t, func(state string, _ map[string]any) (string, string) {
			return "dadg-link-confirm+jwt", "other_state"
		}, false, "/app?auth=invalid_login")
		if _, _, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("expected no linked identity, got err=%v", err)
		}
	})

	t.Run("wrong browser key does not consume confirmation", func(t *testing.T) {
		f := startDADGTwoWayLinkFixture(t, subject, 777503)
		now := time.Now().Unix()
		proof := f.mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
			"iss": f.mock.URL(), "aud": mockDADGClientID, "sub": subject,
			"link_id": linkID, "link_generation": 1, "state": f.linkState,
			"iat": now, "exp": now + 120, "jti": "0123456789abcdef0123456789abcdef",
		})
		q := url.Values{
			"link_id": {linkID}, "link_generation": {"1"},
			"state": {f.linkState}, "link_proof": {proof},
		}
		wrong := request(f.api, "GET", mockDADGCallback+"?"+q.Encode(), "", nil)
		requireStatus(t, wrong, http.StatusFound)
		if got := wrong.Header().Get("Location"); got != "/?auth=invalid_login" {
			t.Fatalf("wrong browser redirect = %q", got)
		}
		retry := request(f.api, "GET", mockDADGCallback+"?"+q.Encode(), "", f.cookie)
		requireStatus(t, retry, http.StatusFound)
		if got := retry.Header().Get("Location"); got != "/app?auth=dadg_linked" {
			t.Fatalf("retry with original browser redirect = %q", got)
		}
	})

	t.Run("expired confirmation", func(t *testing.T) {
		f := startDADGTwoWayLinkFixture(t, subject, 777504)
		if _, err := f.db.DB.ExecContext(t.Context(), `UPDATE dadg_link_confirmations SET expires_at = ?`, time.Now().Add(-time.Minute).Unix()); err != nil {
			t.Fatal(err)
		}
		now := time.Now().Unix()
		proof := f.mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
			"iss": f.mock.URL(), "aud": mockDADGClientID, "sub": subject,
			"link_id": linkID, "link_generation": 1, "state": f.linkState,
			"iat": now, "exp": now + 120, "jti": "0123456789abcdef0123456789abcdef",
		})
		resp := f.callbackRequest(proof, f.linkState, linkID, 1)
		requireStatus(t, resp, http.StatusFound)
		if got := resp.Header().Get("Location"); got != "/?auth=invalid_login" {
			t.Fatalf("expired redirect = %q", got)
		}
		if _, _, err := f.db.DADGIdentityLink(t.Context(), f.mock.URL(), subject); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("expected no linked identity, got err=%v", err)
		}
	})

}

func TestDADGIDMiniAppHandoffAndTwoWayLink(t *testing.T) {
	const subject = "sub_handoff_two_way"
	mock := newDADGMock(t, dadgMockOptions{subject: subject, acr: "urn:dadg:acr:passkey-uv"})
	db := openDADGTestDB(t)
	_, keyJSON := testDADGClientPrivateKey(t)
	authService := auth.New(db, auth.Config{
		DevBypass:       true,
		DADGIssuer:      mock.URL(),
		DADGClientID:    mockDADGClientID,
		DADGRedirectURL: mockDADGCallback,
		DADGPrivateKey:  keyJSON,
	})
	t.Cleanup(authService.Close)
	api := httpapi.New(db, authService, httpapi.Config{})

	miniAppCookie := devLoginAs(t, api, 777601)
	before := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", miniAppCookie), http.StatusOK)
	if before.User == nil {
		t.Fatalf("expected user, got %+v", before)
	}
	userID := before.User.ID

	start := request(api, "POST", "/api/v1/auth/dadg/link", `{"returnTo":"/app","handoff":true}`, miniAppCookie)
	result := response[struct {
		URL string `json:"url"`
	}](t, start, http.StatusOK)
	handoffURL, err := url.Parse(result.URL)
	if err != nil {
		t.Fatal(err)
	}

	external := confirmHandoff(api, handoffURL, nil)
	requireStatus(t, external, http.StatusSeeOther)
	externalCookie := sessionCookie(t, external)
	callbackURL := followDADGAuthorize(t, external.Header().Get("Location"))
	firstFinish := request(api, "GET", callbackURL.RequestURI(), "", externalCookie)
	requireStatus(t, firstFinish, http.StatusFound)
	issuer, proof := splitDADGLinkConfirmURL(t, firstFinish.Header().Get("Location"))
	if issuer != mock.URL() {
		t.Fatalf("issuer = %q", issuer)
	}
	claims := verifyLocalLinkProof(t, proof, mustPublicFromKeyJSON(t, keyJSON), mock.URL(), subject)
	linkState, _ := claims["link_state"].(string)

	const linkID = "link_handoff_1"
	now := time.Now().Unix()
	hubProof := mock.signLinkProof(t, "dadg-link-confirm+jwt", map[string]any{
		"iss": mock.URL(), "aud": mockDADGClientID, "sub": subject,
		"link_id": linkID, "link_generation": 2, "state": linkState,
		"iat": now, "exp": now + 120, "jti": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
	})
	q := url.Values{
		"link_id": {linkID}, "link_generation": {"2"},
		"state": {linkState}, "link_proof": {hubProof},
	}
	finalFinish := request(api, "GET", mockDADGCallback+"?"+q.Encode(), "", externalCookie)
	requireStatus(t, finalFinish, http.StatusFound)
	if got := finalFinish.Header().Get("Location"); got != "/app?auth=dadg_linked" {
		t.Fatalf("expected /app?auth=dadg_linked, got %q", got)
	}
	loggedInCookie := sessionCookie(t, finalFinish)
	after := response[auth.Session](t, request(api, "GET", "/api/v1/auth/session", "", loggedInCookie), http.StatusOK)
	if !after.Authenticated || after.User == nil || after.User.ID != userID || !after.DADGLinked {
		t.Fatalf("expected external browser signed in to user %d with DADG linked, got %+v", userID, after)
	}
	persistedID, persistedGen, err := db.DADGIdentityLink(t.Context(), mock.URL(), subject)
	if err != nil {
		t.Fatal(err)
	}
	if persistedID != linkID || persistedGen != 2 {
		t.Fatalf("stored link = (%q, %d), want (%q, 2)", persistedID, persistedGen, linkID)
	}
}

func mustPublicFromKeyJSON(t *testing.T, raw string) ed25519.PublicKey {
	t.Helper()
	var jwk jose.JSONWebKey
	if err := json.Unmarshal([]byte(raw), &jwk); err != nil {
		t.Fatal(err)
	}
	priv, ok := jwk.Key.(ed25519.PrivateKey)
	if !ok {
		t.Fatalf("unexpected key type %T", jwk.Key)
	}
	return priv.Public().(ed25519.PublicKey)
}
