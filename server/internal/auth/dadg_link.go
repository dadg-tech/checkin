package auth

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"net/url"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"

	"github.com/coreos/go-oidc/v3/oidc"
	jose "github.com/go-jose/go-jose/v4"
)

const (
	dadgLinkHandoffTTL = 5 * time.Minute
	dadgLinkConfirmTTL = 5 * time.Minute
)

// ValidateDADGPrivateKey validates the configured Check-in app Ed25519 private
// key, accepting either a JWK JSON object or PKCS#8 PEM.
func ValidateDADGPrivateKey(raw string) error {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	_, err := parseDADGPrivateKey(raw)
	return err
}

func parseDADGPrivateKey(raw string) (jose.JSONWebKey, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return jose.JSONWebKey{}, errors.New("DADG ID private key is empty")
	}
	if strings.HasPrefix(raw, "{") {
		var jwk jose.JSONWebKey
		if err := json.Unmarshal([]byte(raw), &jwk); err != nil {
			return jose.JSONWebKey{}, errors.New("DADG ID private key is not valid JWK JSON")
		}
		switch key := jwk.Key.(type) {
		case ed25519.PrivateKey:
			if len(key) != ed25519.PrivateKeySize {
				return jose.JSONWebKey{}, errors.New("DADG ID private key has invalid Ed25519 length")
			}
		case *ed25519.PrivateKey:
			if key == nil || len(*key) != ed25519.PrivateKeySize {
				return jose.JSONWebKey{}, errors.New("DADG ID private key has invalid Ed25519 length")
			}
		default:
			return jose.JSONWebKey{}, errors.New("DADG ID private key must be an Ed25519 JWK")
		}
		if jwk.Algorithm != "" && jwk.Algorithm != string(jose.EdDSA) {
			return jose.JSONWebKey{}, errors.New("DADG ID private key must use EdDSA")
		}
		if jwk.Use != "" && jwk.Use != "sig" {
			return jose.JSONWebKey{}, errors.New("DADG ID private key must have sig use")
		}
		jwk.Algorithm = string(jose.EdDSA)
		jwk.Use = "sig"
		if !jwk.Valid() {
			return jose.JSONWebKey{}, errors.New("DADG ID private JWK is invalid")
		}
		return jwk, nil
	}
	block, _ := pem.Decode([]byte(raw))
	if block == nil {
		return jose.JSONWebKey{}, errors.New("DADG ID private key is not JWK JSON or PEM")
	}
	parsed, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	if err != nil {
		return jose.JSONWebKey{}, errors.New("DADG ID private key is not valid PKCS#8")
	}
	priv, ok := parsed.(ed25519.PrivateKey)
	if !ok || len(priv) != ed25519.PrivateKeySize {
		return jose.JSONWebKey{}, errors.New("DADG ID private key must be Ed25519")
	}
	return jose.JSONWebKey{Key: priv, Algorithm: string(jose.EdDSA), Use: "sig"}, nil
}

func (s *Service) dadgPrivateKeyConfigured() bool {
	return strings.TrimSpace(s.config.DADGPrivateKey) != ""
}

func (s *Service) signDADGJWT(typ string, claims any) (string, error) {
	jwk, err := parseDADGPrivateKey(s.config.DADGPrivateKey)
	if err != nil {
		return "", err
	}
	opts := (&jose.SignerOptions{}).WithType(jose.ContentType(typ))
	if jwk.KeyID != "" {
		opts = opts.WithHeader(jose.HeaderKey("kid"), jwk.KeyID)
	}
	signer, err := jose.NewSigner(jose.SigningKey{Algorithm: jose.EdDSA, Key: jwk.Key}, opts)
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	obj, err := signer.Sign(payload)
	if err != nil {
		return "", err
	}
	return obj.CompactSerialize()
}

func randomDADGIdentifier() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}

func (s *Service) localAuthTime(ctx context.Context) int64 {
	if freshAt := s.Sessions.GetInt64(ctx, "auth.freshAt"); freshAt > 0 {
		return freshAt
	}
	if at := s.Sessions.GetInt64(ctx, "auth.at"); at > 0 {
		return at
	}
	return time.Now().Unix()
}

// DefaultReturnTo returns the sanitized app entry path used after DADG ID auth.
func (s *Service) DefaultReturnTo() string {
	return s.defaultReturnTo()
}

// DADGOrigin returns the scheme and host of the configured DADG redirect URL.
func (s *Service) DADGOrigin() string {
	u, err := url.Parse(strings.TrimSpace(s.config.DADGRedirectURL))
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return ""
	}
	return u.Scheme + "://" + u.Host
}

// StartDADGLinkHandoff creates a single-use, short-lived handoff token that
// lets an external browser start the dual-proof link flow for the current
// Mini App account.
func (s *Service) StartDADGLinkHandoff(ctx context.Context, returnTo, baseURL string) (string, error) {
	userID := s.UserID(ctx)
	if userID <= 0 {
		return "", ErrDADGInvalidLogin
	}
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if u, err := url.Parse(baseURL); err != nil || u.Host == "" ||
		(u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Path != "" {
		return "", ErrDADGUnavailable
	}
	account, err := s.garage.SessionAccount(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return "", ErrDADGInvalidLogin
		}
		return "", err
	}
	now := time.Now().Unix()
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	sum := sha256.Sum256([]byte(token))
	tokenHash := hex.EncodeToString(sum[:])
	if err := s.garage.CreateDADGLinkHandoff(ctx, tokenHash, now, store.DADGLinkHandoff{
		UserID: userID, ReturnTo: s.returnToOrDefault(returnTo), LocalAuthTime: s.localAuthTime(ctx),
		ExpiresAt: now + int64(dadgLinkHandoffTTL/time.Second), SessionEpoch: account.Epoch,
	}); err != nil {
		return "", err
	}
	return baseURL + "/api/v1/auth/dadg/link-handoff?token=" + url.QueryEscape(token), nil
}

// DADGLinkHandoffAccount returns the account that a handoff link would connect.
// It does not use the link, so the browser can ask for consent first.
func (s *Service) DADGLinkHandoffAccount(ctx context.Context, token string) (domain.User, error) {
	handoff, err := s.dadgLinkHandoff(ctx, token, s.garage.PeekDADGLinkHandoff)
	if err != nil {
		return domain.User{}, err
	}
	return s.garage.User(ctx, handoff.UserID)
}

// FinishDADGLinkHandoff atomically consumes a handoff token and starts a
// link_handoff OIDC transaction bound to the external browser's session.
// Call it only after the person in that browser confirmed the account.
func (s *Service) FinishDADGLinkHandoff(ctx context.Context, token string) (string, error) {
	handoff, err := s.dadgLinkHandoff(ctx, token, s.garage.ConsumeDADGLinkHandoff)
	if err != nil {
		return "", err
	}
	return s.startDADGAuth(ctx, "link_handoff", handoff.UserID, s.returnToOrDefault(handoff.ReturnTo), true, handoff.LocalAuthTime, handoff.SessionEpoch)
}

func (s *Service) dadgLinkHandoff(ctx context.Context, token string, load func(context.Context, string) (store.DADGLinkHandoff, error)) (store.DADGLinkHandoff, error) {
	if !s.dadgEnabled() {
		return store.DADGLinkHandoff{}, ErrDADGUnavailable
	}
	if token == "" || len(token) > 512 {
		return store.DADGLinkHandoff{}, ErrDADGInvalidLogin
	}
	sum := sha256.Sum256([]byte(token))
	handoff, err := load(ctx, hex.EncodeToString(sum[:]))
	if errors.Is(err, store.ErrNotFound) {
		return store.DADGLinkHandoff{}, ErrDADGInvalidLogin
	}
	if err != nil {
		return store.DADGLinkHandoff{}, err
	}
	if handoff.UserID <= 0 || time.Now().Unix() >= handoff.ExpiresAt {
		return store.DADGLinkHandoff{}, ErrDADGInvalidLogin
	}
	account, err := s.garage.SessionAccount(ctx, handoff.UserID)
	if errors.Is(err, store.ErrNotFound) {
		return store.DADGLinkHandoff{}, ErrDADGInvalidLogin
	}
	if err != nil {
		return store.DADGLinkHandoff{}, err
	}
	if account.Epoch != handoff.SessionEpoch {
		return store.DADGLinkHandoff{}, ErrDADGInvalidLogin
	}
	return handoff, nil
}

// FinishDADGLinkConfirm completes the DADG ID hub dual-proof link confirmation
// after the user confirms the app link in the DADG ID hub.
func (s *Service) FinishDADGLinkConfirm(ctx context.Context, query url.Values) (DADGResult, error) {
	invalid := DADGResult{ReturnTo: s.defaultReturnTo()}
	if !s.dadgEnabled() {
		return invalid, ErrDADGUnavailable
	}
	for _, forbidden := range dadgForbiddenParams {
		if query.Has(forbidden) {
			return invalid, ErrDADGInvalidLogin
		}
	}
	for _, name := range []string{"state", "link_id", "link_generation", "link_proof"} {
		if len(query[name]) > 1 {
			return invalid, ErrDADGInvalidLogin
		}
	}
	state := query.Get("state")
	linkID := query.Get("link_id")
	linkGenRaw := query.Get("link_generation")
	linkProof := query.Get("link_proof")
	linkGen, genErr := strconv.ParseInt(linkGenRaw, 10, 64)
	browserKey := s.Sessions.GetString(ctx, "dadg.browser")
	if browserKey == "" || state == "" || linkID == "" || linkProof == "" || len(linkProof) > 8192 ||
		genErr != nil || linkGen <= 0 {
		return invalid, ErrDADGInvalidLogin
	}

	confirmation, err := s.garage.ConsumeDADGLinkConfirmation(ctx, state, browserKey)
	if errors.Is(err, store.ErrNotFound) {
		return invalid, ErrDADGInvalidLogin
	}
	if err != nil {
		return invalid, err
	}
	if confirmation.UserID <= 0 || time.Now().Unix() >= confirmation.ExpiresAt {
		return invalid, ErrDADGInvalidLogin
	}
	if !confirmation.FromHandoff && s.UserID(ctx) != confirmation.UserID {
		return invalid, ErrDADGInvalidLogin
	}
	if confirmation.FromHandoff {
		account, err := s.garage.SessionAccount(ctx, confirmation.UserID)
		if errors.Is(err, store.ErrNotFound) {
			return invalid, ErrDADGInvalidLogin
		}
		if err != nil {
			return invalid, err
		}
		if account.Epoch != confirmation.SessionEpoch {
			return invalid, ErrDADGInvalidLogin
		}
	}
	expectedIssuer := s.dadgIssuer()
	if confirmation.Issuer != expectedIssuer {
		return invalid, ErrDADGInvalidLogin
	}
	result := DADGResult{ReturnTo: s.returnToOrDefault(confirmation.ReturnTo), Linked: true}
	jti, proofExpiry, err := s.verifyDADGLinkProof(ctx, linkProof, expectedIssuer, confirmation.Subject, state, linkID, linkGen)
	if err != nil {
		return result, ErrDADGInvalidLogin
	}
	now := time.Now().Unix()
	claimed, err := s.garage.ClaimDADGLinkProofJTI(ctx, expectedIssuer, jti, now, proofExpiry)
	if err != nil {
		return result, err
	}
	if !claimed {
		return result, ErrDADGInvalidLogin
	}
	if err := s.garage.LinkDADGIdentityWithLink(ctx, confirmation.UserID, confirmation.Issuer, confirmation.Subject, linkID, linkGen); err != nil {
		return result, err
	}
	if confirmation.FromHandoff {
		if err := s.setUser(ctx, confirmation.UserID, ""); err != nil {
			return result, err
		}
	}
	return result, nil
}

func (s *Service) verifyDADGLinkProof(ctx context.Context, raw, issuer, subject, state, linkID string, linkGen int64) (string, int64, error) {
	jws, err := jose.ParseSignedCompact(raw, []jose.SignatureAlgorithm{jose.EdDSA})
	if err != nil || len(jws.Signatures) != 1 {
		return "", 0, ErrDADGInvalidLogin
	}
	if typ, _ := jws.Signatures[0].Header.ExtraHeaders[jose.HeaderType].(string); typ != "dadg-link-confirm+jwt" {
		return "", 0, ErrDADGInvalidLogin
	}
	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.dadgHTTPClient()), 12*time.Second)
	defer cancel()
	client, provider, err := s.dadgClient(ctx)
	if err != nil {
		return "", 0, err
	}
	idToken, err := provider.Verifier(&oidc.Config{
		ClientID:             client.ClientID,
		SupportedSigningAlgs: []string{"EdDSA"},
	}).Verify(ctx, raw)
	if err != nil {
		return "", 0, ErrDADGInvalidLogin
	}
	var claims struct {
		Issuer     string          `json:"iss"`
		Subject    string          `json:"sub"`
		Audience   json.RawMessage `json:"aud"`
		JTI        string          `json:"jti"`
		State      string          `json:"state"`
		LinkID     string          `json:"link_id"`
		Generation int64           `json:"link_generation"`
		Expiry     int64           `json:"exp"`
	}
	if err := idToken.Claims(&claims); err != nil {
		return "", 0, ErrDADGInvalidLogin
	}
	now := time.Now().Unix()
	if claims.Issuer != issuer || claims.Subject != subject || claims.JTI == "" ||
		claims.State != state || claims.LinkID != linkID || claims.Generation != linkGen ||
		claims.Expiry <= now {
		return "", 0, ErrDADGInvalidLogin
	}
	var audience []string
	if err := json.Unmarshal(claims.Audience, &audience); err != nil {
		var single string
		if err := json.Unmarshal(claims.Audience, &single); err != nil {
			return "", 0, ErrDADGInvalidLogin
		}
		audience = []string{single}
	}
	if len(audience) != 1 || audience[0] != client.ClientID {
		return "", 0, ErrDADGInvalidLogin
	}
	return claims.JTI, claims.Expiry, nil
}
