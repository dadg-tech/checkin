package access

import (
	"context"
	"errors"
	"log/slog"
	"net"
	"strconv"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"golang.org/x/sync/singleflight"
)

const (
	DefaultTTL             = 10 * time.Minute
	DefaultRefreshInterval = 10 * time.Second
	membershipGrace        = 24 * time.Hour
	telegramTimeout        = 4 * time.Second
)

var (
	ErrMembershipUnavailable = errors.New("telegram membership unavailable")
	ErrAccessRequired        = errors.New("club access required")
	ErrRefreshLimited        = errors.New("access refresh limited")
)

type MemberChecker interface {
	// Member reports whether telegramID may use the club channel.
	// ErrMembershipUnavailable means the answer is unknown.
	Member(ctx context.Context, telegramID int64) (bool, error)
}

type Gate struct {
	store         *store.Store
	channels      map[int64]MemberChecker
	ownerID       int64
	tributeURL    string
	checkoutReady func() bool
	ttl           time.Duration
	refreshEvery  time.Duration
	now           func() time.Time
	mu            sync.Mutex
	lastRefresh   map[domain.UserID]time.Time
	flight        singleflight.Group
}

type Config struct {
	Channels        map[int64]MemberChecker
	ChatID          int64 // Single-channel shorthand with Checker.
	OwnerTelegramID int64
	TributeURL      string
	CheckoutReady   func() bool
	TTL             time.Duration
	RefreshInterval time.Duration
	Checker         MemberChecker
	Now             func() time.Time
}

func NewGate(db *store.Store, config Config) *Gate {
	if config.TTL <= 0 {
		config.TTL = DefaultTTL
	}
	if config.RefreshInterval <= 0 {
		config.RefreshInterval = DefaultRefreshInterval
	}
	if config.Now == nil {
		config.Now = time.Now
	}
	if len(config.Channels) == 0 && (config.Checker != nil || config.ChatID != 0) {
		config.Channels = map[int64]MemberChecker{config.ChatID: config.Checker}
	}
	return &Gate{
		store: db, channels: config.Channels,
		ownerID: config.OwnerTelegramID, tributeURL: config.TributeURL,
		checkoutReady: config.CheckoutReady,
		ttl:           config.TTL, refreshEvery: config.RefreshInterval, now: config.Now,
		lastRefresh: map[domain.UserID]time.Time{},
	}
}

func (g *Gate) TributeURL() string {
	if g == nil || len(g.channels) == 0 || (g.checkoutReady != nil && !g.checkoutReady()) {
		return ""
	}
	return g.tributeURL
}

func (g *Gate) Locked(telegramID int64) bool {
	return g != nil && (telegramID == g.ownerID || g.store.IsWhitelistLocked(telegramID))
}

type membership struct {
	Member      bool
	CheckedAt   string
	Unavailable bool
}

func (g *Gate) Admit(ctx context.Context, telegramID int64, name, code string, dev bool) (domain.User, error) {
	if telegramID <= 0 {
		return domain.User{}, store.ErrNotFound
	}
	if dev {
		return g.store.EnsureDevGuest(ctx, telegramID, name)
	}
	return g.admit(ctx, telegramID, name, code, false)
}

// AdmitLogin rechecks new and renewed subscriptions on sign-in even if the bot
// hasn't delivered the join event yet. Ordinary bot messages use the cache.
func (g *Gate) AdmitLogin(ctx context.Context, telegramID int64, name string) (domain.User, error) {
	if telegramID <= 0 {
		return domain.User{}, store.ErrNotFound
	}
	return g.admit(ctx, telegramID, name, "", true)
}

func (g *Gate) admit(ctx context.Context, telegramID int64, name, code string, login bool) (domain.User, error) {
	kind := ""
	if code != "" {
		var kindErr error
		kind, kindErr = g.store.ClassifyInvite(ctx, code)
		if kindErr != nil {
			return domain.User{}, kindErr
		}
		if kind == "" {
			return domain.User{}, store.ErrInviteInvalid
		}
	}
	cached, err := g.store.UserByTelegram(ctx, telegramID)
	exists := err == nil
	if !exists && !errors.Is(err, store.ErrNotFound) {
		return domain.User{}, err
	}
	localGrant := g.Locked(telegramID) || cached.Whitelisted
	var result membership
	// Issued invitations work during Telegram outages. An invited guest can
	// still upgrade on chat_member, login, or an explicit membership check.
	if !localGrant && (exists || kind == "") && (login || cached.Access.Status != domain.AccessInvitedGuest) {
		result, err = g.sync(ctx, telegramID, login && exists && !cached.ChannelMember)
		if err != nil {
			return domain.User{}, err
		}
	}
	var user domain.User
	switch {
	case localGrant || result.Member:
		user, err = g.store.EnsureUserWithDefaultCar(ctx, telegramID, name)
		if err == nil && kind == "family" {
			user, err = g.store.AdmitGarageMember(ctx, telegramID, name, code)
		}
	case kind == "family":
		user, err = g.store.AdmitGarageMember(ctx, telegramID, name, code)
	case code != "":
		user, err = g.store.AdmitTelegramUser(ctx, telegramID, name, code)
	case exists:
		user, err = g.store.EnsureUserWithDefaultCar(ctx, telegramID, name)
	default:
		return domain.User{}, ErrAccessRequired
	}
	if err != nil {
		return domain.User{}, err
	}
	if !exists && result.Member {
		// The first live check preceded account creation. A chat_member
		// update may already have populated the new account's cache.
		if _, saveErr := g.store.SaveChannelMemberIfUnchanged(ctx, telegramID, true, result.CheckedAt, store.ChannelCache{Exists: true}); saveErr != nil {
			return domain.User{}, saveErr
		}
		user, err = g.store.User(ctx, user.ID)
	}
	if err == nil {
		user.Access.TributeURL = g.TributeURL()
	}
	return user, err
}

func (g *Gate) EnsureFresh(ctx context.Context, userID domain.UserID) error {
	if g == nil || len(g.channels) == 0 {
		return nil
	}
	user, err := g.store.User(ctx, userID)
	if err != nil {
		return err
	}
	if user.TelegramID <= 0 || g.Locked(user.TelegramID) || user.Whitelisted || user.Access.Status == domain.AccessInvitedGuest {
		return nil
	}
	_, err = g.sync(ctx, user.TelegramID, false)
	if errors.Is(err, ErrMembershipUnavailable) {
		return nil
	}
	return err
}

func (g *Gate) Refresh(ctx context.Context, userID domain.UserID) error {
	if g == nil {
		return nil
	}
	if err := g.beginRefresh(userID); err != nil {
		return err
	}
	user, err := g.store.User(ctx, userID)
	if err != nil {
		return err
	}
	if user.TelegramID <= 0 || g.Locked(user.TelegramID) || user.Whitelisted {
		return nil
	}
	result, err := g.sync(ctx, user.TelegramID, true)
	// A manual recheck must distinguish a Telegram outage from a confirmed
	// absence, even when ordinary access can use the cached decision.
	if result.Unavailable {
		return ErrMembershipUnavailable
	}
	return err
}

func (g *Gate) beginRefresh(userID domain.UserID) error {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.now()
	for id, last := range g.lastRefresh {
		if now.Sub(last) >= g.refreshEvery {
			delete(g.lastRefresh, id)
		}
	}
	if _, ok := g.lastRefresh[userID]; ok {
		return ErrRefreshLimited
	}
	g.lastRefresh[userID] = now
	return nil
}

func (g *Gate) AllowsWrite(ctx context.Context, userID domain.UserID) (bool, error) {
	if err := g.EnsureFresh(ctx, userID); err != nil {
		return false, err
	}
	user, err := g.store.User(ctx, userID)
	if err != nil {
		return false, err
	}
	return user.Access.AllowsWrite(), nil
}

func (g *Gate) ApplyChatMember(ctx context.Context, chatID, telegramID int64, member bool) (err error) {
	if g == nil || chatID == 0 || telegramID <= 0 {
		return nil
	}
	if _, ok := g.channels[chatID]; !ok {
		return nil
	}
	// Verify delivery even before a user signs up, without logging identifiers.
	defer func() {
		if err == nil {
			slog.Info("telegram club chat_member processed")
		}
	}()
	if g.Locked(telegramID) {
		return nil
	}
	if !member && len(g.channels) > 1 {
		// A leave only revokes access if there is no other active channel.
		cache, err := g.store.ChannelCache(ctx, telegramID)
		if err != nil || !cache.Exists {
			return err
		}
		_, err = g.check(ctx, telegramID, cache, chatID)
		return err
	}
	return g.store.SaveChannelMember(ctx, telegramID, member, g.stamp())
}

func (g *Gate) sync(ctx context.Context, telegramID int64, force bool) (membership, error) {
	key := strconv.FormatInt(telegramID, 10)
	if force {
		key += ":force"
	}
	value, err, _ := g.flight.Do(key, func() (any, error) {
		return g.syncOne(ctx, telegramID, force)
	})
	if err != nil {
		return membership{}, err
	}
	return value.(membership), nil
}

func (g *Gate) syncOne(ctx context.Context, telegramID int64, force bool) (membership, error) {
	cache, err := g.store.ChannelCache(ctx, telegramID)
	if err != nil {
		return membership{}, err
	}
	if len(g.channels) == 0 || (!force && cache.Exists && g.within(cache.CheckedAt, g.ttl)) {
		return membership{Member: cache.Member, CheckedAt: cache.CheckedAt}, nil
	}
	return g.check(ctx, telegramID, cache, 0)
}

func (g *Gate) check(ctx context.Context, telegramID int64, cache store.ChannelCache, leftChatID int64) (membership, error) {
	callCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), telegramTimeout)
	defer cancel()
	member, lookupErr := g.memberOfAny(callCtx, telegramID, leftChatID)
	if lookupErr != nil {
		if !Unavailable(lookupErr) {
			return membership{}, lookupErr
		}
		grace := cache.Member && g.within(cache.CheckedAt, membershipGrace)
		slog.Warn("Telegram club membership unavailable", "using_cached_grant", grace)
		if !cache.Exists {
			return membership{}, ErrMembershipUnavailable
		}
		if !cache.Member || grace {
			return membership{Member: cache.Member, CheckedAt: cache.CheckedAt, Unavailable: true}, nil
		}
		// After the grace period, keep the garage available for reading.
		member = false
	}
	at := g.stamp()
	if cache.Exists {
		// A chat_member event received while getChatMember was in flight
		// supersedes the response, even if the event confirmed the old value.
		saved, err := g.store.SaveChannelMemberIfUnchanged(ctx, telegramID, member, at, cache)
		if err != nil {
			return membership{}, err
		}
		if !saved {
			current, err := g.store.ChannelCache(ctx, telegramID)
			return membership{Member: current.Member, CheckedAt: current.CheckedAt}, err
		}
	}
	return membership{Member: member, CheckedAt: at, Unavailable: lookupErr != nil}, nil
}

// Check in parallel so a slow or unavailable channel cannot hide a valid
// membership in another. A negative answer needs all channels to agree.
func (g *Gate) memberOfAny(ctx context.Context, telegramID, leftChatID int64) (bool, error) {
	type result struct {
		member bool
		err    error
	}
	replies := make(chan result, len(g.channels))
	count := 0
	for id, checker := range g.channels {
		if checker == nil || (leftChatID != 0 && id == leftChatID) {
			continue
		}
		if len(g.channels) == 1 {
			return checker.Member(ctx, telegramID)
		}
		count++
		go func() {
			member, err := checker.Member(ctx, telegramID)
			replies <- result{member, err}
		}()
	}
	var unknown error
	for range count {
		reply := <-replies
		if reply.err != nil {
			unknown = reply.err
		} else if reply.member {
			return true, nil
		}
	}
	return false, unknown
}

func (g *Gate) within(checkedAt string, duration time.Duration) bool {
	checked, err := time.Parse(time.RFC3339Nano, checkedAt)
	if err != nil {
		return false
	}
	age := g.now().Sub(checked)
	return age >= 0 && age < duration
}

func (g *Gate) stamp() string {
	return g.now().UTC().Format(time.RFC3339Nano)
}

func Unavailable(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, ErrMembershipUnavailable) {
		return true
	}
	var netErr net.Error
	if errors.As(err, &netErr) && netErr.Timeout() {
		return true
	}
	var op *net.OpError
	if errors.As(err, &op) {
		return true
	}
	message := err.Error()
	if strings.Contains(message, "error response from telegram") {
		for field := range strings.FieldsSeq(message) {
			code, convErr := strconv.Atoi(field)
			if convErr == nil && code >= 500 {
				return true
			}
		}
	}
	return false
}
