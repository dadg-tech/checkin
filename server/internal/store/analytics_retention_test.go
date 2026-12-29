package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestFirstCaptureCompletedMilestoneIsDeduplicated(t *testing.T) {
	t.Parallel()
	ctx := WithActor(t.Context(), 1)
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 301)
	ctx = WithActor(ctx, car.scope.UserID)
	first, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-10", Category: domain.Wash, Amount: 120000,
	}, "first", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-11", Category: domain.Wash, Amount: 150000,
	}, "second", nil); err != nil {
		t.Fatal(err)
	}
	var count int
	var target string
	if err := db.DB.QueryRowContext(t.Context(), `
		SELECT COUNT(*), COALESCE(MAX(target), '') FROM retention_events
		WHERE user_id = ? AND event = ?`, car.scope.UserID, RetentionFirstCapture).Scan(&count, &target); err != nil {
		t.Fatal(err)
	}
	if count != 1 || target != retentionRecordTarget(first.ID) {
		t.Fatalf("first_capture_completed count=%d target=%q, first expense=%d", count, target, first.ID)
	}
}

func TestPruneAnalyticsRetentionDeletesOnlyOldRows(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 302)
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	old := now.AddDate(0, 0, -AnalyticsRetentionDays-1).Format(time.RFC3339Nano)
	recent := now.AddDate(0, 0, -AnalyticsRetentionDays+1).Format(time.RFC3339Nano)
	for _, row := range []struct{ key, at string }{{"old", old}, {"recent", recent}} {
		if _, err := db.DB.ExecContext(ctx, `
			INSERT INTO product_analytics_events (event_key, user_id, kind, source, occurred_at)
			VALUES (?, ?, 'useful', 'web', ?)`, "pa:"+row.key, car.scope.UserID, row.at); err != nil {
			t.Fatal(err)
		}
		if _, err := db.DB.ExecContext(ctx, `
			INSERT INTO retention_events (event_key, user_id, event, surface, occurred_at)
			VALUES (?, ?, 'session_active', 'web', ?)`, "re:"+row.key, car.scope.UserID, row.at); err != nil {
			t.Fatal(err)
		}
	}
	deleted, err := db.PruneAnalyticsRetention(ctx, now)
	if err != nil || deleted != 2 {
		t.Fatalf("prune deleted=%d, %v", deleted, err)
	}
	var analytics, retention int
	if err := db.DB.QueryRowContext(ctx, `
		SELECT (SELECT COUNT(*) FROM product_analytics_events WHERE event_key LIKE 'pa:%'),
		       (SELECT COUNT(*) FROM retention_events WHERE event_key LIKE 're:%')`).Scan(&analytics, &retention); err != nil {
		t.Fatal(err)
	}
	if analytics != 1 || retention != 1 {
		t.Fatalf("remaining analytics=%d retention=%d", analytics, retention)
	}
}
