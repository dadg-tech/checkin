package store

import (
	"testing"
	"time"
)

func TestPruneAIDigestInsights(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	for _, row := range []struct {
		key string
		age int
	}{{"old", 91}, {"cutoff", 90}, {"recent", 89}} {
		_, err := db.DB.ExecContext(ctx, `
			INSERT INTO ai_digest_insights (car_id, kind, period_key, summary_text, created_at)
			VALUES (?, 'weekly', ?, 'сводка', ?)`, car.scope.CarID, row.key, now.AddDate(0, 0, -row.age).Format(time.RFC3339Nano))
		if err != nil {
			t.Fatal(err)
		}
	}
	count, err := db.PruneAIDigestInsights(ctx, now.AddDate(0, 0, -90).Format("2006-01-02T15:04:05"))
	if err != nil || count != 1 {
		t.Fatalf("prune result = %d, %v", count, err)
	}
	for key, want := range map[string]string{"old": "", "cutoff": "сводка", "recent": "сводка"} {
		got, err := db.GetAIDigestInsight(ctx, car.scope.CarID, "weekly", key)
		if err != nil || got != want {
			t.Errorf("insight %q = %q, %v, want %q", key, got, err, want)
		}
	}
}
