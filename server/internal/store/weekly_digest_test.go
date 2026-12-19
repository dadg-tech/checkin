package store

import (
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestWeeklyDigestClaimAndSchedule(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	sunday := time.Date(2026, 12, 20, 7, 0, 0, 0, time.UTC)
	before := sunday.Add(-time.Minute)
	noDigest := func(c *CarStore, at time.Time) {
		t.Helper()
		if d, err := c.ClaimWeeklyDigest(ctx, at); err != nil || d != nil {
			t.Fatalf("unexpected claim at %s: %+v, %v", at, d, err)
		}
	}
	noDigest(car, sunday)

	for _, expense := range []domain.Expense{
		{Date: "2026-09-13", Amount: 900000},
		{Date: "2026-09-14", Amount: 900000},
		{Date: "2026-09-15", Amount: 2000000},
		{Date: "2026-12-13", Amount: 2550000},
		{Date: "2026-12-14", Amount: 200000},
		{Date: "2026-12-21", Amount: 900000},
	} {
		expense.Category, expense.Source = domain.Wash, domain.Manual
		saved, _, err := car.CreateExpenseWithTemplate(ctx, expense, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		switch expense.Date {
		case "2026-12-14":
			recordRefund(t, car, "2026-12-15", domain.Wash, 10000, saved.ID)
		case "2026-09-15":
			recordRefund(t, car, "2026-09-16", domain.Wash, 10003, saved.ID)
		}
	}
	for i, date := range []string{"2026-12-13", "2026-12-14", "2026-12-19"} {
		km := []int64{10000, 10300, 10600}[i]
		if _, _, err := car.CreateReading(ctx, km, date); err != nil {
			t.Fatal(err)
		}
	}
	insertPlanItem(t, car, "Просрочено", new("2026-12-19"), nil, nil)
	insertPlanItem(t, car, "В течение недели", new("2026-12-27"), nil, nil)
	insertPlanItem(t, car, "Через восемь дней", new("2026-12-28"), nil, nil)
	insertPlanItem(t, car, "По пробегу через неделю", new("2027-01-01"), new(int64(11300)), nil)
	insertPlanItem(t, car, "По пробегу через восемь дней", nil, new(int64(11400)), nil)
	insertPlanItem(t, car, "Просрочено по пробегу", nil, new(int64(10599)), nil)
	for _, end := range []string{"2026-12-19", "2026-12-20", "2026-12-27", "2026-12-28"} {
		if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
			Company: "Страховая", PolicyNumber: end, Kind: domain.InsuranceOSAGO, StartDate: "2026-01-01", EndDate: end,
		}); err != nil {
			t.Fatal(err)
		}
	}
	noDigest(car, before)
	noDigest(db.ForCar(domain.CarScope{CarID: car.scope.CarID, UserID: other.scope.UserID}), sunday)
	assertNext := func(now, want time.Time) {
		t.Helper()
		got, err := db.NextReminderRun(ctx, ReminderJob{Scope: car.scope}, now, now.AddDate(0, 1, 0))
		if err != nil || !got.Equal(want) {
			t.Fatalf("next run at %s = %s, %v, want %s", now, got, err, want)
		}
	}
	assertNext(before, sunday)
	first, err := car.ClaimWeeklyDigest(ctx, sunday)
	if err != nil || first == nil {
		t.Fatalf("first claim = %+v, %v", first, err)
	}
	if first.CarID != car.scope.CarID || first.User.ID != car.scope.UserID || first.TelegramID != 101 ||
		first.WeekKey != "2026-W51" || first.WeekStart.Format(time.DateOnly) != "2026-12-13" ||
		first.WeekEnd.Format(time.DateOnly) != "2026-12-19" || first.DistanceKm == nil || *first.DistanceKm != 600 ||
		first.WeekSpendKopecks.String() != "2740000" || first.WeekEntryCount != 3 ||
		first.WeeklyNormKopecks == nil || first.WeeklyNormKopecks.String() != "224778" ||
		len(first.UpcomingMaintenance) != 4 || first.UpcomingMaintenance[0].Status != domain.MaintenanceOverdue ||
		len(first.UpcomingInsurance) != 2 || first.UpcomingInsurance[1].Date != "2026-12-27" {
		t.Fatalf("incorrect digest: %+v", first)
	}
	wantMaintenance := map[string]string{
		"Просрочено": "2026-12-19", "В течение недели": "2026-12-27",
		"По пробегу через неделю": "2026-12-27", "Просрочено по пробегу": "",
	}
	for _, event := range first.UpcomingMaintenance {
		if date, ok := wantMaintenance[event.Title]; !ok || date != event.Date {
			t.Fatalf("unexpected maintenance event: %+v", event)
		}
		delete(wantMaintenance, event.Title)
	}
	noDigest(car, sunday.Add(time.Minute))
	if err := car.FinishWeeklyDigest(ctx, first, new(int64(42))); err != nil {
		t.Fatal(err)
	}
	noDigest(car, sunday.Add(time.Hour))
	var sentAt string
	if err := db.DB.QueryRowContext(ctx, `SELECT sent_at FROM weekly_digest_deliveries
		WHERE car_id = ? AND telegram_message_id = 42`, car.scope.CarID).Scan(&sentAt); err != nil || sentAt == "" {
		t.Fatalf("completed delivery missing: %q, %v", sentAt, err)
	}

	// These Sunday records arrive after the digest has already been sent.
	if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-20", Amount: 220000, Category: domain.Wash, Source: domain.Manual,
	}, "", nil); err != nil {
		t.Fatal(err)
	}
	for i, date := range []string{"2026-12-20", "2026-12-26"} {
		if _, _, err := car.CreateReading(ctx, []int64{10640, 10800}[i], date); err != nil {
			t.Fatal(err)
		}
	}
	next, err := car.ClaimWeeklyDigest(ctx, sunday.AddDate(0, 0, 7))
	if err != nil || next == nil || next.WeekSpendKopecks.String() != "1120000" ||
		next.WeekEntryCount != 2 || next.DistanceKm == nil || *next.DistanceKm != 160 {
		t.Fatalf("next week's digest = %+v, %v", next, err)
	}

	if _, err := db.UpdateNotifications(ctx, car.scope.UserID, domain.NotificationSettingsPatch{WeeklyDigest: new(false)}); err != nil {
		t.Fatal(err)
	}
	noDigest(car, sunday.AddDate(0, 0, 14))
	if _, err := db.UpdateNotifications(ctx, car.scope.UserID, domain.NotificationSettingsPatch{WeeklyDigest: new(true)}); err != nil {
		t.Fatal(err)
	}
	if err := db.ArchiveCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	noDigest(car, sunday.AddDate(0, 0, 14))
}

func TestWeeklyDigestConcurrentClaimsAndFailedSend(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	ctx := t.Context()
	if _, _, err := car.CreateReading(ctx, 10000, "2027-01-01"); err != nil {
		t.Fatal(err)
	}
	now := time.Date(2027, 1, 3, 7, 0, 0, 0, time.UTC)
	var wg sync.WaitGroup
	claims := make(chan *WeeklyDigest, 2)
	for range 2 {
		wg.Go(func() {
			if d, err := car.ClaimWeeklyDigest(ctx, now); err != nil {
				t.Error(err)
			} else if d != nil {
				claims <- d
			}
		})
	}
	wg.Wait()
	if len(claims) != 1 {
		t.Fatalf("got %d claims, want one", len(claims))
	}
	d := <-claims
	if d.WeekKey != "2026-W53" || d.DistanceKm != nil || d.WeeklyNormKopecks != nil || d.WeekSpendKopecks.Sign() != 0 {
		t.Fatalf("one reading and no expenses: %+v", d)
	}
	nextSunday := now.AddDate(0, 0, 7)
	next, err := db.NextReminderRun(ctx, ReminderJob{Scope: car.scope}, now, now.AddDate(0, 1, 0))
	if err != nil || !next.Equal(nextSunday) {
		t.Fatalf("next run after claim = %s, %v, want %s", next, err, nextSunday)
	}
	if err := car.FinishWeeklyDigest(ctx, d, nil); err != nil {
		t.Fatal(err)
	}
	if d, err := car.ClaimWeeklyDigest(ctx, now.Add(time.Second)); err != nil || d == nil {
		t.Fatalf("failed send should release claim: %+v, %v", d, err)
	}
}
