package auth

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path"
	"slices"
	"strings"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"
)

const (
	dadgACRPasskey  = "urn:dadg:acr:passkey-uv"
	dadgACREmail    = "urn:dadg:acr:email-otp"
	dadgACRPassword = "urn:dadg:acr:password"
	dadgACRTelegram = "urn:dadg:acr:telegram"
)

var (
	ErrDADGUnavailable  = errors.New("DADG ID unavailable")
	ErrDADGInvalidLogin = errors.New("invalid DADG ID login")
)

var dadgForbiddenParams = []string{"error", "error_description", "error_uri", "response", "id_token", "access_token"}
var dadgSingleParams = []string{"code", "state", "iss", "token_type", "expires_in", "scope", "session_state"}

func (s *Service) dadgEnabled() bool {
	return s.dadgIssuer() != "" && strings.TrimSpace(s.config.DADGClientID) != "" && strings.TrimSpace(s.config.DADGRedirectURL) != ""
}

func (s *Service) dadgIssuer() string {
	return strings.TrimRight(strings.TrimSpace(s.config.DADGIssuer), "/")
}

func (s *Service) dadgHTTPClient() *http.Client {
	return &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

func (s *Service) dadgClient(ctx context.Context) (oauth2.Config, *oidc.Provider, error) {
	if !s.dadgEnabled() {
		return oauth2.Config{}, nil, ErrDADGUnavailable
	}
	issuer := s.dadgIssuer()
	s.dadgMu.Lock()
	defer s.dadgMu.Unlock()
	if s.dadgProvider == nil {
		provider, err := oidc.NewProvider(ctx, issuer)
		if err != nil {
			return oauth2.Config{}, nil, fmt.Errorf("%w: %v", ErrDADGUnavailable, err)
		}
		s.dadgProvider = provider
	}
	endpoint := s.dadgProvider.Endpoint()
	endpoint.AuthStyle = oauth2.AuthStyleInParams
	return oauth2.Config{
		ClientID:    strings.TrimSpace(s.config.DADGClientID),
		RedirectURL: strings.TrimSpace(s.config.DADGRedirectURL),
		Endpoint:    endpoint,
		Scopes:      []string{oidc.ScopeOpenID},
	}, s.dadgProvider, nil
}

// SanitizeReturnTo accepts only safe relative app paths and returns "" for
// anything else, including absolute URLs, scheme-relative paths and backslashes.
func SanitizeReturnTo(raw string) string {
	raw = strings.TrimSpace(raw)
	if raw == "" || raw[0] != '/' || (len(raw) > 1 && (raw[1] == '/' || raw[1] == '\\')) || strings.ContainsAny(raw, "\\?#") {
		return ""
	}
	for _, r := range raw {
		if r < 0x20 || r == 0x7f {
			return ""
		}
	}
	parsed, err := url.Parse(raw)
	if err != nil || parsed.Scheme != "" || parsed.Host != "" || parsed.User != nil {
		return ""
	}
	if path.Clean(raw) != raw {
		return ""
	}
	if raw == "/" || raw == "/app" || strings.HasPrefix(raw, "/app/") {
		return raw
	}
	return ""
}

func (s *Service) returnToOrDefault(raw string) string {
	if safe := SanitizeReturnTo(raw); safe != "" {
		return safe
	}
	if safe := SanitizeReturnTo(s.config.AppEntryPath); safe != "" {
		return safe
	}
	return "/"
}

func (s *Service) defaultReturnTo() string {
	return s.returnToOrDefault("")
}

func (s *Service) StartDADG(ctx context.Context, returnTo, launchQuery string, forceLogin bool) (string, error) {
	target := s.returnToOrDefault(returnTo)
	if launchQuery != "" {
		target += "?" + launchQuery
	}
	return s.startDADGAuth(ctx, "login", 0, target, forceLogin, 0, 0)
}

// StartDADGLink starts a dual-proof link flow for the authenticated account.
func (s *Service) StartDADGLink(ctx context.Context, returnTo string) (string, error) {
	userID := s.UserID(ctx)
	if userID <= 0 {
		return "", ErrDADGInvalidLogin
	}
	return s.startDADGAuth(ctx, "link", int64(userID), s.returnToOrDefault(returnTo),
		s.dadgPrivateKeyConfigured(), s.localAuthTime(ctx), s.Sessions.GetInt64(ctx, "auth.epoch"))
}

func (s *Service) startDADGAuth(ctx context.Context, intent string, linkUserID int64, returnTo string, forceLogin bool, localAuthTime, sessionEpoch int64) (string, error) {
	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.dadgHTTPClient()), 12*time.Second)
	defer cancel()
	client, _, err := s.dadgClient(ctx)
	if err != nil {
		return "", err
	}
	now := time.Now()
	browserKey := s.Sessions.GetString(ctx, "dadg.browser")
	if browserKey == "" {
		browserKey = rand.Text()
		s.Sessions.Put(ctx, "dadg.browser", browserKey)
	}
	state, nonce, verifier := rand.Text(), rand.Text(), oauth2.GenerateVerifier()
	startedAt := now.Unix()
	expiresAt := now.Add(10 * time.Minute).Unix()

	if _, err := s.garage.Database().ExecContext(ctx, "DELETE FROM dadg_oidc_transactions WHERE expires_at <= ?", startedAt); err != nil {
		return "", err
	}
	if _, err := s.garage.Database().ExecContext(ctx, `
		INSERT INTO dadg_oidc_transactions
			(state, browser_key, nonce, verifier, started_at, expires_at, intent, link_user_id, return_to, local_auth_time, session_epoch)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		state, browserKey, nonce, verifier, startedAt, expiresAt, intent, linkUserID, returnTo, localAuthTime, sessionEpoch); err != nil {
		return "", err
	}

	opts := []oauth2.AuthCodeOption{
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(verifier),
	}
	if s.config.DADGRequirePasskey {
		opts = append(opts, oauth2.SetAuthURLParam("acr_values", dadgACRPasskey))
	}
	if intent == "link_handoff" || (intent == "link" && s.dadgPrivateKeyConfigured()) {
		forceLogin = true
	}
	if forceLogin {
		opts = append(opts, oauth2.SetAuthURLParam("prompt", "login"))
	}
	return client.AuthCodeURL(state, opts...), nil
}

// DADGResult describes the outcome of a consumed DADG OIDC transaction.
type DADGResult struct {
	ReturnTo       string
	Linked         bool
	LinkConfirmURL string
}

func (s *Service) FinishDADG(ctx context.Context, query url.Values) (DADGResult, error) {
	invalid := DADGResult{ReturnTo: s.defaultReturnTo()}
	if !s.dadgEnabled() {
		return invalid, ErrDADGUnavailable
	}
	for _, forbidden := range dadgForbiddenParams {
		if query.Has(forbidden) {
			return invalid, ErrDADGInvalidLogin
		}
	}
	for _, name := range dadgSingleParams {
		if len(query[name]) > 1 {
			return invalid, ErrDADGInvalidLogin
		}
	}
	state := query.Get("state")
	code := query.Get("code")
	browserKey := s.Sessions.GetString(ctx, "dadg.browser")
	if browserKey == "" || state == "" || code == "" || len(code) > 1024 {
		return invalid, ErrDADGInvalidLogin
	}
	issuer := s.dadgIssuer()
	if query.Has("iss") && query.Get("iss") != issuer {
		return invalid, ErrDADGInvalidLogin
	}

	// Atomically consume the browser-bound transaction before any token exchange.
	var nonce, verifier, intent, returnTo string
	var startedAt, expiresAt, linkUserID, localAuthTime, sessionEpoch int64
	err := s.garage.Database().QueryRowContext(ctx, `
		DELETE FROM dadg_oidc_transactions
		WHERE state = ? AND browser_key = ?
		RETURNING nonce, verifier, started_at, expires_at, intent, link_user_id, return_to, local_auth_time, session_epoch`,
		state, browserKey).Scan(&nonce, &verifier, &startedAt, &expiresAt, &intent, &linkUserID, &returnTo, &localAuthTime, &sessionEpoch)
	if errors.Is(err, sql.ErrNoRows) {
		return invalid, ErrDADGInvalidLogin
	}
	if err != nil {
		return invalid, err
	}
	returnPath, returnQuery, hasQuery := strings.Cut(returnTo, "?")
	safeReturnTo := s.returnToOrDefault(returnPath)
	if hasQuery && returnQuery != "" && !strings.ContainsAny(returnQuery, "#\\\r\n") {
		safeReturnTo += "?" + returnQuery
	}
	result := DADGResult{ReturnTo: safeReturnTo, Linked: linkUserID > 0}
	if (intent == "link" && linkUserID <= 0) || (intent == "link_handoff" && linkUserID <= 0) ||
		(intent == "login" && linkUserID != 0) ||
		(intent != "link" && intent != "link_handoff" && intent != "login") {
		return result, ErrDADGInvalidLogin
	}
	now := time.Now().Unix()
	if nonce == "" || verifier == "" || startedAt <= 0 || now >= expiresAt || startedAt > now+30 {
		return result, ErrDADGInvalidLogin
	}

	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.dadgHTTPClient()), 12*time.Second)
	defer cancel()
	client, provider, err := s.dadgClient(ctx)
	if err != nil {
		return result, err
	}
	token, err := client.Exchange(ctx, code,
		oauth2.VerifierOption(verifier),
		oauth2.SetAuthURLParam("client_id", client.ClientID),
	)
	if err != nil {
		return result, ErrDADGInvalidLogin
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		return result, ErrDADGInvalidLogin
	}
	verifierCfg := &oidc.Config{
		ClientID:             client.ClientID,
		SupportedSigningAlgs: []string{"EdDSA"},
	}
	idToken, err := provider.Verifier(verifierCfg).Verify(ctx, rawIDToken)
	if err != nil {
		return result, ErrDADGInvalidLogin
	}
	if idToken.Issuer != issuer || !slices.Equal(idToken.Audience, []string{client.ClientID}) ||
		subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(nonce)) != 1 {
		return result, ErrDADGInvalidLogin
	}

	var claims struct {
		Subject        string          `json:"sub"`
		ACR            string          `json:"acr"`
		AZP            json.RawMessage `json:"azp"`
		IAT            int64           `json:"iat"`
		EXP            int64           `json:"exp"`
		AuthTime       int64           `json:"auth_time"`
		LinkID         string          `json:"link_id"`
		LinkGeneration int64           `json:"link_generation"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return result, ErrDADGInvalidLogin
	}
	if strings.TrimSpace(claims.Subject) == "" {
		return result, ErrDADGInvalidLogin
	}
	if len(claims.AZP) > 0 {
		var azp string
		if err := json.Unmarshal(claims.AZP, &azp); err != nil || azp != client.ClientID {
			return result, ErrDADGInvalidLogin
		}
	}
	if !s.validDADGACR(claims.ACR) {
		return result, ErrDADGInvalidLogin
	}
	verifyNow := time.Now().Unix()
	if claims.IAT < startedAt-30 || claims.IAT > verifyNow+30 || claims.EXP <= claims.IAT ||
		claims.AuthTime <= 0 || claims.AuthTime > claims.IAT {
		return result, ErrDADGInvalidLogin
	}

	if intent == "link" || intent == "link_handoff" {
		// For the normal link flow the browser session that started the link
		// must still be authenticated as the same Check-in account. The
		// Mini App handoff flow intentionally carried the account through the
		// single-use token instead (the external browser has no session yet).
		if intent == "link" && s.UserID(ctx) != domain.UserID(linkUserID) {
			return result, ErrDADGInvalidLogin
		}
		if intent == "link_handoff" {
			epoch, _, err := s.sessionAccount(ctx, domain.UserID(linkUserID))
			if errors.Is(err, sql.ErrNoRows) {
				return result, ErrDADGInvalidLogin
			}
			if err != nil {
				return result, err
			}
			if epoch != sessionEpoch {
				return result, ErrDADGInvalidLogin
			}
		}
		userID := domain.UserID(linkUserID)
		if !s.dadgPrivateKeyConfigured() {
			if err := s.garage.LinkDADGIdentity(ctx, userID, issuer, claims.Subject); err != nil {
				return result, err
			}
			if intent == "link_handoff" {
				if err := s.setUser(ctx, userID, ""); err != nil {
					return result, err
				}
			}
			return result, nil
		}
		if localAuthTime <= 0 || localAuthTime > now || localAuthTime <= now-300 {
			return result, ErrDADGInvalidLogin
		}
		if err := s.garage.CheckDADGLinkAllowed(ctx, userID, issuer, claims.Subject); err != nil {
			return result, err
		}
		now = time.Now().Unix()
		linkState, err := randomDADGIdentifier()
		if err != nil {
			return result, err
		}
		jti, err := randomDADGIdentifier()
		if err != nil {
			return result, err
		}
		fromHandoff := 0
		if intent == "link_handoff" {
			fromHandoff = 1
		}
		if _, err := s.garage.Database().ExecContext(ctx, "DELETE FROM dadg_link_confirmations WHERE expires_at <= ?", now); err != nil {
			return result, err
		}
		if _, err := s.garage.Database().ExecContext(ctx, `
			INSERT INTO dadg_link_confirmations
				(state, browser_key, user_id, issuer, subject, return_to, from_handoff, expires_at, session_epoch)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			linkState, browserKey, linkUserID, issuer, claims.Subject, safeReturnTo, fromHandoff,
			now+int64(dadgLinkConfirmTTL/time.Second), sessionEpoch); err != nil {
			return result, err
		}
		proof, err := s.signDADGJWT("dadg-link-confirm+jwt", map[string]any{
			"iss":             strings.TrimSpace(s.config.DADGClientID),
			"sub":             strings.TrimSpace(s.config.DADGClientID),
			"aud":             []string{issuer + "/api/v1/apps/link-confirm"},
			"jti":             jti,
			"iat":             now,
			"exp":             now + 120,
			"dadg_sub":        claims.Subject,
			"local_auth_time": localAuthTime,
			"link_callback":   strings.TrimSpace(s.config.DADGRedirectURL),
			"link_state":      linkState,
		})
		if err != nil {
			return result, err
		}
		return DADGResult{ReturnTo: safeReturnTo, LinkConfirmURL: issuer + "/oauth2/link#proof=" + proof}, nil
	}

	var user domain.User
	switch {
	case s.config.Access != nil:
		user, err = s.garage.FindDADGUser(ctx, issuer, claims.Subject)
		if errors.Is(err, store.ErrNotFound) {
			return result, access.ErrAccessRequired
		}
	case s.config.Invitations != nil:
		user, err = s.garage.FindDADGUser(ctx, issuer, claims.Subject)
		if errors.Is(err, store.ErrNotFound) {
			return result, store.ErrBetaClosed
		}
	default:
		user, err = s.garage.EnsureDADGUserWithDefaultCar(ctx, issuer, claims.Subject, "")
	}
	if err != nil {
		return result, err
	}
	if claims.LinkID != "" && claims.LinkGeneration > 0 {
		if err := s.garage.UpdateDADGLinkMetadata(ctx, issuer, claims.Subject, claims.LinkID, claims.LinkGeneration); err != nil {
			return result, err
		}
	}
	if err := s.setUser(ctx, user.ID, ""); err != nil {
		return result, err
	}
	// A provider SSO event may be older than the step-up window; cap freshness
	// at the token's auth_time so old authentication cannot satisfy it.
	freshAt := time.Now().Unix()
	if claims.AuthTime < freshAt {
		freshAt = claims.AuthTime
	}
	s.Sessions.Put(ctx, "auth.freshAt", freshAt)
	return result, nil
}

func (s *Service) validDADGACR(acr string) bool {
	if acr == dadgACRPasskey {
		return true
	}
	if s.config.DADGRequirePasskey {
		return false
	}
	switch acr {
	case dadgACREmail, dadgACRPassword, dadgACRTelegram:
		return true
	default:
		return false
	}
}
