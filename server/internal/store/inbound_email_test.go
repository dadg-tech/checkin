package store

import (
	"errors"
	"strings"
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
	car := db.ForCar(scope)
	notice, _, err := db.CreateBankNoticeDraft(ctx, InboundEmailDraftInput{
		CarID: scope.CarID, UserID: scope.UserID, Fingerprint: "notice",
		Date: draft.Date, AmountKopecks: draft.AmountKopecks, Category: domain.Fuel,
	}, now)
	if err != nil {
		t.Fatal(err)
	}
	noticeExpense, created, err := car.ConfirmInboundDraft(ctx, notice.ID)
	if err != nil || !created {
		t.Fatalf("confirm notice: %+v %v", noticeExpense, err)
	}
	history, err := car.BankHistory(ctx, draft.Date, "2026-12-17")
	if err != nil || len(history.Entries) != 2 || history.Entries[0].ExpenseID != saved.ID ||
		!history.Entries[0].Receipt || history.Entries[1].ExpenseID != noticeExpense.ID || history.Entries[1].Receipt {
		t.Fatalf("incorrect receipt provenance: %+v %v", history, err)
	}
	row := domain.BankItem{
		Fingerprint: strings.Repeat("a", 64), Bank: "tbank", Date: "2026-12-17",
		AmountKopecks: draft.AmountKopecks, Category: domain.Fuel, Merchant: "АЗС", LinkExpenseID: noticeExpense.ID,
	}
	var validation *domain.ValidationError
	if _, err := car.ImportBank(ctx, "notice-link", []domain.BankItem{row}); !errors.As(err, &validation) || validation.Field != "linkExpenseId" {
		t.Fatalf("notice qualified for next-day receipt link: %v", err)
	}
	row.LinkExpenseID = saved.ID
	if result, err := car.ImportBank(ctx, "receipt-link", []domain.BankItem{row}); err != nil || result.Batch.Linked != 1 || result.Batch.Imported != 0 {
		t.Fatalf("receipt did not link: %+v %v", result, err)
	}

}

func TestInboundEmailUndoProtectsChangesLinksAndExpiration(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	ctx := t.Context()
	create := func(fingerprint string) InboundEmailDraft {
		t.Helper()
		draft, created, err := db.CreateBankNoticeDraft(ctx, InboundEmailDraftInput{
			CarID: car.scope.CarID, UserID: car.scope.UserID, Fingerprint: fingerprint,
			Date: "2026-11-08", AmountKopecks: 120000, Category: domain.Wash, SourceLabel: BankNoticeSourceLabel,
		}, time.Now())
		if err != nil || !created {
			t.Fatalf("create draft: %+v %v %v", draft, created, err)
		}
		return draft
	}
	draft := create("original")
	if _, _, err := car.CreateReading(ctx, 5000, "2026-11-07"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 5100, "2026-11-09"); err != nil {
		t.Fatal(err)
	}
	for _, km := range []int64{4999, 5101} {
		if _, err := car.ReviewInboundDraft(ctx, draft.ID, InboundDraftConfirmOptions{OdometerKm: &km}); err == nil {
			t.Fatalf("accepted incompatible mileage %d", km)
		}
	}
	original, err := car.ReviewInboundDraft(ctx, draft.ID, InboundDraftConfirmOptions{})
	if err != nil || !original.Created {
		t.Fatalf("confirm: %+v %v", original, err)
	}
	linked := create("linked")
	link, err := car.ReviewInboundDraft(ctx, linked.ID, InboundDraftConfirmOptions{LinkExpenseID: &original.Expense.ID})
	if err != nil {
		t.Fatal(err)
	}
	if err := car.UndoInboundDraft(ctx, draft.ID, original.ConfirmationID); !errors.Is(err, ErrInboundDraftUndoUnavailable) {
		t.Fatalf("undo deleted an expense with a linked draft: %v", err)
	}
	if err := car.UndoInboundDraft(ctx, linked.ID, link.ConfirmationID); err != nil {
		t.Fatal(err)
	}
	if _, err := car.UpdateExpense(ctx, original.Expense.ID, func(e *domain.Expense) error {
		e.Comment = "Reviewed by owner"
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.UndoInboundDraft(ctx, draft.ID, original.ConfirmationID); !errors.Is(err, ErrInboundDraftUndoUnavailable) {
		t.Fatalf("undo deleted an edited expense: %v", err)
	}

	link, err = car.ReviewInboundDraft(ctx, linked.ID, InboundDraftConfirmOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.DB.ExecContext(ctx, `UPDATE idempotency_receipts SET created_at = ?
		WHERE car_id = ? AND operation = ?`, time.Now().Add(-time.Hour).UTC().Format(time.RFC3339), car.scope.CarID, inboundConfirmOperation); err != nil {
		t.Fatal(err)
	}
	if err := car.UndoInboundDraft(ctx, linked.ID, link.ConfirmationID); !errors.Is(err, ErrInboundDraftUndoUnavailable) {
		t.Fatalf("undo accepted an expired confirmation: %v", err)
	}
}

func TestInboundEmailStaleUndoAndStaleLinks(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 123456789)
	ctx := t.Context()
	create := func(fingerprint string) InboundEmailDraft {
		t.Helper()
		draft, created, err := db.CreateBankNoticeDraft(ctx, InboundEmailDraftInput{
			CarID: car.scope.CarID, UserID: car.scope.UserID, Fingerprint: fingerprint,
			Date: "2026-11-08", AmountKopecks: 120000, Category: domain.Wash, SourceLabel: BankNoticeSourceLabel,
		}, time.Now())
		if err != nil || !created {
			t.Fatalf("create draft: %+v %v %v", draft, created, err)
		}
		return draft
	}
	draft := create("two-tabs")
	confirm := func(km int64) InboundDraftConfirmation {
		t.Helper()
		result, err := car.ReviewInboundDraft(ctx, draft.ID, InboundDraftConfirmOptions{OdometerKm: &km})
		if err != nil || !result.Created || len(result.ConfirmationID) != 32 {
			t.Fatalf("confirmation: %+v %v", result, err)
		}
		return result
	}
	first := confirm(5000)
	if err := car.UndoInboundDraft(ctx, draft.ID, first.ConfirmationID); err != nil {
		t.Fatal(err)
	}
	second := confirm(5100)
	if first.ConfirmationID == second.ConfirmationID {
		t.Fatal("reused confirmation ID")
	}
	for _, token := range []string{"", first.ConfirmationID} {
		if err := car.UndoInboundDraft(ctx, draft.ID, token); !errors.Is(err, ErrInboundDraftUndoUnavailable) {
			t.Fatalf("stale or missing token: %v", err)
		}
	}
	replay := confirm(5100)
	if !replay.Replayed || replay.ConfirmationID != second.ConfirmationID || replay.Expense.ID != second.Expense.ID ||
		replay.Expense.OdometerKm == nil || *replay.Expense.OdometerKm != 5100 ||
		!replay.UndoExpiresAt.Equal(*second.UndoExpiresAt) {
		t.Fatalf("new confirmation changed: %+v", replay)
	}
	current, err := car.Car(ctx)
	if err != nil || current.OdometerKm != 5100 {
		t.Fatalf("new car mileage changed: %+v %v", current, err)
	}

	pending := create("stale-link")
	drafts, err := car.InboundEmailDrafts(ctx)
	if err != nil || len(drafts) != 1 || len(drafts[0].CandidateMatches) != 1 ||
		drafts[0].CandidateMatches[0].ExpenseID != second.Expense.ID {
		t.Fatalf("expected initial link candidate: %+v %v", drafts, err)
	}
	update := func(date string, amount domain.Kopecks) {
		t.Helper()
		if _, err := car.UpdateExpense(ctx, second.Expense.ID, func(e *domain.Expense) error {
			e.Date, e.Amount = date, amount
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	for _, edit := range []struct {
		date   string
		amount domain.Kopecks
	}{{draft.Date, 120001}, {"2026-11-12", 120000}} {
		update(edit.date, edit.amount)
		_, err := car.ReviewInboundDraft(ctx, pending.ID, InboundDraftConfirmOptions{LinkExpenseID: &second.Expense.ID})
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != "linkExpenseId" {
			t.Fatalf("stale link accepted: %v", err)
		}
	}
	drafts, err = car.InboundEmailDrafts(ctx)
	if err != nil || len(drafts) != 1 || drafts[0].ID != pending.ID || len(drafts[0].CandidateMatches) != 0 {
		t.Fatalf("stale link changed pending draft: %+v %v", drafts, err)
	}
}
