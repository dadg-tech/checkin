package access

import (
	"context"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"github.com/go-telegram/bot/models"
)

func TestMemberAllowed(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   *models.ChatMember
		want bool
	}{
		{"creator", &models.ChatMember{Type: models.ChatMemberTypeOwner}, true},
		{"administrator", &models.ChatMember{Type: models.ChatMemberTypeAdministrator}, true},
		{"member", &models.ChatMember{Type: models.ChatMemberTypeMember}, true},
		{"restricted member", &models.ChatMember{Type: models.ChatMemberTypeRestricted, Restricted: &models.ChatMemberRestricted{IsMember: true}}, true},
		{"restricted left", &models.ChatMember{Type: models.ChatMemberTypeRestricted, Restricted: &models.ChatMemberRestricted{IsMember: false}}, false},
		{"left", &models.ChatMember{Type: models.ChatMemberTypeLeft}, false},
		{"kicked", &models.ChatMember{Type: models.ChatMemberTypeBanned}, false},
		{"nil", nil, false},
	}
	for _, tc := range cases {
		if got := MemberAllowed(tc.in); got != tc.want {
			t.Fatalf("%s = %v", tc.name, got)
		}
	}
}

type scriptedChecker struct {
	mu      sync.Mutex
	calls   atomic.Int32
	started chan struct{}
	release chan struct{}
	member  bool
	err     error
	block   bool
}

func (s *scriptedChecker) Member(context.Context, int64) (bool, error) {
	n := s.calls.Add(1)
	if s.block && n == 1 {
		close(s.started)
		<-s.release
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.member, s.err
}

func openGate(t *testing.T, checker MemberChecker, ttl time.Duration) (*Gate, *store.Store) {
	t.Helper()
	db := storetest.Open(t, t.TempDir()+"/checkin.sqlite")
	db.SetOwnerTelegramID(1)
	db.SetWhitelistTelegramIDs([]int64{7})
	gate := NewGate(db, Config{
		ChatID: 100, OwnerTelegramID: 1,
		TributeURL: "https://tribute.example/club", TTL: ttl, Checker: checker,
		Now: func() time.Time { return time.Date(2026, 12, 12, 12, 0, 0, 0, time.UTC) },
	})
	return gate, db
}

func TestSyncUsesCacheWithinTTLAndSingleflight(t *testing.T) {
	t.Parallel()
	checker := &scriptedChecker{member: true, started: make(chan struct{}), release: make(chan struct{}), block: true}
	gate, db := openGate(t, checker, 15*time.Minute)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 50, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	if err = db.SaveChannelMember(ctx, 50, true, gate.stamp()); err != nil {
		t.Fatal(err)
	}
	if err = gate.EnsureFresh(ctx, user.ID); err != nil || checker.calls.Load() != 0 {
		t.Fatalf("fresh cache called telegram: calls=%d err=%v", checker.calls.Load(), err)
	}

	stale := time.Date(2026, 12, 12, 11, 0, 0, 0, time.UTC).Format(time.RFC3339Nano)
	if err := db.SaveChannelMember(ctx, 50, false, stale); err != nil {
		t.Fatal(err)
	}
	left := make(chan error, 1)
	right := make(chan error, 1)
	go func() { _, err := gate.sync(ctx, 50, false); left <- err }()
	<-checker.started
	go func() { _, err := gate.sync(ctx, 50, false); right <- err }()
	close(checker.release)
	if err := errors.Join(<-left, <-right); err != nil {
		t.Fatal(err)
	}
	if checker.calls.Load() != 1 {
		t.Fatalf("telegram calls = %d, want 1", checker.calls.Load())
	}
	user, err = db.UserByTelegram(ctx, 50)
	if err != nil || !user.ChannelMember || user.Access.Status != domain.AccessClubMember {
		t.Fatalf("cache after refresh = %+v %v", user, err)
	}
}

func TestBackgroundWriteUsesCurrentMembership(t *testing.T) {
	t.Parallel()
	gate, db := openGate(t, &scriptedChecker{member: false}, time.Minute)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 50, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	if err = db.SaveChannelMember(ctx, 50, true, "2026-12-12T10:00:00Z"); err != nil {
		t.Fatal(err)
	}
	if ok, err := gate.AllowsWrite(ctx, user.ID); ok || err != nil {
		t.Fatalf("expired membership allows write = %v, err = %v", ok, err)
	}
}

func TestFailSafeKeepsCacheAndRejectsUnknownAccount(t *testing.T) {
	t.Parallel()
	checker := &scriptedChecker{err: ErrMembershipUnavailable}
	gate, db := openGate(t, checker, time.Minute)
	ctx := t.Context()
	if _, err := db.EnsureUserWithDefaultCar(ctx, 50, "Участник"); err != nil {
		t.Fatal(err)
	}
	if err := db.SaveChannelMember(ctx, 50, true, "2026-12-12T10:00:00Z"); err != nil {
		t.Fatal(err)
	}
	user, err := gate.Admit(ctx, 50, "Участник", "", false)
	if err != nil || !user.ChannelMember || user.Access.Status != domain.AccessClubMember {
		t.Fatalf("existing user dropped: %+v %v", user, err)
	}
	if _, err = gate.Admit(ctx, 99, "Новый", "", false); !errors.Is(err, ErrMembershipUnavailable) {
		t.Fatalf("new user err = %v", err)
	}
	if _, err = db.UserByTelegram(ctx, 99); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("unknown account was created: %v", err)
	}
}

func TestRefreshRateLimitAndChatMemberUpdate(t *testing.T) {
	t.Parallel()
	checker := &scriptedChecker{member: true}
	gate, db := openGate(t, checker, time.Minute)
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, 50, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	if err = gate.Refresh(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	if err = gate.Refresh(ctx, user.ID); !errors.Is(err, ErrRefreshLimited) {
		t.Fatalf("second refresh = %v", err)
	}
	if checker.calls.Load() != 1 {
		t.Fatalf("calls = %d", checker.calls.Load())
	}
	if err = gate.ApplyChatMember(ctx, 100, 50, false); err != nil {
		t.Fatal(err)
	}
	user, err = db.User(ctx, user.ID)
	if err != nil || user.ChannelMember || user.Access.CheckedAt == nil {
		t.Fatalf("chat_member update = %+v %v", user, err)
	}
	checker.mu.Lock()
	checker.member = false
	checker.mu.Unlock()
	if _, err = gate.Admit(ctx, 80, "Гость", "", false); !errors.Is(err, ErrAccessRequired) {
		t.Fatalf("outsider = %v", err)
	}
	if _, err = db.UserByTelegram(ctx, 80); !errors.Is(err, store.ErrNotFound) {
		t.Fatal("outsider account was created")
	}
}

func TestAdmitWhitelistOwnerAndInviteWithoutCascade(t *testing.T) {
	t.Parallel()
	checker := &scriptedChecker{err: ErrMembershipUnavailable}
	gate, db := openGate(t, checker, time.Minute)
	ctx := t.Context()
	if _, err := gate.Admit(ctx, 1, "Владелец", "unknown", false); !errors.Is(err, store.ErrInviteInvalid) {
		t.Fatalf("unknown invite returned %v", err)
	}
	owner, err := gate.Admit(ctx, 1, "Владелец", "", false)
	if err != nil || owner.Access.Source != domain.AccessSourceOwner || owner.CarLimit != domain.UnlimitedCarLimit {
		t.Fatalf("owner = %+v %v", owner, err)
	}
	listed, err := gate.Admit(ctx, 7, "Список", "", false)
	if err != nil || listed.Access.Source != domain.AccessSourceWhitelist || !listed.Whitelisted {
		t.Fatalf("whitelist = %+v %v", listed, err)
	}
	var dbWhitelisted int
	if err := db.DB.QueryRowContext(ctx, `SELECT whitelisted FROM users WHERE telegram_id = 7`).Scan(&dbWhitelisted); err != nil || dbWhitelisted != 0 {
		t.Fatalf("env whitelist mutated users.whitelisted = %d, err = %v", dbWhitelisted, err)
	}
	invites, err := store.NewInvitations(db, 1, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	issued, err := invites.Create(ctx, owner.ID, "one")
	if err != nil {
		t.Fatal(err)
	}
	_, code, ok := strings.Cut(issued.URL, "inv_")
	if !ok {
		t.Fatal(issued.URL)
	}
	guest, err := gate.Admit(ctx, 80, "Гость", code, false)
	if err != nil || guest.Access.Status != domain.AccessInvitedGuest || guest.CarLimit != 1 {
		t.Fatalf("guest = %+v %v", guest, err)
	}
	if _, err = invites.Create(ctx, guest.ID, "nope"); !errors.Is(err, store.ErrInviteQuota) {
		t.Fatalf("guest invite = %v", err)
	}
	if _, err = invites.Create(ctx, listed.ID, "nope"); !errors.Is(err, store.ErrInviteQuota) {
		t.Fatalf("whitelist invite = %v", err)
	}
	if err := gate.EnsureFresh(ctx, guest.ID); err != nil || checker.calls.Load() != 0 {
		t.Fatalf("owner, whitelist and invite should work offline, calls=%d err=%v", checker.calls.Load(), err)
	}
	loggedIn, err := gate.AdmitLogin(ctx, 80, "Гость")
	if err != nil || loggedIn.Access.Status != domain.AccessInvitedGuest || loggedIn.ID != guest.ID {
		t.Fatalf("Telegram failure blocked invited guest login = %+v %v", loggedIn, err)
	}
	if err = gate.ApplyChatMember(ctx, 100, 80, true); err != nil {
		t.Fatal(err)
	}
	club, err := db.User(ctx, guest.ID)
	if err != nil || club.Access.Source != domain.AccessSourceChannel || club.CarLimit != domain.ClubCarLimit {
		t.Fatalf("guest upgrade = %+v %v", club, err)
	}
	friend, err := invites.Create(ctx, guest.ID, "a")
	if err != nil {
		t.Fatal(err)
	}
	_, code, ok = strings.Cut(friend.URL, "inv_")
	if !ok {
		t.Fatal(friend.URL)
	}
	invited, err := gate.Admit(ctx, 81, "Друг", code, false)
	if err != nil || invited.Access.Status != domain.AccessInvitedGuest {
		t.Fatalf("friend = %+v %v", invited, err)
	}
	second, err := invites.Create(ctx, guest.ID, "b")
	if err != nil {
		t.Fatal(err)
	}
	if err = db.RevokeInvite(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = invites.Create(ctx, guest.ID, "c"); !errors.Is(err, store.ErrInviteQuota) {
		t.Fatalf("issued third lifetime invitation: %v", err)
	}
	if err = gate.ApplyChatMember(ctx, 100, 80, false); err != nil {
		t.Fatal(err)
	}
	former, err := db.User(ctx, guest.ID)
	if err != nil || former.Access.Status != domain.AccessReadOnly {
		t.Fatalf("expired subscription = %+v %v", former, err)
	}
	invited, err = db.User(ctx, invited.ID)
	if err != nil || invited.Access.Status != domain.AccessInvitedGuest {
		t.Fatalf("guest after inviter left the channel = %+v %v", invited.Access, err)
	}
}

func TestAnyChannelAndMembershipUpdates(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	channel := &scriptedChecker{err: ErrMembershipUnavailable}
	chat := &scriptedChecker{member: true}
	db := storetest.Open(t, t.TempDir()+"/checkin.sqlite")
	gate := NewGate(db, Config{
		Channels: map[int64]MemberChecker{-100: channel, -200: chat},
	})
	user, err := gate.AdmitLogin(ctx, 88, "Участник")
	if err != nil || user.Access.Source != domain.AccessSourceChannel || user.CarLimit != 5 {
		t.Fatalf("second channel should allow entry: %+v %v", user, err)
	}
	check := func(chatID int64, joined, writable bool) {
		t.Helper()
		if err := gate.ApplyChatMember(ctx, chatID, 88, joined); err != nil {
			t.Fatal(err)
		}
		if got, err := gate.AllowsWrite(ctx, user.ID); err != nil || got != writable {
			t.Fatalf("chat %d joined=%t: allowsWrite=%t err=%v", chatID, joined, got, err)
		}
	}
	check(-300, false, true) // unrelated event
	check(-100, false, true) // still in the chat
	check(-200, false, true) // other channel unavailable, use grace
	channel.mu.Lock()
	channel.err = nil
	channel.mu.Unlock()
	check(-200, false, false) // both memberships definitively ended
	check(-100, true, true)
}

func TestGuestLoginAfterJoiningWithoutChatMember(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	checker := &scriptedChecker{}
	gate, db := openGate(t, checker, DefaultTTL)
	guest, err := db.EnsureDevGuest(ctx, 88, "Гость")
	if err != nil {
		t.Fatal(err)
	}
	user, err := gate.AdmitLogin(ctx, guest.TelegramID, "Гость")
	if err != nil || user.Access.Status != domain.AccessInvitedGuest || user.Access.CheckedAt == nil {
		t.Fatalf("guest before joining = %+v, %v", user, err)
	}
	checker.member = true
	user, err = gate.AdmitLogin(ctx, guest.TelegramID, "Гость")
	if err != nil || user.ID != guest.ID || user.Access.Source != domain.AccessSourceChannel ||
		user.CarLimit != 5 || user.InvitesLeft == nil || *user.InvitesLeft != 2 {
		t.Fatalf("guest within negative cache TTL = %+v, %v", user, err)
	}
}

func TestManualRecheckReportsUnavailableWithoutLosingGarage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	gate, db := openGate(t, &scriptedChecker{err: ErrMembershipUnavailable}, DefaultTTL)
	user, err := db.EnsureUserWithDefaultCar(ctx, 88, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	if err := gate.Refresh(ctx, user.ID); !errors.Is(err, ErrMembershipUnavailable) {
		t.Fatalf("failed Telegram lookup reported as successful recheck: %v", err)
	}
	user, err = gate.AdmitLogin(ctx, user.TelegramID, "Участник")
	if err != nil || user.Access.Status != domain.AccessReadOnly || user.ActiveCarCount != 1 {
		t.Fatalf("garage during outage = %+v, %v", user, err)
	}
}

func TestCacheGraceAndLoginAfterRenewal(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	checker := &scriptedChecker{member: true}
	gate, db := openGate(t, checker, 0)
	now := gate.now()
	gate.now = func() time.Time { return now }
	user, err := gate.AdmitLogin(ctx, 88, "Участник")
	if err != nil || !user.Access.AllowsWrite() {
		t.Fatalf("first login: %+v %v", user, err)
	}
	now = now.Add(599 * time.Second)
	if _, err := gate.Admit(ctx, 88, "Участник", "", false); err != nil || checker.calls.Load() != 1 {
		t.Fatalf("bot message ignored cached grant: %v calls=%d", err, checker.calls.Load())
	}
	checker.err = context.DeadlineExceeded
	now = now.Add(time.Second)
	if ok, err := gate.AllowsWrite(ctx, user.ID); !ok || err != nil || checker.calls.Load() != 2 {
		t.Fatalf("first timeout: allowsWrite=%t err=%v calls=%d", ok, err, checker.calls.Load())
	}
	cache, err := db.ChannelCache(ctx, 88)
	if err != nil || cache.CheckedAt != *user.Access.CheckedAt {
		t.Fatalf("timeout must not extend grace: %+v %v", cache, err)
	}
	now = now.Add(24*time.Hour - 10*time.Minute)
	if ok, err := gate.AllowsWrite(ctx, user.ID); ok || err != nil {
		t.Fatalf("expired grace: allowsWrite=%t err=%v", ok, err)
	}
	checker.err = nil
	user, err = gate.AdmitLogin(ctx, 88, "Участник")
	if err != nil || !user.Access.AllowsWrite() {
		t.Fatalf("login after renewal: %+v %v", user, err)
	}
	if err := gate.Refresh(ctx, user.ID); err != nil {
		t.Fatal(err)
	}
	now = now.Add(9 * time.Second)
	if err := gate.Refresh(ctx, user.ID); !errors.Is(err, ErrRefreshLimited) {
		t.Fatalf("refresh after 9 seconds: %v", err)
	}
	now = now.Add(time.Second)
	if err := gate.Refresh(ctx, user.ID); err != nil {
		t.Fatalf("refresh after 10 seconds: %v", err)
	}
}

func TestChatMemberSupersedesPendingCheck(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	checker := &scriptedChecker{member: true, block: true, started: make(chan struct{}), release: make(chan struct{})}
	gate, db := openGate(t, checker, 0)
	user, err := db.EnsureUserWithDefaultCar(ctx, 88, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- gate.Refresh(ctx, user.ID) }()
	<-checker.started
	err = gate.ApplyChatMember(ctx, 100, 88, false)
	close(checker.release)
	if err := errors.Join(err, <-done); err != nil {
		t.Fatal(err)
	}
	if ok, err := gate.AllowsWrite(ctx, user.ID); ok || err != nil {
		t.Fatalf("stale in-flight answer overrode leave: write=%t err=%v", ok, err)
	}
}

func TestRefreshPrunesExpiredCooldowns(t *testing.T) {
	now := time.Now()
	g := NewGate(nil, Config{RefreshInterval: time.Second, Now: func() time.Time { return now }})
	if err := g.beginRefresh(1); err != nil {
		t.Fatal(err)
	}
	now = now.Add(500 * time.Millisecond)
	if err := g.beginRefresh(2); err != nil {
		t.Fatal(err)
	}
	now = now.Add(500 * time.Millisecond)
	if err := g.beginRefresh(2); !errors.Is(err, ErrRefreshLimited) {
		t.Fatalf("active cooldown returned %v", err)
	}
	if _, exists := g.lastRefresh[1]; exists || len(g.lastRefresh) != 1 {
		t.Fatalf("unexpected cooldown entries: %v", g.lastRefresh)
	}
	if err := g.beginRefresh(1); err != nil {
		t.Fatalf("expired user could not refresh: %v", err)
	}
}
