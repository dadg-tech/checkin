package reminders

import (
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestWarrantyDelivery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	e, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Category: domain.Service, Date: "2024-12-19", Source: domain.Manual, Amount: 90000}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 12, 4, 12, 0, 0, 0, time.UTC)
	const id = "a2345678-1234-4321-8123-123456789abc"
	w := domain.WarrantyInput{ExpenseID: &e.ID, Title: "АКБ", Months: 24, StartDate: e.Date}
	save := func() {
		t.Helper()
		if err := car.SaveWarranty(ctx, id, w, now.Format(time.DateOnly)); err != nil {
			t.Fatal(err)
		}
	}
	save()
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	check := func(want int) {
		t.Helper()
		got, err := svc.CheckAndSend(ctx, scope)
		if err != nil || int(got.Sent) != want || got.Checked != 1 {
			t.Fatalf("expected %d, got %+v %v", want, got, err)
		}
	}
	check(0)
	now = now.AddDate(0, 0, 1)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(false)}); err != nil {
		t.Fatal(err)
	}
	check(0)
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(true)}); err != nil {
		t.Fatal(err)
	}
	sender.failChat = 1234
	if _, err := svc.CheckAndSend(ctx, scope); !errors.Is(err, errSend) {
		t.Fatal(err)
	}
	sender.failChat = 0
	check(1)
	if len(sender.sends) != 2 || !strings.Contains(sender.sends[1].text, "АКБ · до 19 декабря 2026") {
		t.Fatalf("messages: %+v", sender.sends)
	}
	w.Title = "Новая АКБ"
	save()
	check(0)
	w.Months = 25
	save()
	check(0)
	now = now.AddDate(0, 1, 0)
	check(1)
	check(0)
}

func TestWarrantyMileageForecastAndExpiry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	e, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{Category: domain.Service, Date: "2026-10-01", Source: domain.Manual, Amount: 90000}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	const id = "b2345678-1234-4321-8123-123456789abc"
	w := domain.WarrantyInput{ExpenseID: &e.ID, Title: "Рейка", Months: 6, StartDate: e.Date, StartKm: new(int64(40000)), DistanceKm: new(int64(10000))}
	if err := car.SaveWarranty(ctx, id, w, today); err != nil {
		t.Fatal(err)
	}
	read := func(km int64, date string) {
		if _, _, err := car.CreateReading(ctx, km, date); err != nil {
			t.Fatal(err)
		}
	}
	sender := &fakeSender{}
	svc, _ := New(db, sender, "", func() time.Time { return time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC) })
	read(48300, "2026-12-01")
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 {
		t.Fatalf("single reading: %+v, %v", got, err)
	}
	read(49300, today)
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 || !strings.Contains(sender.sends[0].text, "18 декабря 2026") {
		t.Fatalf("forecast: %+v, %v, %v", got, err, sender.sends)
	}
	read(50000, today)
	items, err := car.Warranties(ctx, today)
	if err != nil || len(items) != 1 || !items[0].Expired || items[0].DueSoon {
		t.Fatalf("expired: %+v, %v", items, err)
	}
}
