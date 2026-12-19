package reminders

import (
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestOneTimeRemindersWithoutMaintenance(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	otherScope, other := activeCar(t, db, 5678)
	now := time.Date(2027, 1, 31, 23, 59, 0, 0, time.FixedZone("MSK", 3*60*60))
	today, tomorrow := "2027-01-31", "2027-02-01"
	const title = "Проверить давление в шинах"

	for _, args := range [][3]string{{"  ", tomorrow, "key"}, {strings.Repeat("ю", 121), tomorrow, "key"}, {title, "2027-02-29", "key"}, {title, "2027-01-30", "key"}, {title, tomorrow, " "}} {
		var validation *domain.ValidationError
		if _, _, err := car.CreateReminderOn(ctx, args[0], args[1], args[2], today); !errors.As(err, &validation) {
			t.Fatalf("expected validation error for %v, got %v", args, err)
		}
	}
	id, created, err := car.CreateReminderOn(ctx, title, tomorrow, "key", today)
	if err != nil || !created || id <= 0 {
		t.Fatalf("create = %d %t, %v", id, created, err)
	}
	if _, _, err := car.CreateReminderOn(ctx, "Другая просьба", tomorrow, "key", today); !errors.Is(err, store.ErrIdempotencyConflict) {
		t.Fatalf("conflicting retry: %v", err)
	}
	if _, created, err := other.CreateReminderOn(ctx, "Архив", tomorrow, "key", today); err != nil || !created {
		t.Fatalf("other car key: %v, %v", created, err)
	}
	if err := db.ArchiveCar(ctx, otherScope.UserID, otherScope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := other.CreateReminderOn(ctx, title, today, "archived", today); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("archived car: %v", err)
	}
	sender := &fakeSender{}
	clock := func() time.Time { return now }
	svc, _ := New(db, sender, "", clock)
	if got, err := svc.CheckAll(ctx); err != nil || got.Sent != 0 {
		t.Fatalf("early delivery: %+v, %v", got, err)
	}
	now = now.Add(time.Minute)
	sender.failChat = 1234
	if _, err := svc.CheckAll(ctx); !errors.Is(err, errSend) {
		t.Fatalf("failed send: %v", err)
	}
	sender.failChat = 0
	// A second server process has an independent connection and service lock.
	var path string
	if err := db.DB.QueryRowContext(ctx, "SELECT file FROM pragma_database_list WHERE name = 'main'").Scan(&path); err != nil {
		t.Fatal(err)
	}
	second, err := store.Open(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { second.DB.Close() })
	var group sync.WaitGroup
	for i := range 8 {
		workerDB := []*store.Store{db, second}[i%2]
		group.Go(func() {
			worker, _ := New(workerDB, sender, "", clock)
			if _, err := worker.CheckAll(ctx); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if len(sender.sends) != 2 || sender.sends[1].chatID != 1234 || !strings.Contains(sender.sends[1].text, title) || sender.sends[1].link != "" {
		t.Fatalf("delivery after retry = %+v", sender.sends)
	}

	now = now.AddDate(0, 0, 1)
	replayed, created, err := car.CreateReminderOn(ctx, title, tomorrow, "key", now.Format(time.DateOnly))
	if err != nil || created || id != replayed {
		t.Fatalf("late retry = %d %t, %v", replayed, created, err)
	}
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 {
		t.Fatalf("duplicate after retry: %+v, %v", got, err)
	}
}

func TestTelegramReminderAtomicity(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	_, car := activeCar(t, db, 1234)
	const today = "2027-02-28"
	if err := car.CreateTelegramReminder(ctx, 1234, 10, "Проверить ОСАГО", "bad", today); err == nil {
		t.Fatal("accepted malformed date")
	}
	if err := car.CreateTelegramReminder(ctx, 1234, 10, "Проверить ОСАГО", today, today); err != nil {
		t.Fatalf("invalid date consumed message: %v", err)
	}
	if err := car.CreateTelegramReminder(ctx, 1234, 10, "Дубликат", today, today); !errors.Is(err, store.ErrTelegramMessageProcessed) {
		t.Fatalf("replayed message: %v", err)
	}
	if err := car.CreateTelegramReminder(ctx, 4321, 10, "Чужая машина", today, today); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("unowned car: %v", err)
	}
	if due, err := car.DueReminders(ctx, today); err != nil || len(due) != 1 {
		t.Fatalf("due reminders = %+v %v", due, err)
	}
}

func TestMaintenanceNotificationSettingsLeaveRequestedReminderEnabled(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	today := now.Format(time.DateOnly)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueDate = "Замена масла", &today
	if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReminderOn(ctx, "Проверить шины", today, "check-tires", today); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(false)}); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Skipped != 1 || got.Sent != 1 {
		t.Fatalf("muted maintenance = %+v, %v", got, err)
	}
	if len(sender.sends) != 1 || !strings.Contains(sender.sends[0].text, "Проверить шины") {
		t.Fatalf("muted maintenance changed the requested reminder: %+v", sender.sends)
	}
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(true)}); err != nil {
		t.Fatal(err)
	}
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 {
		t.Fatalf("restored maintenance = %+v, %v", got, err)
	}
	if len(sender.sends) != 2 || !strings.Contains(sender.sends[1].text, item.Title) {
		t.Fatalf("restored maintenance sent the wrong reminder: %+v", sender.sends)
	}
}

func TestSnoozedReminderFollowsOnlyCurrentCycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	now := time.Date(2026, 12, 11, 9, 0, 0, 0, time.UTC)
	due := now.Format(time.DateOnly)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueDate = "Замена масла", &due
	item, err := car.CreateMaintenance(ctx, item, due)
	if err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	check := func(days int, want int) {
		t.Helper()
		now = now.AddDate(0, 0, days)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != want {
			t.Fatalf("after %d days = %+v, %v, want %d sends", days, got, err, want)
		}
	}
	snooze := func(days int) {
		t.Helper()
		if err := car.SnoozeReminder(ctx, item.ID, domain.MaintenanceVersion(item), now.AddDate(0, 0, days).Format(time.DateOnly)); err != nil {
			t.Fatal(err)
		}
	}
	check(0, 1)
	snooze(7)
	check(1, 0) // due_soon -> overdue must not break the snooze.
	check(6, 1)
	check(0, 0)
	snooze(1)
	check(1, 1)
	if !strings.Contains(sender.sends[2].text, "11 декабря 2026") {
		t.Fatalf("snooze changed deadline: %+v", sender.sends)
	}

	snooze(1)
	next := "2027-02-01"
	previous := item
	item, err = car.PostponeMaintenance(ctx, item.ID, domain.PostponeMaintenanceInput{DueDate: &next}, now.Format(time.DateOnly))
	if err != nil {
		t.Fatal(err)
	}
	if err := car.SnoozeReminder(ctx, item.ID, domain.MaintenanceVersion(previous), "2027-03-01"); !errors.Is(err, store.ErrStaleReminder) {
		t.Fatalf("stale button accepted: %v", err)
	}
	check(1, 0)
	now = time.Date(2027, 1, 30, 9, 0, 0, 0, time.UTC)
	check(0, 1)
	snooze(1)
	today := now.Format(time.DateOnly)
	if _, _, err := car.CompleteMaintenance(ctx, item.ID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: today},
	}, "complete", today, nil); err != nil {
		t.Fatal(err)
	}
	check(1, 0)
}
