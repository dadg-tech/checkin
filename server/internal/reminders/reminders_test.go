package reminders

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/access"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
)

func reminderDestination(t *testing.T, raw string) string {
	t.Helper()
	link, err := url.Parse(raw)
	if err != nil {
		t.Error(err)
		return ""
	}
	query := link.Query()
	if len(query.Get("notification")) < 26 {
		t.Error("missing notification reference")
	}
	query.Del("notification")
	link.RawQuery = query.Encode()
	return link.String()
}

type sentReminder struct {
	chatID int64
	text   string
	link   string
}

type fakeSender struct {
	mu       sync.Mutex
	sends    []sentReminder
	failChat int64
}

var errSend = errors.New("Telegram refused delivery")

func (s *fakeSender) SendReminder(_ context.Context, chatID int64, text, link string) (int64, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.sends = append(s.sends, sentReminder{chatID, text, link})
	if chatID == s.failChat {
		return 0, errSend
	}
	return int64(len(s.sends)), nil
}

func reminderStore(t *testing.T) *store.Store {
	t.Helper()
	return storetest.Open(t, filepath.Join(t.TempDir(), "checkin.sqlite"))
}

func activeCar(t *testing.T, db *store.Store, telegramID int64) (domain.CarScope, *store.CarStore) {
	t.Helper()
	ctx := t.Context()
	user, err := db.EnsureUserWithDefaultCar(ctx, telegramID, "")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Test accounts carry an explicit opt-in so monthly-report tests exercise
	// delivery rather than the new account default.
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{MonthlyReport: new(true)}); err != nil {
		t.Fatal(err)
	}
	return scope, db.ForCar(scope)
}

func TestCheckAllSkipsReadOnly(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	_, car := activeCar(t, db, 1234)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.FixedZone("Moscow", 3*60*60))
	sender := &fakeSender{}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	service.SetAccess(access.NewGate(db, access.Config{}))
	if _, _, err = car.CreateReading(ctx, 84200, "2026-12-09"); err != nil {
		t.Fatal(err)
	}
	due := "2026-12-20"
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueDate = "Масло", &due
	if _, err = car.CreateMaintenance(ctx, item, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	skipped, err := service.CheckAll(ctx)
	if err != nil || skipped.Sent != 0 || len(sender.sends) != 0 {
		t.Fatalf("read-only check = %+v sends %d, %v", skipped, len(sender.sends), err)
	}
	if err = db.GrantWhitelist(ctx, 1234); err != nil {
		t.Fatal(err)
	}
	sent, err := service.CheckAll(ctx)
	if err != nil || sent.Sent != 1 || len(sender.sends) < 1 || sender.sends[0].chatID != 1234 || !strings.Contains(sender.sends[0].text, "Масло") {
		t.Fatalf("club check = %+v sends %+v, %v", sent, sender.sends, err)
	}
}

func TestReminderDeliveryLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	const owner = int64(1234)
	scope, car := activeCar(t, db, owner)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.FixedZone("Moscow", 3*60*60))
	sender := &fakeSender{}
	service, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err = car.CreateReading(ctx, 84200, "2026-12-09"); err != nil {
		t.Fatal(err)
	}

	due, dueKm, months := "2026-12-20", int64(85000), int64(1)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueDate, item.DueOdometerKm, item.IntervalMonths = "Масло двигателя", &due, &dueKm, &months
	item, err = car.CreateMaintenance(ctx, item, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	later := "2027-11-01"
	_, err = car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &later, RemindDaysBefore: 30,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}

	check := func(sent, skipped int) {
		t.Helper()
		got, err := service.CheckAndSend(ctx, scope)
		if want := (domain.ReminderCheckResult{Checked: 2, Sent: sent, Skipped: skipped}); err != nil || got != want {
			t.Fatalf("CheckAndSend = %+v, %v, want %+v", got, err, want)
		}
	}
	check(1, 1)
	check(0, 2)
	first := sender.sends[0]
	link := fmt.Sprintf("https://garage.example/?car=%d&item=%d&tab=maintenance", scope.CarID, item.ID)
	if first.chatID != owner || reminderDestination(t, first.link) != link {
		t.Fatalf("first send = %+v, want owner %d and URL %s", first, owner, link)
	}
	for _, fragment := range []string{"Масло двигателя", "Мой автомобиль", "20 декабря 2026", "9 дней", "800 км"} {
		if !strings.Contains(first.text, fragment) {
			t.Errorf("message missing %q: %s", fragment, first.text)
		}
	}

	newDue := "2026-12-23"
	if _, err = car.PostponeMaintenance(ctx, item.ID, domain.PostponeMaintenanceInput{DueDate: &newDue}, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	check(1, 1)
	check(0, 2)
	now = now.AddDate(0, 0, 13)
	check(1, 1)
	check(0, 2)
	if !strings.Contains(sender.sends[2].text, "Срок истёк 23 декабря 2026") {
		t.Fatalf("overdue message = %q", sender.sends[2].text)
	}

	_, _, err = car.CompleteMaintenance(ctx, item.ID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: "2026-12-24"},
	}, "completed", "2026-12-24", nil)
	if err != nil {
		t.Fatal(err)
	}
	check(0, 2)
	now = now.AddDate(0, 0, 17)
	check(1, 1)

	// Recreating the service keeps deduplication state in SQLite.
	service, err = New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	check(0, 2)
	status, err := service.Status(ctx, scope)
	if err != nil || !status.BotConfigured || !status.PublicURLConfigured || len(status.RecentDeliveries) != 4 {
		t.Fatalf("status = %+v, error = %v", status, err)
	}
	last := status.RecentDeliveries[0]
	if last.MaintenanceItemID != item.ID || last.Stage != domain.ReminderDueSoon ||
		last.DueDate == nil || *last.DueDate != "2027-01-24" ||
		last.TelegramMessageID == nil || *last.TelegramMessageID != 4 {
		t.Fatalf("last delivery = %+v", last)
	}
}

func TestConcurrentChecksSendOnce(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	due := "2026-12-01"
	if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &due,
	}, due); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	service, err := New(db, sender, "", func() time.Time { return time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC) })
	if err != nil {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	for range 8 {
		group.Go(func() {
			if _, err := service.CheckAndSend(ctx, scope); err != nil {
				t.Error(err)
			}
		})
	}
	group.Wait()
	if len(sender.sends) != 1 || sender.sends[0].link != "" {
		t.Fatalf("sends = %+v", sender.sends)
	}
	unconfigured, err := New(db, nil, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err = unconfigured.CheckAndSend(ctx, scope); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("unconfigured check error = %v", err)
	}
}

func TestScheduledAndManualChecksShareLease(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	due := "2026-12-01"
	if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &due,
	}, due); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	clock := func() time.Time { return time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC) }
	// Separate services cannot rely on a shared in-process checkMu.
	api, err := New(db, sender, "", clock)
	if err != nil {
		t.Fatal(err)
	}
	worker, err := New(db, sender, "", clock)
	if err != nil {
		t.Fatal(err)
	}
	var group sync.WaitGroup
	group.Go(func() {
		if _, err := api.CheckAndSend(ctx, scope); err != nil {
			t.Error(err)
		}
	})
	group.Go(func() {
		if _, err := worker.CheckDue(ctx, Hours{end: 24}); err != nil {
			t.Error(err)
		}
	})
	group.Wait()
	if len(sender.sends) != 1 {
		t.Fatalf("sends = %+v", sender.sends)
	}
}

func TestCheckAllIsolatesDelivery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	const blocked, healthy, archived = 1001, 1002, 1003
	blockedScope, blockedCar := activeCar(t, db, blocked)
	healthyScope, healthyCar := activeCar(t, db, healthy)
	archivedScope, archivedCar := activeCar(t, db, archived)
	due := "2026-12-01"
	dueItem := func(car *store.CarStore, title string) domain.MaintenanceItem {
		t.Helper()
		item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceDocument, Title: title, DueDate: &due,
		}, due)
		if err != nil {
			t.Fatal(err)
		}
		return item
	}
	dueItem(blockedCar, "Blocked delivery")
	item := dueItem(healthyCar, "Healthy delivery")
	dueItem(archivedCar, "Archived car")
	if err := db.ArchiveCar(ctx, archivedScope.UserID, archivedScope.CarID); err != nil {
		t.Fatal(err)
	}

	sender := &fakeSender{failChat: blocked}
	service, err := New(db, sender, "https://garage.example/?source=bot&car=999&item=999&tab=old", func() time.Time {
		return time.Date(2026, 12, 11, 0, 0, 0, 0, time.UTC)
	})
	if err != nil {
		t.Fatal(err)
	}
	got, err := service.CheckAll(ctx)
	if want := (domain.ReminderCheckResult{Checked: 2, Sent: 1}); got != want || !errors.Is(err, errSend) {
		t.Fatalf("first CheckAll = %+v, %v, want %+v and a send error", got, err, want)
	}
	if len(sender.sends) != 2 {
		t.Fatalf("sends = %+v", sender.sends)
	}
	for _, send := range sender.sends {
		if send.chatID == blocked {
			continue
		}
		if send.chatID != healthy {
			t.Fatalf("unexpected recipient: %d", send.chatID)
		}
		link, err := url.Parse(send.link)
		if err != nil {
			t.Fatal(err)
		}
		query := link.Query()
		if query.Get("car") != fmt.Sprint(healthyScope.CarID) || query.Get("item") != fmt.Sprint(item.ID) ||
			query.Get("tab") != "maintenance" || query.Get("source") != "bot" || !strings.Contains(send.text, item.Title) {
			t.Fatalf("healthy send = %+v", send)
		}
	}
	healthyStatus, err := service.Status(ctx, healthyScope)
	if err != nil || len(healthyStatus.RecentDeliveries) != 1 || healthyStatus.RecentDeliveries[0].MaintenanceItemID != item.ID {
		t.Fatalf("healthy status = %+v, %v", healthyStatus, err)
	}
	blockedStatus, err := service.Status(ctx, blockedScope)
	if err != nil || len(blockedStatus.RecentDeliveries) != 0 {
		t.Fatalf("blocked status = %+v, %v", blockedStatus, err)
	}
	sender.failChat = 0
	got, err = service.CheckAll(ctx)
	if want := (domain.ReminderCheckResult{Checked: 2, Sent: 1, Skipped: 1}); got != want || err != nil {
		t.Fatalf("retry CheckAll = %+v, %v, want %+v", got, err, want)
	}
	if len(sender.sends) != 3 || sender.sends[2].chatID != blocked {
		t.Fatalf("retry sends = %+v", sender.sends)
	}
}

func TestReminderRunBeatsAndPingsHooks(t *testing.T) {
	t.Parallel()
	db := reminderStore(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	service, err := New(db, &fakeSender{}, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	beatCh := make(chan struct{}, 8)
	pingCh := make(chan struct{}, 8)
	service.SetRunHooks(RunHooks{
		OnBeat: func() {
			select {
			case beatCh <- struct{}{}:
			default:
			}
		},
		OnHealthyPing: func(context.Context) {
			select {
			case pingCh <- struct{}{}:
			default:
			}
		},
		MaxSleepChunk:     20 * time.Millisecond,
		HeartbeatInterval: 20 * time.Millisecond,
	})
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		defer close(done)
		service.Run(ctx, time.Hour, Hours{start: 9, end: 21})
	}()
	select {
	case <-pingCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for reminder healthy ping")
	}
	select {
	case <-beatCh:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for reminder beat")
	}
	h := service.RuntimeHealth()
	if !h.Enabled || !h.Running || h.Stale || h.LastCheckAt == "" || h.LastSuccessAt == "" {
		t.Fatalf("unexpected runtime health: %+v", h)
	}
	cancel()
	<-done
}
