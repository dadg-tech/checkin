package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"

	"github.com/alexedwards/scs/postgresstore"
	"github.com/alexedwards/scs/sqlite3store"
	"github.com/alexedwards/scs/v2"
	"github.com/coreos/go-oidc/v3/oidc"
	initdata "github.com/telegram-mini-apps/init-data-golang"
	"golang.org/x/oauth2"
)

const (
	DefaultIssuer        = "https://oauth.telegram.org"
	DefaultMiniAppMaxAge = 5 * time.Minute
)

var (
	ErrUnavailable        = errors.New("Telegram OIDC unavailable")
	ErrInvalidLogin       = errors.New("invalid Telegram login")
	ErrMiniAppUnavailable = errors.New("Telegram Mini App unavailable")
	ErrInvalidInitData    = errors.New("invalid Telegram Mini App initData")
	ErrExpiredInitData    = errors.New("expired Telegram Mini App initData")
)

type Config struct {
	OwnerTelegramID    int64
	LocalLoginKey      string
	DevBypass          bool
	CookieSecure       bool
	Issuer             string
	ClientID           string
	ClientSecret       string
	RedirectURL        string
	BotToken           string
	BotUsername        string
	MiniAppMaxAge      time.Duration
	DADGIssuer         string
	DADGClientID       string
	DADGRedirectURL    string
	DADGRequirePasskey bool
	DADGPrivateKey     string
	AppEntryPath       string
	Invitations        *store.Invitations
	Access             *access.Gate
}

type Modes struct {
	LocalKey        bool `json:"localKey,omitempty"`
	TelegramOIDC    bool `json:"telegramOidc"`
	TelegramMiniApp bool `json:"telegramMiniApp"`
	DADGID          bool `json:"dadgId,omitempty"`
	DevBypass       bool `json:"devBypass"`
	Invitations     bool `json:"invitations"`
}

// SessionAccess includes legacy fields for the current Mini App and adds the
// effective account role and remaining lifetime quota. Null limits are unlimited.
type SessionAccess struct {
	domain.Access
	Role         string `json:"role"`
	ReadOnly     bool   `json:"read_only"`
	MaxCars      *int   `json:"max_cars"`
	InvitesLeft  *int   `json:"invites_left"`
	SubscribeURL string `json:"subscribe_url"`
}

type Session struct {
	Authenticated   bool               `json:"authenticated"`
	TransferPending bool               `json:"transferPending,omitempty"`
	IsAdmin         bool               `json:"isAdmin"`
	User            *domain.User       `json:"user"`
	Cars            []domain.CarOption `json:"cars,omitzero"`
	AuthModes       Modes              `json:"authModes"`
	Access          *SessionAccess     `json:"access,omitempty"`
	TributeURL      string             `json:"tributeUrl,omitempty"`
	BotUsername     string             `json:"botUsername,omitempty"`
	DADGLinked      bool               `json:"dadgLinked,omitempty"`
}

type sessionCleanupStore interface {
	scs.Store
	StopCleanup()
}

type Service struct {
	Sessions *scs.SessionManager
	store    sessionCleanupStore
	garage   GaragePort
	config   Config
	client   *http.Client

	providerMu   sync.Mutex
	provider     *oidc.Provider
	dadgMu       sync.Mutex
	dadgProvider *oidc.Provider
}

func New(db GaragePort, config Config) *Service {
	if config.Issuer == "" {
		config.Issuer = DefaultIssuer
	}
	var sessionStore sessionCleanupStore
	if db.IsPostgres() {
		sessionStore = postgresstore.New(db.Database())
	} else {
		sessionStore = sqlite3store.New(db.Database())
	}
	sessions := scs.New()
	sessions.Store = sessionStore
	sessions.HashTokenInStore = true
	sessions.Lifetime = 30 * 24 * time.Hour
	sessions.Cookie.Name = "checkin_session"
	sessions.Cookie.SameSite = http.SameSiteLaxMode
	if config.CookieSecure {
		sessions.Cookie.Name = "__Host-checkin_session"
		sessions.Cookie.SameSite = http.SameSiteNoneMode
	}
	sessions.Cookie.Path = "/"
	sessions.Cookie.HttpOnly = true
	sessions.Cookie.Secure = config.CookieSecure

	db.SetOwnerTelegramID(config.OwnerTelegramID)
	return &Service{
		Sessions: sessions,
		store:    sessionStore,
		garage:   db,
		config:   config,
		client:   &http.Client{Timeout: 10 * time.Second},
	}
}

func (s *Service) Close() {
	s.store.StopCleanup()
}

func (s *Service) UserID(ctx context.Context) domain.UserID {
	return domain.UserID(s.Sessions.GetInt64(ctx, "user.id"))
}

func (s *Service) Gate() *access.Gate {
	return s.config.Access
}

func (s *Service) OwnerTelegramID() int64 {
	return s.config.OwnerTelegramID
}

func (s *Service) DevEnabled() bool {
	return s.config.DevBypass
}

func (s *Service) modes() Modes {
	return Modes{
		LocalKey:        s.LocalEnabled(),
		TelegramOIDC:    s.config.ClientID != "" && s.config.ClientSecret != "" && s.config.RedirectURL != "",
		TelegramMiniApp: s.config.BotToken != "",
		DADGID:          s.dadgEnabled(),
		DevBypass:       s.config.DevBypass,
		Invitations:     s.config.Invitations.Available(),
	}
}

func (s *Service) miniAppMaxAge() time.Duration {
	if s.config.MiniAppMaxAge <= 0 {
		return DefaultMiniAppMaxAge
	}
	return s.config.MiniAppMaxAge
}

func (s *Service) Session(ctx context.Context) (Session, error) {
	session := Session{AuthModes: s.modes(), TributeURL: s.tributeURL(), BotUsername: s.botUsername()}
	if id := s.UserID(ctx); id > 0 {
		user, err := s.garage.User(ctx, id)
		if err != nil {
			return session, err
		}
		session.Cars, err = s.garage.Cars(ctx, id)
		if err != nil {
			return session, err
		}
		user.AvatarURL = s.Sessions.GetString(ctx, "user.avatarUrl")
		user.Access.TributeURL = session.TributeURL
		session.Authenticated = true
		session.IsAdmin = s.config.OwnerTelegramID > 0 && user.TelegramID == s.config.OwnerTelegramID
		session.User = &user
		session.Access = &SessionAccess{
			Access: user.Access, Role: user.Access.Role(), ReadOnly: !user.Access.AllowsWrite(),
			InvitesLeft: user.InvitesLeft, SubscribeURL: session.TributeURL,
		}
		if user.CarLimit != domain.UnlimitedCarLimit {
			session.Access.MaxCars = &user.CarLimit
		}
		if s.dadgEnabled() {
			linked, err := s.garage.HasDADGIdentity(ctx, id, s.dadgIssuer())
			if err != nil {
				return session, err
			}
			session.DADGLinked = linked
		}
	} else if telegramID, _ := s.PendingTransfer(ctx); telegramID > 0 {
		session.TransferPending = true
	}
	return session, nil
}

func (s *Service) tributeURL() string {
	if s.config.Access == nil {
		return ""
	}
	return s.config.Access.TributeURL()
}

func (s *Service) botUsername() string {
	if u := strings.TrimPrefix(strings.TrimSpace(s.config.BotUsername), "@"); u != "" {
		return u
	}
	return s.config.Invitations.Username()
}

// LocalAccountID is outside Telegram's 52-bit ID range but exact in JavaScript.
// The existing store requires a positive external ID for every account.
const LocalAccountID int64 = 1<<53 - 1

func (s *Service) LocalEnabled() bool { return s.config.LocalLoginKey != "" }

func (s *Service) localFingerprint() string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(s.config.LocalLoginKey)))
}

func (s *Service) LocalLogin(ctx context.Context, key string) error {
	if !s.LocalEnabled() || subtle.ConstantTimeCompare([]byte(s.config.LocalLoginKey), []byte(key)) != 1 {
		return ErrInvalidLogin
	}
	user, err := s.garage.EnsureUserWithDefaultCar(ctx, LocalAccountID, "")
	if err != nil {
		return err
	}
	if err := s.setUser(ctx, user.ID, ""); err != nil {
		return err
	}
	s.Sessions.Put(ctx, "auth.local", s.localFingerprint())
	return nil
}

func (s *Service) DevLogin(ctx context.Context, telegramID int64, name string) error {
	if !s.DevEnabled() {
		return ErrUnavailable
	}
	if telegramID == 0 {
		telegramID = s.config.OwnerTelegramID
		if telegramID == 0 {
			telegramID = 123456789
		}
	}
	user, err := s.garage.EnsureDevGuest(ctx, telegramID, name)
	if err != nil {
		return err
	}
	return s.setUser(ctx, user.ID, "")
}

var telegramPhotoHost = regexp.MustCompile(`^(t\.me|([a-z0-9-]+\.)*telegram\.org|cdn[0-9]+\.(telesco\.pe|telegram-cdn\.org))$`)

func telegramAvatarURL(raw string) string {
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "https" || u.User != nil || u.Path == "" || !telegramPhotoHost.MatchString(strings.ToLower(u.Host)) {
		return ""
	}
	return raw
}

func (s *Service) login(ctx context.Context, telegramID int64, name, avatarURL string, transfer bool) error {
	if telegramID == LocalAccountID {
		return ErrInvalidLogin
	}
	var user domain.User
	var err error
	switch {
	case s.config.Access != nil:
		user, err = s.config.Access.AdmitLogin(ctx, telegramID, name)
	case s.config.Invitations != nil:
		user, err = s.garage.AdmitTelegramUser(ctx, telegramID, name, "")
	default:
		user, err = s.garage.EnsureUserWithDefaultCar(ctx, telegramID, name)
	}
	denied := errors.Is(err, store.ErrBetaClosed) || errors.Is(err, access.ErrAccessRequired)
	if transfer && denied {
		// Telegram has verified the identity. Only a successful redemption
		// may create the account and grant access to the garage.
		if err := s.Sessions.Destroy(ctx); err != nil {
			return err
		}
		s.Sessions.SetDeadline(ctx, time.Now().Add(15*time.Minute))
		s.Sessions.Put(ctx, "transfer.telegramID", telegramID)
		s.Sessions.Put(ctx, "transfer.name", name)
		s.Sessions.Put(ctx, "transfer.avatar", telegramAvatarURL(avatarURL))
		return nil
	}
	// A verified Telegram account switch must not reopen the previous garage
	// when Telegram cannot confirm the new account's channel membership.
	if (denied || errors.Is(err, access.ErrMembershipUnavailable)) &&
		(s.UserID(ctx) > 0 || s.Sessions.Exists(ctx, "transfer.telegramID")) {
		if err := s.Sessions.Destroy(ctx); err != nil {
			return err
		}
	}
	if err != nil {
		return err
	}
	return s.setUser(ctx, user.ID, avatarURL)
}

// PendingTransfer is only valid for accepting a history transfer.
func (s *Service) PendingTransfer(ctx context.Context) (int64, string) {
	return s.Sessions.GetInt64(ctx, "transfer.telegramID"), s.Sessions.GetString(ctx, "transfer.name")
}

func (s *Service) CompleteTransfer(ctx context.Context, id domain.UserID) error {
	telegramID, _ := s.PendingTransfer(ctx)
	user, err := s.garage.User(ctx, id)
	if err != nil {
		return err
	}
	if telegramID <= 0 || user.TelegramID != telegramID {
		return ErrInvalidLogin
	}
	miniApp := s.IsMiniAppSession(ctx)
	exchange := s.Sessions.GetString(ctx, "auth.exchange")
	if err := s.setUser(ctx, id, s.Sessions.GetString(ctx, "transfer.avatar")); err != nil {
		return err
	}
	if miniApp {
		s.Sessions.Put(ctx, "auth.exchange", exchange)
		s.Sessions.Put(ctx, "auth.miniapp", true)
	}
	return nil
}

func (s *Service) setUser(ctx context.Context, id domain.UserID, avatarURL string) error {
	return s.setUserAt(ctx, id, avatarURL, time.Now().Unix())
}

func (s *Service) setUserAt(ctx context.Context, id domain.UserID, avatarURL string, authenticatedAt int64) error {
	if err := s.Sessions.RenewToken(ctx); err != nil {
		return err
	}
	if err := s.Sessions.Clear(ctx); err != nil {
		return err
	}
	epoch, admin, err := s.sessionAccount(ctx, id)
	if err != nil {
		return err
	}
	now := time.Now()
	s.Sessions.Put(ctx, "auth.epoch", epoch)
	s.Sessions.Put(ctx, "auth.at", now.Unix())
	freshAt := min(authenticatedAt, now.Unix())
	s.Sessions.Put(ctx, "auth.freshAt", freshAt)
	if admin {
		s.Sessions.Put(ctx, "auth.adminAt", freshAt)
	}
	if err := s.refreshDeadline(ctx, now); err != nil {
		return err
	}
	s.Sessions.Put(ctx, "user.id", int64(id))
	s.Sessions.Put(ctx, "user.avatarUrl", telegramAvatarURL(avatarURL))
	return nil
}

func (s *Service) oidcClient(ctx context.Context) (oauth2.Config, *oidc.Provider, error) {
	if !s.modes().TelegramOIDC {
		return oauth2.Config{}, nil, ErrUnavailable
	}
	s.providerMu.Lock()
	defer s.providerMu.Unlock()
	if s.provider == nil {
		provider, err := oidc.NewProvider(ctx, s.config.Issuer)
		if err != nil {
			return oauth2.Config{}, nil, fmt.Errorf("%w: %v", ErrUnavailable, err)
		}
		s.provider = provider
	}
	endpoint := s.provider.Endpoint()
	endpoint.AuthStyle = oauth2.AuthStyleInHeader
	return oauth2.Config{
		ClientID:     s.config.ClientID,
		ClientSecret: s.config.ClientSecret,
		RedirectURL:  s.config.RedirectURL,
		Endpoint:     endpoint,
		Scopes:       []string{oidc.ScopeOpenID, "profile"},
	}, s.provider, nil
}

func (s *Service) StartTelegram(ctx context.Context, returnTo ...string) (string, error) {
	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.client), 12*time.Second)
	defer cancel()
	client, _, err := s.oidcClient(ctx)
	if err != nil {
		return "", err
	}
	requested := ""
	if len(returnTo) > 0 {
		requested = returnTo[0]
	}
	s.Sessions.Put(ctx, "oidc.returnTo", s.returnToOrDefault(requested))
	state, nonce, verifier := rand.Text(), rand.Text(), oauth2.GenerateVerifier()
	s.Sessions.Put(ctx, "oidc.state", state)
	s.Sessions.Put(ctx, "oidc.nonce", nonce)
	s.Sessions.Put(ctx, "oidc.verifier", verifier)
	s.Sessions.Put(ctx, "oidc.expiry", time.Now().Add(10*time.Minute).Unix())
	return client.AuthCodeURL(state, oidc.Nonce(nonce), oauth2.S256ChallengeOption(verifier)), nil
}

func (s *Service) FinishTelegram(ctx context.Context, state, code string, transfer bool) error {
	if !s.modes().TelegramOIDC {
		return ErrUnavailable
	}
	expectedState := s.Sessions.GetString(ctx, "oidc.state")
	if expectedState == "" || subtle.ConstantTimeCompare([]byte(expectedState), []byte(state)) != 1 {
		return ErrInvalidLogin
	}
	nonce := s.Sessions.PopString(ctx, "oidc.nonce")
	verifier := s.Sessions.PopString(ctx, "oidc.verifier")
	expiry, _ := s.Sessions.Pop(ctx, "oidc.expiry").(int64)
	s.Sessions.Remove(ctx, "oidc.state")
	if code == "" || nonce == "" || verifier == "" || time.Now().Unix() >= expiry {
		return ErrInvalidLogin
	}

	ctx, cancel := context.WithTimeout(oidc.ClientContext(ctx, s.client), 12*time.Second)
	defer cancel()
	client, provider, err := s.oidcClient(ctx)
	if err != nil {
		return err
	}
	token, err := client.Exchange(ctx, code,
		oauth2.VerifierOption(verifier),
		oauth2.SetAuthURLParam("client_id", client.ClientID),
	)
	if err != nil {
		return ErrInvalidLogin
	}
	rawIDToken, ok := token.Extra("id_token").(string)
	if !ok {
		return ErrInvalidLogin
	}
	idToken, err := provider.Verifier(&oidc.Config{ClientID: client.ClientID}).Verify(ctx, rawIDToken)
	if err != nil || subtle.ConstantTimeCompare([]byte(idToken.Nonce), []byte(nonce)) != 1 {
		return ErrInvalidLogin
	}

	var claims struct {
		ID      json.Number `json:"id"`
		Name    string      `json:"name"`
		Picture string      `json:"picture"`
	}
	if err = idToken.Claims(&claims); err != nil {
		return ErrInvalidLogin
	}
	// Telegram's numeric account ID is the profile claim, separate from the OIDC subject.
	id, err := claims.ID.Int64()
	if err != nil || id <= 0 {
		return ErrInvalidLogin
	}
	return s.login(ctx, id, claims.Name, claims.Picture, transfer)
}

func (s *Service) FinishMiniApp(ctx context.Context, rawInitData string, transfer bool) error {
	if !s.modes().TelegramMiniApp {
		return ErrMiniAppUnavailable
	}
	if strings.TrimSpace(rawInitData) == "" {
		return ErrInvalidInitData
	}
	params, err := url.ParseQuery(rawInitData)
	if err != nil {
		return ErrInvalidInitData
	}
	for _, values := range params {
		if len(values) != 1 {
			return ErrInvalidInitData
		}
	}
	if err := initdata.Validate(rawInitData, s.config.BotToken, 0); err != nil {
		return ErrInvalidInitData
	}
	data, err := initdata.Parse(rawInitData)
	if err != nil || data.User.ID <= 0 || data.AuthDateRaw <= 0 || data.Hash == "" {
		return ErrInvalidInitData
	}
	digest := sha256.Sum256([]byte(data.Hash))
	if s.IsMiniAppSession(ctx) && s.Sessions.GetString(ctx, "auth.exchange") == string(digest[:]) {
		return nil
	}
	now := time.Now()
	expires := data.AuthDate().Add(s.miniAppMaxAge())
	if !now.Before(expires) || data.AuthDate().After(now.Add(30*time.Second)) {
		return ErrExpiredInitData
	}
	if _, err := s.garage.Database().ExecContext(ctx, "DELETE FROM miniapp_exchanges WHERE expires_at <= ?", now.Unix()); err != nil {
		return err
	}
	res, err := s.garage.Database().ExecContext(ctx, "INSERT INTO miniapp_exchanges VALUES (?, ?) ON CONFLICT DO NOTHING", digest[:], expires.Unix())
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrInvalidInitData
	}
	displayName := strings.TrimSpace(strings.TrimSpace(data.User.FirstName) + " " + strings.TrimSpace(data.User.LastName))
	if displayName == "" {
		displayName = strings.TrimSpace(data.User.Username)
	}
	if err := s.login(ctx, data.User.ID, displayName, data.User.PhotoURL, transfer); err != nil {
		_, cleanupErr := s.garage.Database().ExecContext(context.WithoutCancel(ctx), "DELETE FROM miniapp_exchanges WHERE digest = ?", digest[:])
		return errors.Join(err, cleanupErr)
	}
	s.Sessions.Put(ctx, "auth.exchange", string(digest[:]))
	s.Sessions.Put(ctx, "auth.miniapp", true)
	return nil
}

func (s *Service) IsMiniAppSession(ctx context.Context) bool {
	return s.Sessions.GetBool(ctx, "auth.miniapp")
}
