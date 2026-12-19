package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecentAgreedEstimateStaysOnTheCarAndTheAuthor(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	owner := provisionTestCar(t, db, 301)
	other := provisionTestCar(t, db, 302)
	editorScope := owner.scope
	editorScope.Role = string(domain.RoleEditor)
	editorScope.ActorID = other.scope.UserID
	editor := grantTestEditor(t, db, editorScope)
	ctx := t.Context()
	own := WithActor(ctx, owner.scope.UserID)
	edit := WithActor(ctx, editorScope.ActorID)

	if _, ok, err := owner.RecentAgreedEstimate(own); err != nil || ok {
		t.Fatalf("empty car: ok=%v err=%v", ok, err)
	}
	first, _, err := owner.SaveEstimate(own, SaveEstimateInput{Text: "Замена масла 2000\nИтого 2000"}, "owner-quote")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok, err := owner.RecentAgreedEstimate(own); err != nil || !ok || got.ID != first.ID {
		t.Fatalf("owner quote: %+v ok=%v err=%v", got, ok, err)
	}
	if _, ok, err := other.RecentAgreedEstimate(WithActor(ctx, other.scope.UserID)); err != nil || ok {
		t.Fatalf("other car saw the quote: ok=%v err=%v", ok, err)
	}
	if _, ok, err := editor.RecentAgreedEstimate(edit); err != nil || ok {
		t.Fatalf("editor saw the owner's quote: ok=%v err=%v", ok, err)
	}
	second, _, err := editor.SaveEstimate(edit, SaveEstimateInput{Text: "Замена колодок 4000\nИтого 4000"}, "editor-quote")
	if err != nil {
		t.Fatal(err)
	}
	if got, ok, err := editor.RecentAgreedEstimate(edit); err != nil || !ok || got.ID != second.ID {
		t.Fatalf("editor quote: %+v ok=%v err=%v", got, ok, err)
	}
	if got, ok, err := owner.RecentAgreedEstimate(own); err != nil || !ok || got.ID != second.ID {
		t.Fatalf("owner should see the newest quote: %+v ok=%v err=%v", got, ok, err)
	}

	var expenseID int64
	now := domain.Timestamp()
	if err := owner.DB.QueryRowContext(own, `
		INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, created_at, updated_at)
		VALUES (?, '2026-12-01', 'service', 400000, ?, ?) RETURNING id`,
		owner.scope.CarID, now, now).Scan(&expenseID); err != nil {
		t.Fatal(err)
	}
	if _, err := owner.DB.ExecContext(own, `
		INSERT INTO work_orders (car_id, expense_id, estimate_id, text, created_at, request_key, request_hash, log_ids)
		VALUES (?, ?, ?, 'наряд', ?, 'linked', ?, '[]')`,
		owner.scope.CarID, expenseID, second.ID, now, []byte{1}); err != nil {
		t.Fatal(err)
	}
	if got, ok, err := owner.RecentAgreedEstimate(own); err != nil || !ok || got.ID != first.ID {
		t.Fatalf("linked quote should fall back: %+v ok=%v err=%v", got, ok, err)
	}
	stale := time.Now().Add(-200 * 24 * time.Hour).UTC().Format(time.RFC3339Nano)
	if _, err := owner.DB.ExecContext(own, `UPDATE agreed_estimates SET created_at = ? WHERE id = ?`, stale, first.ID); err != nil {
		t.Fatal(err)
	}
	if _, ok, err := owner.RecentAgreedEstimate(own); err != nil || ok {
		t.Fatalf("stale quote: ok=%v err=%v", ok, err)
	}
}
