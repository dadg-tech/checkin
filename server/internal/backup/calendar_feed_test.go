package backup

import (
	"path/filepath"
	"testing"

	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func TestDiscardCredentialsRemovesCalendarFeeds(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 556677, "Владелец")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpsertCalendarFeed(ctx, user.ID, store.CalendarFeedPatch{}); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := discardCredentials(ctx, db); err != nil {
			t.Fatal(err)
		}
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM calendar_feeds`).Scan(&count); err != nil || count != 0 {
		t.Fatalf("calendar_feeds after discard = %d, err = %v", count, err)
	}
}
