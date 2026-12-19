package store

import (
	"bytes"
	"crypto/sha256"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/accountdeletion"
	"checkin/server/internal/calendar"
	"checkin/server/internal/domain"
)

func allCalendarFilters() CalendarFeedFilters {
	return CalendarFeedFilters{
		IncludeMaintenance: true,
		IncludeInsurance:   true,
		IncludeWarranties:  true,
		IncludeTires:       true,
		IncludeTax:         true,
	}
}

func fullCalendarPatch(carID *domain.CarID, filters CalendarFeedFilters) CalendarFeedPatch {
	m, i, w, t, tax := filters.IncludeMaintenance, filters.IncludeInsurance, filters.IncludeWarranties, filters.IncludeTires, filters.IncludeTax
	return CalendarFeedPatch{
		CarIDSet:           true,
		CarID:              carID,
		IncludeMaintenance: &m,
		IncludeInsurance:   &i,
		IncludeWarranties:  &w,
		IncludeTires:       &t,
		IncludeTax:         &tax,
	}
}

func TestCalendarFeedLifecycleAndTokenIsolation(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	ownerID := owner.scope.UserID
	otherID := other.scope.UserID

	initial, err := db.CalendarFeed(ctx, ownerID)
	if err != nil {
		t.Fatal(err)
	}
	if initial.Active || initial.CarID != nil || initial.CreatedAt != nil || initial.UpdatedAt != nil ||
		initial.Filters != allCalendarFilters() {
		t.Fatalf("initial state = %+v", initial)
	}

	zero := domain.CarID(0)
	for name, carID := range map[string]*domain.CarID{
		"zero":    &zero,
		"missing": func() *domain.CarID { id := domain.CarID(999999); return &id }(),
	} {
		_, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(carID, allCalendarFilters()))
		if name == "zero" {
			var validation *domain.ValidationError
			if !errors.As(err, &validation) || validation.Field != "carId" {
				t.Fatalf("zero car: %v", err)
			}
		} else if !errors.Is(err, ErrNotFound) {
			t.Fatalf("missing car: %v", err)
		}
	}
	if _, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(&other.scope.CarID, allCalendarFilters())); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("foreign car: %v", err)
	}

	custom := CalendarFeedFilters{IncludeMaintenance: true, IncludeInsurance: false, IncludeWarranties: true, IncludeTires: false}
	created, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(nil, custom))
	if err != nil {
		t.Fatal(err)
	}
	if len(created.Token) != 43 {
		t.Fatalf("token length = %d", len(created.Token))
	}
	if !created.State.Active || created.State.CarID != nil || created.State.Filters != custom ||
		created.State.CreatedAt == nil || created.State.UpdatedAt == nil {
		t.Fatalf("created state = %+v", created.State)
	}
	stored, err := db.CalendarFeed(ctx, ownerID)
	if err != nil || stored.Active != true || stored.Filters != custom || stored.CarID != nil {
		t.Fatalf("stored state = %+v, err = %v", stored, err)
	}
	var digest []byte
	if err := db.DB.QueryRowContext(ctx, `SELECT digest FROM calendar_feeds WHERE user_id = ?`, ownerID).Scan(&digest); err != nil {
		t.Fatal(err)
	}
	wantDigest := sha256.Sum256([]byte(created.Token))
	if len(digest) != 32 || !bytes.Equal(digest, wantDigest[:]) {
		t.Fatalf("digest mismatch: %x", digest)
	}

	if otherState, err := db.CalendarFeed(ctx, otherID); err != nil || otherState.Active || otherState.Filters != allCalendarFilters() {
		t.Fatalf("other state = %+v, err = %v", otherState, err)
	}
	if _, err := db.UpdateCalendarFeedFilters(ctx, otherID, fullCalendarPatch(nil, allCalendarFilters())); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update without active feed: %v", err)
	}
	if _, err := db.UpsertCalendarFeed(ctx, otherID, fullCalendarPatch(&owner.scope.CarID, allCalendarFilters())); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("other selected owner car: %v", err)
	}

	updated, err := db.UpdateCalendarFeedFilters(ctx, ownerID, fullCalendarPatch(&owner.scope.CarID, CalendarFeedFilters{}))
	if err != nil || !updated.Active || updated.CarID == nil || *updated.CarID != owner.scope.CarID ||
		updated.Filters != (CalendarFeedFilters{}) {
		t.Fatalf("updated state = %+v, err = %v", updated, err)
	}
	if feed, err := db.CalendarFeedByToken(ctx, created.Token, time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)); err != nil || len(feed.Events) != 0 {
		t.Fatalf("token stopped working after filter update: %+v, %v", feed, err)
	}

	// Rotating without carId preserves the active car-specific scope.
	preserved, err := db.UpsertCalendarFeed(ctx, ownerID, CalendarFeedPatch{})
	if err != nil || preserved.Token == created.Token || preserved.State.CarID == nil || *preserved.State.CarID != owner.scope.CarID || preserved.State.Filters.IncludeTax {
		t.Fatalf("rotate without carId should preserve scope: %+v, err = %v", preserved, err)
	}

	rotated, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(nil, allCalendarFilters()))
	if err != nil || rotated.Token == preserved.Token || rotated.State.CarID != nil {
		t.Fatalf("rotate = %+v, err = %v", rotated, err)
	}
	if _, err := db.CalendarFeedByToken(ctx, created.Token, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("old token after rotate: %v", err)
	}
	if _, err := db.CalendarFeedByToken(ctx, preserved.Token, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("previous token after rotate: %v", err)
	}
	if _, err := db.CalendarFeedByToken(ctx, rotated.Token, time.Now()); err != nil {
		t.Fatalf("rotated token: %v", err)
	}

	for range 2 {
		if err := db.RevokeCalendarFeed(ctx, ownerID); err != nil {
			t.Fatal(err)
		}
	}
	revoked, err := db.CalendarFeed(ctx, ownerID)
	if err != nil || revoked.Active || revoked.Filters != allCalendarFilters() || revoked.CarID != nil ||
		revoked.CreatedAt != nil || revoked.UpdatedAt != nil {
		t.Fatalf("revoked state = %+v, err = %v", revoked, err)
	}
	if _, err := db.CalendarFeedByToken(ctx, rotated.Token, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked token: %v", err)
	}
	if _, err := db.UpdateCalendarFeedFilters(ctx, ownerID, fullCalendarPatch(nil, allCalendarFilters())); !errors.Is(err, ErrNotFound) {
		t.Fatalf("update revoked feed: %v", err)
	}
	if _, err := db.CalendarFeedByToken(ctx, "", time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("empty token: %v", err)
	}

	recreated, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(nil, custom))
	if err != nil || recreated.Token == rotated.Token || !recreated.State.Active {
		t.Fatalf("recreated feed = %+v, err = %v", recreated, err)
	}
	for _, token := range []string{"", "short", strings.Repeat("x", 43)} {
		if _, err := db.CalendarFeedByToken(ctx, token, time.Now()); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unknown token %q: %v", token, err)
		}
	}
}

type seededCalendarFixture struct {
	carID          domain.CarID
	secondCarID    domain.CarID
	userID         domain.UserID
	serviceItemID  int64
	documentItemID int64
	reminderID     int64
	policyIDs      map[string]int64
	warrantyID     string
}

func seedCalendarFeedData(t *testing.T, db *Store) seededCalendarFixture {
	t.Helper()
	ctx := t.Context()
	owner := provisionTestCar(t, db, 2001)
	f := seededCalendarFixture{
		carID:      owner.scope.CarID,
		userID:     owner.scope.UserID,
		policyIDs:  map[string]int64{},
		warrantyID: "11111111-1111-4111-8111-111111111111",
	}
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO cars (user_id, name, created_at, updated_at)
		VALUES (?, 'Второй автомобиль', ?, ?) RETURNING id`,
		f.userID, domain.Timestamp(), domain.Timestamp()).Scan(&f.secondCarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		UPDATE cars SET name = 'BMW X5', spec = 'G05', vin = 'WBA12345678901234', plate = 'А123ВС77' WHERE id = ?`, f.carID); err != nil {
		t.Fatal(err)
	}
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before,
			expected_amount_kopecks, created_at, updated_at
		) VALUES (?, 'service', 'Замена масла', 'секретная заметка', '2026-04-20', 10, 1000,
			987654, '2026-02-01T00:00:00Z', '2026-03-01T10:00:00Z') RETURNING id`, f.carID).Scan(&f.serviceItemID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at
		) VALUES
			(?, 'service', 'Без даты', '', NULL, 14, 1000, '2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z'),
			(?, 'service', 'ТО второй машины', '', '2026-09-01', 0, 1000, '2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z')`,
		f.carID, f.secondCarID); err != nil {
		t.Fatal(err)
	}
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before,
			expected_amount_kopecks, created_at, updated_at
		) VALUES (?, 'document', 'СТС', 'секретный документ', '2026-06-01', 0, 1000,
			123456, '2026-02-02T00:00:00Z', '2026-03-02T00:00:00Z') RETURNING id`, f.carID).Scan(&f.documentItemID); err != nil {
		t.Fatal(err)
	}
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO scheduled_reminders (car_id, title, remind_on, created_at, sent_at)
		VALUES (?, 'Позвонить в сервис', '2026-05-10', '2026-03-03T00:00:00Z', NULL) RETURNING id`, f.carID).Scan(&f.reminderID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO scheduled_reminders (car_id, title, remind_on, created_at, sent_at)
		VALUES (?, 'Отправленное', '2026-05-11', '2026-03-03T00:00:00Z', '2026-03-04T00:00:00Z')`, f.carID); err != nil {
		t.Fatal(err)
	}
	policyIDs := []struct {
		kind, end string
	}{
		{"osago", "2027-04-01"},
		{"kasko", "2027-08-15"},
		{"other", "2027-09-20"},
	}
	for i, policy := range policyIDs {
		var id int64
		if err := db.DB.QueryRowContext(ctx, `
			INSERT INTO insurance_policies (
				car_id, company, policy_number, kind, start_date, end_date, premium_kopecks, notes, created_at, updated_at
			) VALUES (?, 'Секретная страховая', ?, ?, '2026-04-01', ?, 7654321, 'секретный полис',
				'2026-02-03T00:00:00Z', ?) RETURNING id`,
			f.carID, "ЕЕЕ 1234567890-"+policy.kind, policy.kind, policy.end,
			"2026-03-0"+string(rune('4'+i))+"T00:00:00Z").Scan(&id); err != nil {
			t.Fatal(err)
		}
		f.policyIDs[policy.kind] = id
	}
	var expenseID int64
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (?, '2026-01-10', 'service', 555555, 'секретный расход', '2026-01-10T00:00:00Z', '2026-01-10T00:00:00Z')
		RETURNING id`, f.carID).Scan(&expenseID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO warranties (car_id, id, expense_id, title, start_date, months)
		VALUES (?, ?, ?, 'Гарантия на АКБ', '2026-01-15', 24)`, f.carID, f.warrantyID, expenseID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO tire_changeovers (car_id, season, date, odometer_km)
		VALUES (?, 'summer', '2026-04-20', 50000)`, f.carID); err != nil {
		t.Fatal(err)
	}
	return f
}

func feedEventsByUID(feed calendar.Feed) map[string]calendar.Event {
	result := make(map[string]calendar.Event, len(feed.Events))
	for _, event := range feed.Events {
		result[event.UID] = event
	}
	return result
}

func TestCalendarFeedEventsPrivacyAndFilters(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	f := seedCalendarFeedData(t, db)

	created, err := db.UpsertCalendarFeed(ctx, f.userID, fullCalendarPatch(nil, allCalendarFilters()))
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 3, 1, 12, 0, 0, 0, time.UTC)
	feed, err := db.CalendarFeedByToken(ctx, created.Token, now)
	if err != nil {
		t.Fatal(err)
	}
	events := feedEventsByUID(feed)

	serviceUID := uid("maint-", f.serviceItemID)
	english, err := db.CalendarFeedByTokenLanguage(ctx, created.Token, now, "en")
	if err != nil || english.Name != "Check-in garage" || len(english.Events) != len(feed.Events) || feedEventsByUID(english)[serviceUID].Summary != "Service: Замена масла · BMW X5" {
		t.Fatalf("English calendar must preserve titles, IDs and event count: %v %+v", err, english)
	}

	if event, ok := events[serviceUID]; !ok || event.Summary != "ТО: Замена масла · BMW X5" ||
		!event.Date.Equal(time.Date(2026, 4, 20, 0, 0, 0, 0, time.UTC)) || !slices.Equal(event.RemindDays, []int{10, 7, 1}) ||
		!event.LastModified.Equal(time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)) {
		t.Fatalf("service event = %+v, %v", event, ok)
	}
	if event, ok := events[uid("rem-", f.reminderID)]; !ok ||
		event.Summary != "Напоминание: Позвонить в сервис · BMW X5" || !slices.Equal(event.RemindDays, []int{7, 1}) ||
		!event.Date.Equal(time.Date(2026, 5, 10, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("reminder event = %+v, %v", event, ok)
	}
	// All filters are enabled by default across both active cars; secondCar has no configured tires.
	if got := len(events); got != 15 {
		t.Fatalf("expected 15 events, got %d: %+v", got, events)
	}
	if event := events[uid("ins-", f.policyIDs["osago"])]; event.Summary != "ОСАГО: Окончание полиса · BMW X5" ||
		!slices.Equal(event.RemindDays, []int{7, 1}) || !event.Date.Equal(time.Date(2027, 4, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("osago event = %+v", event)
	}
	if event := events[uid("ins-", f.policyIDs["kasko"])]; event.Summary != "КАСКО: Окончание полиса · BMW X5" {
		t.Fatalf("kasko event = %+v", event)
	}
	if event := events[uid("ins-", f.policyIDs["other"])]; event.Summary != "Страховка: Окончание полиса · BMW X5" {
		t.Fatalf("other insurance event = %+v", event)
	}
	warUID := "war-" + itoa(int64(f.carID)) + "-" + f.warrantyID + "@checkin"
	if event := events[warUID]; event.Summary != "Гарантия: Гарантия на АКБ · BMW X5" ||
		!slices.Equal(event.RemindDays, []int{7, 1}) || !event.Date.Equal(time.Date(2028, 1, 15, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("warranty event = %+v", event)
	}
	for _, key := range []string{"summer-2026", "winter-2026", "summer-2027", "winter-2027"} {
		carPart := "tire-" + itoa(int64(f.carID)) + "-" + key + "@checkin"
		_, exists := events[carPart]
		if key == "summer-2026" {
			if exists {
				t.Fatal("changeover season/year was not skipped")
			}
		} else if !exists {
			t.Fatalf("missing tire event %s", carPart)
		}
	}
	if event := events["tire-"+itoa(int64(f.carID))+"-winter-2026@checkin"]; event.Summary != "Переобувка на зимнюю резину · BMW X5" ||
		!slices.Equal(event.RemindDays, []int{7, 1}) || !event.Date.Equal(time.Date(2026, 10, 15, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("winter tire event = %+v", event)
	}
	feedTime, err := time.Parse(time.RFC3339, *created.State.UpdatedAt)
	if err != nil {
		t.Fatal(err)
	}
	for _, car := range []struct {
		id   domain.CarID
		name string
	}{{f.carID, "BMW X5"}, {f.secondCarID, "Второй автомобиль"}} {
		for _, year := range []int{2026, 2027} {
			event := events[fmt.Sprintf("tax-%d-%d@checkin", car.id, year)]
			if event.Summary != fmt.Sprintf("Транспортный налог за %d год · %s", year-1, car.name) ||
				event.Description != "Срок уплаты транспортного налога — 1 декабря (если выпадает на выходной, переносится на ближайший рабочий день)." ||
				!event.Date.Equal(time.Date(year, time.December, 1, 0, 0, 0, 0, time.UTC)) ||
				!event.LastModified.Equal(feedTime) || !slices.Equal(event.RemindDays, []int{7, 1}) {
				t.Fatalf("tax event for car %d in %d = %+v", car.id, year, event)
			}
		}
	}
	rendered := calendar.Render(feed)
	for _, forbidden := range []string{
		"WBA12345678901234", "А123ВС77", "ЕЕЕ 1234567890", "Секретная страховая",
		"секретная заметка", "секретный документ", "секретный полис", "секретный расход",
		"987654", "123456", "7654321", "555555", "50000", "Отправленное", "Без даты",
	} {
		if bytes.Contains(rendered, []byte(forbidden)) {
			t.Fatalf("private %q leaked into calendar:\n%s", forbidden, rendered)
		}
	}
	for _, want := range []string{
		"SUMMARY:ТО: Замена масла · BMW X5", "SUMMARY:ОСАГО: Окончание полиса · BMW X5",
		"SUMMARY:Гарантия: Гарантия на АКБ · BMW X5", "SUMMARY:Переобувка на зимнюю резину · BMW X5",
	} {
		if !bytes.Contains(rendered, []byte(want)) {
			t.Fatalf("missing %q in calendar:\n%s", want, rendered)
		}
	}
	again, err := db.CalendarFeedByToken(ctx, created.Token, now)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(rendered, calendar.Render(again)) {
		t.Fatal("calendar rendering is not stable across identical requests")
	}
	for _, event := range feed.Events {
		if event.UID == "" || event.LastModified.IsZero() {
			t.Fatalf("event missing deterministic metadata: %+v", event)
		}
	}

	// Insurance includes both document maintenance items and policies.
	if _, err := db.UpdateCalendarFeedFilters(ctx, f.userID, fullCalendarPatch(nil, CalendarFeedFilters{
		IncludeInsurance: true,
	})); err != nil {
		t.Fatal(err)
	}
	insurance, err := db.CalendarFeedByToken(ctx, created.Token, now)
	if err != nil {
		t.Fatal(err)
	}
	insuranceEvents := feedEventsByUID(insurance)
	if event, ok := insuranceEvents[uid("maint-", f.documentItemID)]; !ok ||
		event.Summary != "Документ: СТС · BMW X5" || !slices.Equal(event.RemindDays, []int{7, 1}) ||
		!event.Date.Equal(time.Date(2026, 6, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("document event = %+v, %v", event, ok)
	}
	if len(insuranceEvents) != 4 {
		t.Fatalf("insurance-only events = %d: %+v", len(insuranceEvents), insuranceEvents)
	}
	if _, ok := insuranceEvents[serviceUID]; ok {
		t.Fatal("service event present when maintenance filter disabled")
	}

	// Selecting one car excludes another car's events.
	if _, err := db.UpdateCalendarFeedFilters(ctx, f.userID, fullCalendarPatch(&f.carID, allCalendarFilters())); err != nil {
		t.Fatal(err)
	}
	selected, err := db.CalendarFeedByToken(ctx, created.Token, now)
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range selected.Events {
		if strings.Contains(event.Summary, "Второй автомобиль") {
			t.Fatalf("second car leaked into selected car feed: %+v", event)
		}
	}
	if _, ok := feedEventsByUID(selected)["maint-"+itoa(f.serviceItemID)+"@checkin"]; !ok {
		t.Fatal("selected car event missing")
	}

	// After the changeover season and 30-day grace window, expired seasons vanish.
	if _, err := db.UpdateCalendarFeedFilters(ctx, f.userID, fullCalendarPatch(nil, allCalendarFilters())); err != nil {
		t.Fatal(err)
	}
	late, err := db.CalendarFeedByToken(ctx, created.Token, time.Date(2026, 11, 20, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	lateEvents := feedEventsByUID(late)
	if _, ok := lateEvents["tire-"+itoa(int64(f.carID))+"-winter-2026@checkin"]; ok {
		t.Fatal("expired tire reminder outside 30-day grace rendered")
	}
	if _, ok := lateEvents["tire-"+itoa(int64(f.carID))+"-summer-2027@checkin"]; !ok {
		t.Fatal("next-year tire reminder missing")
	}
}

func TestCalendarFeedTaxCutoff(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	car := provisionTestCar(t, db, 2002)
	created, err := db.UpsertCalendarFeed(ctx, car.scope.UserID, fullCalendarPatch(nil, CalendarFeedFilters{IncludeTax: true}))
	if err != nil {
		t.Fatal(err)
	}
	// December 1 is exactly 30 days old on December 31, the last day of the yearly window.
	for _, tc := range []struct {
		now         time.Time
		wantCurrent bool
	}{
		{time.Date(2026, time.December, 31, 23, 59, 0, 0, time.UTC), true},
		{time.Date(2027, time.January, 1, 0, 0, 0, 0, time.UTC), false},
	} {
		feed, err := db.CalendarFeedByToken(ctx, created.Token, tc.now)
		if err != nil {
			t.Fatal(err)
		}
		events := feedEventsByUID(feed)
		if _, ok := events[fmt.Sprintf("tax-%d-2026@checkin", car.scope.CarID)]; ok != tc.wantCurrent {
			t.Fatalf("2026 deadline on %s: present = %t, want %t", tc.now, ok, tc.wantCurrent)
		}
		if _, ok := events[fmt.Sprintf("tax-%d-2027@checkin", car.scope.CarID)]; !ok {
			t.Fatalf("2027 deadline missing on %s", tc.now)
		}
	}
}

func TestCalendarFeedArchivedCarAndAutoRevoke(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 3001)
	ownerID := owner.scope.UserID
	carID := owner.scope.CarID
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at
		) VALUES (?, 'service', 'Масло первой', '', '2026-05-01', 7, 1000, ?, ?)`,
		carID, domain.Timestamp(), domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	var secondCarID domain.CarID
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO cars (user_id, name, created_at, updated_at)
		VALUES (?, 'Вторая', ?, ?) RETURNING id`, ownerID, domain.Timestamp(), domain.Timestamp()).Scan(&secondCarID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO maintenance_items (
			car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at
		) VALUES (?, 'service', 'Масло второй', '', '2026-06-01', 7, 1000, ?, ?)`,
		secondCarID, domain.Timestamp(), domain.Timestamp()); err != nil {
		t.Fatal(err)
	}

	selected, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(&carID, allCalendarFilters()))
	if err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, ownerID, carID); err != nil {
		t.Fatal(err)
	}
	state, err := db.CalendarFeed(ctx, ownerID)
	if err != nil || state.Active || state.Filters != allCalendarFilters() {
		t.Fatalf("archived selected car feed state = %+v, err = %v", state, err)
	}
	if _, err := db.CalendarFeedByToken(ctx, selected.Token, time.Now()); !errors.Is(err, ErrNotFound) {
		t.Fatalf("selected car feed after archive: %v", err)
	}
	_, err = db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(&carID, allCalendarFilters()))
	var validation *domain.ValidationError
	if !errors.As(err, &validation) || validation.Field != "carId" {
		t.Fatalf("archived car selection = %v", err)
	}

	// A feed covering all cars stays active when another car is archived but
	// must stop exposing the archived car's events.
	all, err := db.UpsertCalendarFeed(ctx, ownerID, fullCalendarPatch(nil, allCalendarFilters()))
	if err != nil {
		t.Fatal(err)
	}
	feed, err := db.CalendarFeedByToken(ctx, all.Token, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	for _, event := range feed.Events {
		if strings.Contains(event.Summary, "Масло первой") || strings.HasPrefix(event.UID, fmt.Sprintf("tax-%d-", carID)) {
			t.Fatalf("archived car event remained: %+v", event)
		}
	}
	if len(feed.Events) == 0 {
		t.Fatal("second active car events missing")
	}
	if err := db.ArchiveCar(ctx, ownerID, secondCarID); err != nil {
		t.Fatal(err)
	}
	empty, err := db.CalendarFeedByToken(ctx, all.Token, time.Now())
	if err != nil || len(empty.Events) != 0 {
		t.Fatalf("all-cars feed after archiving every car: events=%+v err=%v", empty.Events, err)
	}
}

func TestCalendarFeedAccountDeletionCascade(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 4001)
	if _, err := db.UpsertCalendarFeed(ctx, owner.scope.UserID, fullCalendarPatch(nil, allCalendarFilters())); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM calendar_feeds`).Scan(&count); err != nil || count != 1 {
		t.Fatalf("feed count before deletion = %d, err = %v", count, err)
	}
	registry := accountdeletion.NewRegistry()
	registry.Entries[registry.Digest(4001)] = time.Now().UTC().Add(time.Minute)
	report, err := db.ApplyAccountDeletions(ctx, registry, filepath.Join(t.TempDir(), "uploads"))
	if err != nil {
		t.Fatal(err)
	}
	if report.AccountsRemoved != 1 {
		t.Fatalf("removed accounts = %d", report.AccountsRemoved)
	}
	var users, feeds, cars int
	if err := db.DB.QueryRowContext(ctx, `
		SELECT (SELECT COUNT(*) FROM users), (SELECT COUNT(*) FROM calendar_feeds), (SELECT COUNT(*) FROM cars)`).
		Scan(&users, &feeds, &cars); err != nil {
		t.Fatal(err)
	}
	if users != 0 || feeds != 0 || cars != 0 {
		t.Fatalf("account deletion left users=%d feeds=%d cars=%d", users, feeds, cars)
	}
}

func TestCalendarFeedRedactionAndMonthEndWarranty(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	ctx := t.Context()
	owner := provisionTestCar(t, db, 5001)
	carID := owner.scope.CarID
	if _, err := db.DB.ExecContext(ctx, `
		UPDATE cars SET name = 'BMW А123ВС77 WBA12345678901234', vin = 'WBA12345678901234', plate = 'А123ВС77'
		WHERE id = ?`, carID); err != nil {
		t.Fatal(err)
	}
	var expenseID int64
	if err := db.DB.QueryRowContext(ctx, `
		INSERT INTO expenses (car_id, entry_date, category, amount_kopecks, comment, created_at, updated_at)
		VALUES (?, '2026-01-31', 'service', 120000, '', '2026-01-31T00:00:00Z', '2026-02-05T08:30:00Z')
		RETURNING id`, carID).Scan(&expenseID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.DB.ExecContext(ctx, `
		INSERT INTO warranties (car_id, id, expense_id, title, start_date, months)
		VALUES (?, 'w-month-end', ?, 'Ремонт WBA12345678901234 за 12 000 ₽', '2026-01-31', 1)`,
		carID, expenseID); err != nil {
		t.Fatal(err)
	}
	created, err := db.UpsertCalendarFeed(ctx, owner.scope.UserID, fullCalendarPatch(&carID, CalendarFeedFilters{IncludeWarranties: true, IncludeTax: true}))
	if err != nil {
		t.Fatal(err)
	}
	feed, err := db.CalendarFeedByToken(ctx, created.Token, time.Date(2026, 2, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	events := feedEventsByUID(feed)
	event, ok := events["war-"+itoa(int64(carID))+"-w-month-end@checkin"]
	if !ok {
		t.Fatalf("month-end warranty missing: %+v", events)
	}
	if !event.Date.Equal(time.Date(2026, 2, 28, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("month-end warranty date = %s, want 2026-02-28", event.Date.Format(time.DateOnly))
	}
	if !event.LastModified.Equal(time.Date(2026, 2, 5, 8, 30, 0, 0, time.UTC)) {
		t.Fatalf("warranty LastModified = %s, want 2026-02-05T08:30:00Z", event.LastModified.Format(time.RFC3339))
	}
	if _, ok := events[fmt.Sprintf("tax-%d-2026@checkin", carID)]; !ok {
		t.Fatal("tax event missing for the car with identifiers in its name")
	}
	for _, event := range feed.Events {
		for _, secret := range []string{"WBA12345678901234", "А123ВС77", "12 000"} {
			if strings.Contains(event.Summary, secret) {
				t.Fatalf("secret %q leaked into summary %q", secret, event.Summary)
			}
		}
	}
}

func uid(prefix string, id int64) string {
	return prefix + itoa(id) + "@checkin"
}

func itoa(n int64) string {
	if n == 0 {
		return "0"
	}
	negative := n < 0
	if negative {
		n = -n
	}
	var buf [24]byte
	i := len(buf)
	for n > 0 {
		i--
		buf[i] = byte('0' + n%10)
		n /= 10
	}
	if negative {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
