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
		header, _ := json.Marshal(map[string]any{"alg": "EdDSA", "typ": "JWT", "kid": "dadg-test-1"})
		payload, _ := json.Marshal(map[string]any{
			"iss":       "http://" + r.Host,
			"aud":       []string{mockDADGClientID},
			"sub":       entry.subject,
			"nonce":     entry.nonce,
			"acr":       entry.acr,
			"iat":       now,
			"exp":       now + 300,
			"auth_time": now,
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
