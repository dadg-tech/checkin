package reminders

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestCombinedEventsShareOneDigest(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	if _, _, err := car.CreateReading(ctx, 84200, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	dueKm := int64(200000)
	service := domain.NewMaintenance(domain.MaintenanceService)
	service.Title, service.DueOdometerKm = "Колодки", &dueKm
	if _, err := car.CreateMaintenance(ctx, service, today); err != nil {
		t.Fatal(err)
	}
	due := today
	doc := domain.NewMaintenance(domain.MaintenanceDocument)
	doc.Title, doc.DueDate = "Техосмотр", &due
	if _, err := car.CreateMaintenance(ctx, doc, today); err != nil {
		t.Fatal(err)
	}
	policy := insurancePolicy(t, car, domain.InsuranceOSAGO, "AAA", domain.AddCalendarDays(today, 14))

	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CheckAndSend(ctx, scope)
	if err != nil || result.Sent != 3 || result.Skipped != 1 {
		t.Fatalf("check = %+v, %v", result, err)
	}
	if len(messages) != 1 {
		t.Fatalf("got %d messages, want one digest", len(messages))
	}
	msg := <-messages
	for _, want := range []string{"Дела по машине", "Техосмотр", "ОСАГО", "Альфа", "AAA", "Обновите пробег для ТО"} {
		if !strings.Contains(msg.text, want) {
			t.Errorf("digest missing %q: %s", want, msg.text)
		}
	}
	if strings.Count(msg.text, "•") != 3 {
		t.Errorf("digest bullets = %d, text:\n%s", strings.Count(msg.text, "•"), msg.text)
	}
	week := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":week"
	var sawWeek, sawMenu bool
	for _, row := range msg.keyboard.InlineKeyboard {
		for _, button := range row {
			if button.Text == "Напомнить через неделю" && button.CallbackData == week && len(week) <= 64 {
				sawWeek = true
			}
			if button.Text == "Уведомления" && button.CallbackData == "notif:menu" {
				sawMenu = true
			}
		}
	}
	if !sawWeek || !sawMenu {
		t.Fatalf("digest buttons week=%t menu=%t %+v", sawWeek, sawMenu, msg.keyboard.InlineKeyboard)
	}
	keys := outboxKeys(t, car, scope.CarID)
	if keys[domain.InsuranceReminderKey(policy.ID, 14, policy.EndDate)] != "sent" {
		t.Fatalf("insurance outbox = %+v", keys)
	}
	var sent int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_outbox WHERE car_id = ? AND state = 'sent'`, scope.CarID).Scan(&sent); err != nil || sent != 3 {
		t.Fatalf("sent outbox = %d, %v, keys %+v", sent, err, keys)
	}
	again, err := svc.CheckAndSend(ctx, scope)
	if err != nil || again.Sent != 0 || len(messages) != 0 {
		t.Fatalf("second check = %+v, %v, msgs=%d", again, err, len(messages))
	}
}

func TestCombinedDigestOutboxDedupOnRetry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 4242)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	today := now.Format(time.DateOnly)
	due := today
	item := domain.NewMaintenance(domain.MaintenanceDocument)
	item.Title, item.DueDate = "Масло", &due
	if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	policy := insurancePolicy(t, car, domain.InsuranceKASKO, "BBB", domain.AddCalendarDays(today, 14))
	sender := &fakeSender{failChat: 4242}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err = svc.CheckAndSend(ctx, scope); err == nil {
		t.Fatal("expected refusal")
	}
	if len(sender.sends) != 1 {
		t.Fatalf("refusal sent %d messages, want 1 bundled attempt", len(sender.sends))
	}
	var pending int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_outbox WHERE car_id = ? AND state = 'pending'`, scope.CarID).Scan(&pending); err != nil || pending != 2 {
		t.Fatalf("pending = %d, %v, keys %+v", pending, err, outboxKeys(t, car, scope.CarID))
	}
	sender.failChat = 0
	got, err := svc.CheckAndSend(ctx, scope)
	if err != nil || got.Sent != 2 || len(sender.sends) != 2 {
		t.Fatalf("retry = %+v sends %d, %v", got, len(sender.sends), err)
	}
	text := sender.sends[1].text
	if !strings.Contains(text, "Масло") || !strings.Contains(text, "КАСКО") {
		t.Fatalf("retry text = %s", text)
	}
	keys := outboxKeys(t, car, scope.CarID)
	if keys[domain.InsuranceReminderKey(policy.ID, 14, policy.EndDate)] != "sent" {
		t.Fatalf("after retry %+v", keys)
	}
	if got, err = svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 || len(sender.sends) != 2 {
		t.Fatalf("duplicate = %+v sends %d, %v", got, len(sender.sends), err)
	}
}

func TestSingleDueEventKeepsItsOwnMessage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	const today = "2026-12-11"
	due := today
	item := domain.NewMaintenance(domain.MaintenanceDocument)
	item.Title, item.DueDate = "Техосмотр", &due
	if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CheckAndSend(ctx, scope)
	if err != nil || result.Sent != 1 {
		t.Fatalf("check = %+v, %v", result, err)
	}
	if len(messages) != 1 {
		t.Fatalf("got %d messages", len(messages))
	}
	msg := <-messages
	if strings.Contains(msg.text, "Дела по машине") || !strings.Contains(msg.text, "Техосмотр") {
		t.Fatalf("single event was rewritten as a digest: %s", msg.text)
	}
	var done, week bool
	for _, row := range msg.keyboard.InlineKeyboard {
		for _, button := range row {
			if button.Text == "Выполнено" {
				done = true
			}
			if button.Text == "Напомнить через неделю" {
				week = true
			}
		}
	}
	if !done || !week {
		t.Fatalf("single reminder buttons done=%t week=%t %+v", done, week, msg.keyboard.InlineKeyboard)
	}
}
