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
	DefaultDADGIssuer = "https://id.dadg.ru"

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
	return strings.TrimSpace(s.config.DADGClientID) != "" && strings.TrimSpace(s.config.DADGRedirectURL) != ""
}

func (s *Service) dadgIssuer() string {
	issuer := strings.TrimRight(strings.TrimSpace(s.config.DADGIssuer), "/")
	if issuer == "" {
		return DefaultDADGIssuer
	}
	return issuer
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

func (s *Service) StartDADG(ctx context.Context) (string, error) {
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

	if _, err := s.garage.DB.ExecContext(ctx, "DELETE FROM dadg_oidc_transactions WHERE expires_at <= ?", startedAt); err != nil {
		return "", err
	}
	if _, err := s.garage.DB.ExecContext(ctx, `
		INSERT INTO dadg_oidc_transactions (state, browser_key, nonce, verifier, started_at, expires_at)
		VALUES (?, ?, ?, ?, ?, ?)`,
		state, browserKey, nonce, verifier, startedAt, expiresAt); err != nil {
		return "", err
	}

	opts := []oauth2.AuthCodeOption{
		oidc.Nonce(nonce),
		oauth2.S256ChallengeOption(verifier),
	}
	if s.config.DADGRequirePasskey {
		opts = append(opts, oauth2.SetAuthURLParam("acr_values", dadgACRPasskey))
	}
	return client.AuthCodeURL(state, opts...), nil
}

func (s *Service) FinishDADG(ctx context.Context, query url.Values) error {
	if !s.dadgEnabled() {
		return ErrDADGUnavailable
	}
	for _, forbidden := range dadgForbiddenParams {
		if query.Has(forbidden) {
			return ErrDADGInvalidLogin
		}
	}
	for _, name := range dadgSingleParams {
		if len(query[name]) > 1 {
			return ErrDADGInvalidLogin
		}
	}
	state := query.Get("state")
	code := query.Get("code")
	browserKey := s.Sessions.GetString(ctx, "dadg.browser")
	if browserKey == "" || state == "" || code == "" || len(code) > 1024 {
		return ErrDADGInvalidLogin
	}
	issuer := s.dadgIssuer()
	if query.Has("iss") && query.Get("iss") != issuer {
		return ErrDADGInvalidLogin
	}

	// Atomically consume the browser-bound transaction in SQLite before any token exchange.
	var nonce, verifier string
	var startedAt, expiresAt int64
	err := s.garage.DB.QueryRowContext(ctx, `
		DELETE FROM dadg_oidc_transactions
		WHERE state = ? AND browser_key = ?
		RETURNING nonce, verifier, started_at, expires_at`,
		state, browserKey).Scan(&nonce, &verifier, &startedAt, &expiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrDADGInvalidLogin
	}
	if err != nil {
		return err
	}
	now := time.Now().Unix()
	if nonce == "" || verifier == "" || startedAt <= 0 || now >= expiresAt || startedAt > now+30 {
		return ErrDADGInvalidLogin
	}

	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.dadgHTTPClient()), 12*time.Second)
	defer cancel()
	client, provider, err := s.dadgClient(ctx)
	if err != nil {
		return err
	}
	token, err := client.Exchange(ctx, code,
		oauth2.VerifierOption(verifier),
		oauth2.SetAuthURLParam("client_id", client.ClientID),
	)
	if err != nil {
		return ErrDADGInvalidLogin
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok || rawIDToken == "" {
		return ErrDADGInvalidLogin
	}
	verifierCfg := &oidc.Config{
		ClientID:             client.ClientID,
		SupportedSigningAlgs: []string{"EdDSA"},
	}
	idToken, err := provider.Verifier(verifierCfg).Verify(ctx, rawIDToken)
	if err != nil {
		return ErrDADGInvalidLogin
	}
	if idToken.Issuer != issuer || !slices.Equal(idToken.Audience, []string{client.ClientID}) ||
		subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(nonce)) != 1 {
		return ErrDADGInvalidLogin
	}

	var claims struct {
		Subject  string          `json:"sub"`
		ACR      string          `json:"acr"`
		AZP      json.RawMessage `json:"azp"`
		IAT      int64           `json:"iat"`
		EXP      int64           `json:"exp"`
		AuthTime int64           `json:"auth_time"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return ErrDADGInvalidLogin
	}
	if strings.TrimSpace(claims.Subject) == "" {
		return ErrDADGInvalidLogin
	}
	if len(claims.AZP) > 0 {
		var azp string
		if err := json.Unmarshal(claims.AZP, &azp); err != nil || azp != client.ClientID {
			return ErrDADGInvalidLogin
		}
	}
	if !s.validDADGACR(claims.ACR) {
		return ErrDADGInvalidLogin
	}
	verifyNow := time.Now().Unix()
	if claims.IAT < startedAt-30 || claims.IAT > verifyNow+30 || claims.EXP <= claims.IAT ||
		claims.AuthTime <= 0 || claims.AuthTime > claims.IAT {
		return ErrDADGInvalidLogin
	}

	var user domain.User
	switch {
	case s.config.Access != nil:
		user, err = s.garage.FindDADGUser(ctx, issuer, claims.Subject)
		if errors.Is(err, store.ErrNotFound) {
			return access.ErrAccessRequired
		}
	case s.config.Invitations != nil:
		user, err = s.garage.FindDADGUser(ctx, issuer, claims.Subject)
		if errors.Is(err, store.ErrNotFound) {
			return store.ErrBetaClosed
		}
	default:
		user, err = s.garage.EnsureDADGUserWithDefaultCar(ctx, issuer, claims.Subject, "")
	}
	if err != nil {
		return err
	}
	return s.setUser(ctx, user.ID, "")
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
