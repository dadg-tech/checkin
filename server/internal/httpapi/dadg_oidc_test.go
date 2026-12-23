package httpapi_test

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/auth"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/store"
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
}

func mockDADGID(t *testing.T, subject, acr string) *httptest.Server {
	t.Helper()
	return mockDADGIDWithAuthTime(t, subject, acr, 0)
}

func mockDADGIDWithAuthTime(t *testing.T, subject, acr string, authTime int64) *httptest.Server {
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
			subject:   subject,
			acr:       acr,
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
		if authTime != 0 {
			issuedAuthTime = authTime
		}
		header, _ := json.Marshal(map[string]any{"alg": "EdDSA", "typ": "JWT", "kid": "dadg-test-1"})
		payload, _ := json.Marshal(map[string]any{
			"iss":       "http://" + r.Host,
			"aud":       []string{mockDADGClientID},
			"sub":       entry.subject,
			"nonce":     entry.nonce,
			"acr":       entry.acr,
			"iat":       now,
			"exp":       now + 300,
			"auth_time": issuedAuthTime,
		})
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
	return server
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
		time.Now().Add(-2*time.Hour).Unix())
	db := openDADGTestDB(t)
	authService := auth.New(db, auth.Config{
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
	requireErrorCode(t, request(api, "POST", "/api/v1/settings/mcp-tokens", "{}", loggedCookie),
		http.StatusForbidden, "reauth_required", "")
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
