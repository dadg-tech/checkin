package store

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func inboundDraftCount(t *testing.T, db *Store, carID domain.CarID) int {
	t.Helper()
	return migrationValue[int](t, db, `SELECT COUNT(*) FROM inbound_email_drafts WHERE car_id = ?`, carID)
}

func TestInboundEmailArchiveClearsAliasAndDrafts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(ctx, 301, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	now := time.Now()
	if _, err := db.IssueInboundEmailAlias(ctx, scope, "chk-archive", now); err != nil {
		t.Fatal(err)
	}
	if _, created, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, LocalPart: "chk-archive", Fingerprint: "f1",
		Date: "2026-12-16", AmountKopecks: 10000, Category: domain.Other,
	}, now); err != nil || !created {
		t.Fatalf("create draft: %v %v", created, err)
	}
	if err := db.ArchiveCar(ctx, scope.UserID, scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.InboundEmailAlias(ctx, scope); !errors.Is(err, ErrNotFound) {
		t.Fatalf("alias after archive: %v", err)
	}
	if count := inboundDraftCount(t, db, scope.CarID); count != 0 {
		t.Fatalf("drafts after archive = %d", count)
	}
}

func TestInboundEmailDraftRejectsRotatedAlias(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(ctx, 302, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	now := time.Now()
	if _, err := db.IssueInboundEmailAlias(ctx, scope, "chk-old", now); err != nil {
		t.Fatal(err)
	}
	old, created, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, LocalPart: "chk-old", Fingerprint: "old",
		Date: "2026-12-16", AmountKopecks: 10000, Category: domain.Other,
	}, now)
	if err != nil || !created || old.CallbackToken == "" {
		t.Fatalf("draft on old alias: %+v %v %v", old, created, err)
	}
	if _, err := db.IssueInboundEmailAlias(ctx, scope, "chk-new", now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	if alias, err := db.InboundEmailAlias(ctx, scope); err != nil || alias.LastReceivedAt != nil {
		t.Fatalf("rotated alias = %+v, %v", alias, err)
	}
	if _, _, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, LocalPart: "chk-old", Fingerprint: "late",
		Date: "2026-12-16", AmountKopecks: 10000, Category: domain.Other,
	}, now.Add(2*time.Minute)); !errors.Is(err, ErrNotFound) {
		t.Fatalf("draft on rotated alias = %v", err)
	}
	alias, err := db.InboundEmailAlias(ctx, scope)
	if err != nil || alias.LastReceivedAt != nil {
		t.Fatalf("rejected draft stamped new alias: %+v, %v", alias, err)
	}
	if count := inboundDraftCount(t, db, scope.CarID); count != 1 {
		t.Fatalf("drafts after rejected insert = %d", count)
	}
	current, created, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, LocalPart: "chk-new", Fingerprint: "new",
		Date: "2026-12-16", AmountKopecks: 20000, Category: domain.Other,
	}, now.Add(3*time.Minute))
	if err != nil || !created || current.CallbackToken == "" || current.CallbackToken == old.CallbackToken {
		t.Fatalf("draft on new alias: %+v %v %v", current, created, err)
	}
	if alias, err := db.InboundEmailAlias(ctx, scope); err != nil || alias.LastReceivedAt == nil {
		t.Fatalf("new alias last_received_at = %+v, %v", alias, err)
	}
}

func TestHistoryTransferClearsSellerInboundEmail(t *testing.T) {
	t.Parallel()
	db, seller := historySeller(t)
	ctx := t.Context()
	now := time.Now()
	if _, err := db.IssueInboundEmailAlias(ctx, seller, "chk-seller", now); err != nil {
		t.Fatal(err)
	}
	if _, created, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: seller.CarID, UserID: seller.UserID, LocalPart: "chk-seller", Fingerprint: "seller-f1",
		Date: "2026-12-16", AmountKopecks: 10000, Category: domain.Other,
	}, now); err != nil || !created {
		t.Fatalf("create seller draft: %v %v", created, err)
	}
	if _, _, err := db.ForCar(seller).CreateReading(ctx, 14000, "2024-04-10"); err != nil {
		t.Fatal(err)
	}
	buyer, err := db.EnsureUserWithDefaultCar(ctx, 303, "Покупатель")
	if err != nil {
		t.Fatal(err)
	}
	token := offerHistory(t, db, seller)
	if _, err := db.AcceptHistoryTransfer(ctx, buyer.ID, token); err != nil {
		t.Fatal(err)
	}
	if _, err := db.InboundEmailAlias(ctx, seller); !errors.Is(err, ErrNotFound) {
		t.Fatalf("seller alias after transfer: %v", err)
	}
	if count := inboundDraftCount(t, db, seller.CarID); count != 0 {
		t.Fatalf("seller drafts after transfer = %d", count)
	}
}

func TestConfirmInboundFuelDraftMarksTankUnknown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	user, err := db.EnsureUserWithDefaultCar(ctx, 304, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	scope := migrationActiveCar(t, db, user.ID)
	now := time.Now()
	if _, err := db.IssueInboundEmailAlias(ctx, scope, "chk-fuel", now); err != nil {
		t.Fatal(err)
	}
	liters := int64(42500)
	draft, created, err := db.CreateInboundEmailDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, LocalPart: "chk-fuel", Fingerprint: "fuel",
		Date: "2026-12-16", AmountKopecks: 255050, Category: domain.Fuel, LitersMilli: &liters,
	}, now)
	if err != nil || !created {
		t.Fatalf("create fuel draft: %+v %v %v", draft, created, err)
	}
	saved, created, err := db.ForCar(scope).ConfirmInboundDraft(ctx, draft.ID)
	if err != nil || !created || saved.TankStatus != domain.TankUnknown || saved.IsFullTank {
		t.Fatalf("confirmed fuel draft = %+v, created=%v, err=%v", saved, created, err)
	}
}
