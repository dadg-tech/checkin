package store

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestInviteQuotaAndConcurrentRedemption(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	admin, err := db.EnsureUserWithDefaultCar(ctx, 100, "")
	if err != nil {
		t.Fatal(err)
	}
	svc, err := NewInvitations(db, 100, "@garage_test_bot")
	if err != nil {
		t.Fatal(err)
	}
	var link IssuedInvite
	for i := range 3 {
		link, err = svc.Create(ctx, admin.ID, fmt.Sprint(i))
		if err != nil || link.Quota != nil || link.Remaining != nil {
			t.Fatalf("admin invite: %+v, %v", link, err)
		}
	}
	code, ok := strings.CutPrefix(link.URL, "https://t.me/garage_test_bot?start=inv_")
	if !ok || code == "" {
		t.Fatal(link.URL)
	}
	if _, err := db.AdmitTelegramUser(ctx, 100, "", code); err != nil {
		t.Fatal(err)
	}
	type result struct {
		id  int64
		err error
	}
	results := make(chan result, 2)
	for _, id := range []int64{200, 300} {
		go func() { _, err := db.AdmitTelegramUser(ctx, id, "", code); results <- result{id, err} }()
	}
	winner, loser := <-results, <-results
	if winner.err != nil {
		winner, loser = loser, winner
	}
	if winner.err != nil || !errors.Is(loser.err, ErrInviteInvalid) {
		t.Fatalf("redemption: %v / %v", winner.err, loser.err)
	}
	if _, err := db.AdmitTelegramUser(ctx, loser.id, "", ""); !errors.Is(err, ErrBetaClosed) {
		t.Fatalf("loser admitted: %v", err)
	}
	member, err := db.AdmitTelegramUser(ctx, winner.id, "", code)
	if err != nil || member.ActiveCarCount != 1 || member.Access.Status != domain.AccessInvitedGuest {
		t.Fatalf("retry: %+v %v", member, err)
	}
	if _, err = svc.Create(ctx, member.ID, "guest"); !errors.Is(err, ErrInviteQuota) {
		t.Fatalf("guest invite = %v", err)
	}
	if err = db.SaveChannelMember(ctx, member.TelegramID, true, domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	issued := make(chan error, 8)
	for i := range 8 {
		go func() { _, err := svc.Create(ctx, member.ID, fmt.Sprint(i)); issued <- err }()
	}
	var count int
	for range 8 {
		if err := <-issued; err == nil {
			count++
		} else if !errors.Is(err, ErrInviteQuota) {
			t.Fatal(err)
		}
	}
	if count != 2 {
		t.Fatalf("issued %d links, want 2", count)
	}
}

func TestSubscriptionInvitationLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	svc, err := NewInvitations(db, 1, "garage_bot")
	if err != nil {
		t.Fatal(err)
	}
	member, err := db.EnsureUserWithDefaultCar(ctx, 100, "Участник")
	if err != nil {
		t.Fatal(err)
	}
	setMembership := func(id int64, member bool) {
		t.Helper()
		if err := db.SaveChannelMember(ctx, id, member, domain.Timestamp()); err != nil {
			t.Fatal(err)
		}
	}
	setMembership(member.TelegramID, true)
	first, err := svc.Create(ctx, member.ID, "http:1")
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.Create(ctx, member.ID, "telegram:2")
	if err != nil {
		t.Fatal(err)
	}
	_, code, _ := strings.Cut(first.URL, "?start=inv_")
	guest, err := db.AdmitTelegramUser(ctx, 200, "Гость", code)
	if err != nil {
		t.Fatal(err)
	}
	if err := db.RevokeInvite(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	setMembership(member.TelegramID, false)
	guest, err = db.User(ctx, guest.ID)
	if err != nil || guest.Access.Role() != "invited_guest" || guest.CarLimit != 1 {
		t.Fatalf("guest after inviter left = %+v, %v", guest, err)
	}
	setMembership(member.TelegramID, true)
	if _, err := svc.Create(ctx, member.ID, "third"); !errors.Is(err, ErrInviteQuota) {
		t.Fatalf("revoke or renewal reset lifetime quota: %v", err)
	}
	history, err := svc.List(ctx, member.ID)
	if err != nil || len(history) != 2 || history[0].ID != second.ID || history[0].RevokedAt == nil ||
		history[1].ID != first.ID || history[1].RedeemedAt == nil {
		t.Fatalf("invitation history = %+v, %v", history, err)
	}
	if history, err := svc.List(ctx, guest.ID); err != nil || history == nil || len(history) != 0 {
		t.Fatalf("another issuer's history = %+v, %v", history, err)
	}
	setMembership(guest.TelegramID, true)
	guest, err = db.User(ctx, guest.ID)
	if err != nil || guest.Access.Role() != "club_member" || guest.CarLimit != 5 || guest.InvitesLeft == nil || *guest.InvitesLeft != 2 {
		t.Fatalf("subscription upgrade = %+v, %v", guest, err)
	}
	for i := 2; i <= guest.CarLimit; i++ {
		if _, err := db.CreateCar(ctx, guest.ID, fmt.Sprintf("Авто %d", i)); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := db.CreateCar(ctx, guest.ID, "Шестая"); !errors.Is(err, ErrCarLimit) {
		t.Fatalf("sixth club car = %v", err)
	}
	setMembership(guest.TelegramID, false)
	guest, err = db.User(ctx, guest.ID)
	if err != nil || guest.Access.Role() != "read_only" || guest.ActiveCarCount != 5 || guest.InvitesLeft == nil || *guest.InvitesLeft != 0 {
		t.Fatalf("expired subscription = %+v, %v", guest, err)
	}
	cars, err := db.Cars(ctx, guest.ID)
	if err != nil || len(cars) != 5 {
		t.Fatalf("expired cars = %+v, %v", cars, err)
	}
	for _, car := range cars {
		if car.WritesAllowed {
			t.Fatalf("expired subscription permits writes for car %d", car.ID)
		}
	}
	summary, err := db.AdminSummary(ctx)
	if err != nil || summary.ReadOnlyUsers != 1 || summary.InvitedGuests != 0 {
		t.Fatalf("admin summary after expiry = %+v, %v", summary, err)
	}
}

func TestSharedSecretsExpireAndAreNotStored(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	db.SetOwnerTelegramID(101)
	car := provisionTestCar(t, db, 101)
	owner := car.scope.UserID
	svc, err := NewInvitations(db, 101, "checkin_bot")
	if err != nil {
		t.Fatal(err)
	}
	friend, err := svc.Create(ctx, owner, "friend")
	if err != nil {
		t.Fatal(err)
	}
	_, code, ok := strings.Cut(friend.URL, "?start=inv_")
	if !ok {
		t.Fatal("missing friend link")
	}
	family, _, err := db.CreateFamilyInvite(ctx, owner, car.scope.CarID, "family")
	if err != nil {
		t.Fatal(err)
	}
	token, err := car.ShareDossier(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var exposed bool
	if err := db.DB.QueryRow(`SELECT EXISTS(SELECT 1 FROM beta_invites WHERE code=?)
		OR EXISTS(SELECT 1 FROM garage_member_invites WHERE code=?)
		OR EXISTS(SELECT 1 FROM dossier_shares WHERE token=?)`, code, family.code, token).Scan(&exposed); err != nil || exposed {
		t.Fatalf("raw link data stored: %v %v", exposed, err)
	}
	before, err := db.FamilyStatus(ctx, owner)
	if err != nil || before.Used != 1 || len(before.Invites) != 1 || before.Invites[0].WithLinks("checkin_bot").URL != "" {
		t.Fatalf("family list: %+v %v", before, err)
	}
	oldInvite := time.Now().UTC().AddDate(0, 0, -8).Format(time.RFC3339)
	migrationExec(t, db, "UPDATE beta_invites SET created_at = ?", oldInvite)
	migrationExec(t, db, "UPDATE garage_member_invites SET created_at = ?", oldInvite)
	migrationExec(t, db, "UPDATE dossier_shares SET created_at = ?", time.Now().UTC().AddDate(0, 0, -31).Format(time.RFC3339))
	if _, err := db.AdmitTelegramUser(ctx, 102, "Guest", code); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("expired beta: %v", err)
	}
	if _, err := db.AdmitGarageMember(ctx, 103, "Editor", family.code); !errors.Is(err, ErrInviteInvalid) {
		t.Fatalf("expired family: %v", err)
	}
	if _, err := db.Dossier(ctx, token, domain.Today()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired dossier: %v", err)
	}
	if active, err := car.DossierActive(ctx); err != nil || active {
		t.Fatalf("expired dossier still active: %v", err)
	}
	if after, err := db.FamilyStatus(ctx, owner); err != nil || after.Used != 0 || len(after.Invites) != 0 {
		t.Fatalf("expired slot: %+v %v", after, err)
	}
}
