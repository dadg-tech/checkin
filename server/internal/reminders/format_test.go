package reminders

import (
	"context"
	"net/url"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMaintenanceDigestBundlesItems(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	for _, title := range []string{"Масло", "ОСАГО", "Шины"} {
		kind := domain.MaintenanceService
		if title == "ОСАГО" {
			kind = domain.MaintenanceDocument
		}
		due := today
		item := domain.NewMaintenance(kind)
		item.Title, item.DueDate = title, &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
	}
	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CheckAndSend(ctx, scope)
	if err != nil || result.Checked != 3 || result.Sent != 3 || result.Skipped != 0 {
		t.Fatalf("first check = %+v, %v, want Checked=3 Sent=3", result, err)
	}
	if len(messages) != 1 {
		t.Fatalf("got %d Telegram messages, want one digest", len(messages))
	}
	msg := <-messages
	if msg.parseMode != "HTML" {
		t.Fatalf("digest parse_mode = %q, want HTML", msg.parseMode)
	}
	if msg.disableNotification == "true" {
		t.Error("due-today digest should notify audibly")
	}
	for _, want := range []string{"Дела по машине", "Мой автомобиль", "Масло", "ОСАГО", "Шины", "Срок сегодня"} {
		if !strings.Contains(msg.text, want) {
			t.Errorf("digest missing %q: %s", want, msg.text)
		}
	}
	if strings.Count(msg.text, "•") != 3 {
		t.Errorf("digest should have 3 bullets: %s", msg.text)
	}
	var notifications, allCases bool
	for _, row := range msg.keyboard.InlineKeyboard {
		for _, button := range row {
			if button.Text == "Уведомления" && button.CallbackData == "notif:menu" {
				notifications = true
			}
			if button.Text == "Все дела" && button.WebApp != nil {
				allCases = true
				if reminderDestination(t, button.WebApp.URL) != "https://garage.example/?car=1&tab=maintenance" {
					t.Errorf("unexpected digest destination: %s", button.WebApp.URL)
				}
				if strings.Contains(button.WebApp.URL, "item=") {
					t.Errorf("digest destination must not carry item: %s", button.WebApp.URL)
				}
			}
		}
	}
	if !notifications || !allCases {
		t.Fatalf("missing digest buttons: notifications=%t allCases=%t keyboard=%+v", notifications, allCases, msg.keyboard.InlineKeyboard)
	}

	var deliveries, sentOutbox, retention int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_deliveries WHERE car_id = ?`, scope.CarID).Scan(&deliveries); err != nil || deliveries != 3 {
		t.Fatalf("reminder_deliveries = %d, %v", deliveries, err)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_outbox WHERE car_id = ? AND state = 'sent'`, scope.CarID).Scan(&sentOutbox); err != nil || sentOutbox != 3 {
		t.Fatalf("sent reminder_outbox = %d, %v", sentOutbox, err)
	}
	// Retention tracks one notification event per Telegram message.
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM retention_events
		WHERE car_id = ? AND event = 'notification_sent' AND notification_kind = 'maintenance'`, scope.CarID).Scan(&retention); err != nil || retention != 1 {
		t.Fatalf("maintenance retention events = %d, %v", retention, err)
	}

	second, err := svc.CheckAndSend(ctx, scope)
	if err != nil || second.Sent != 0 || second.Checked != 3 || second.Skipped != 3 {
		t.Fatalf("second check = %+v, %v", second, err)
	}
	if len(messages) != 0 {
		t.Fatalf("second check sent %d duplicate messages", len(messages))
	}
}

func TestTelegramSilentAndAudibleDelivery(t *testing.T) {
	t.Parallel()
	const today = "2026-12-11"
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)

	t.Run("overdue is audible", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		due := "2026-12-10"
		item := domain.NewMaintenance(domain.MaintenanceDocument)
		item.Title, item.DueDate = "ОСАГО", &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification == "true" {
			t.Fatalf("overdue delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
	})

	t.Run("due today is audible", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		due := today
		item := domain.NewMaintenance(domain.MaintenanceService)
		item.Title, item.DueDate = "Масло", &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification == "true" {
			t.Fatalf("due-today delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
	})

	t.Run("scheduled is audible", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		if _, _, err := car.CreateReminderOn(ctx, "Проверить шины", today, "check-tires", today); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification == "true" {
			t.Fatalf("scheduled delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
		if !strings.Contains(msg.text, "Напоминание") || !strings.Contains(msg.text, "Проверить шины") {
			t.Fatalf("unexpected scheduled text: %s", msg.text)
		}
	})

	t.Run("early due soon is silent", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		due := "2026-12-20"
		item := domain.NewMaintenance(domain.MaintenanceDocument)
		item.Title, item.DueDate = "ОСАГО", &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification != "true" {
			t.Fatalf("early due-soon delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
	})

	t.Run("warranty is silent", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		const warrantyToday = "2026-12-12"
		e, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
			Category: domain.Service, Date: "2024-12-19", Source: domain.Manual, Amount: 90000,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		const id = "c2345678-1234-4321-8123-123456789abc"
		if err := car.SaveWarranty(ctx, id, domain.WarrantyInput{
			ExpenseID: &e.ID, Title: "АКБ", Months: 24, StartDate: e.Date,
		}, warrantyToday); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		warrantyNow := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
		svc, _ := New(db, sender, "", func() time.Time { return warrantyNow })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification != "true" {
			t.Fatalf("warranty delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
		if !strings.Contains(msg.text, "Найдите чек") || !strings.Contains(msg.text, "Заканчивается гарантия") || !strings.Contains(msg.text, "АКБ") || !strings.Contains(msg.text, "Всё ок или записать симптом на диагностику?") {
			t.Fatalf("unexpected warranty text: %s", msg.text)
		}
	})

	t.Run("monthly report is silent", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		_, car := activeCar(t, db, 1234)
		addExpense(t, car, "2026-12-20", 10000)
		sender, messages := captureTelegram(t)
		now := time.Date(2027, 1, 1, 10, 0, 0, 0, time.UTC)
		svc, _ := New(db, sender, "", func() time.Time { return now })
		if _, err := svc.CheckAll(ctx); err != nil {
			t.Fatal(err)
		}
		if len(messages) != 1 {
			t.Fatalf("got %d messages, want monthly report", len(messages))
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification != "true" {
			t.Fatalf("monthly delivery parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
	})

	t.Run("standalone mileage prompt is silent", func(t *testing.T) {
		ctx := t.Context()
		db := reminderStore(t)
		scope, car := activeCar(t, db, 1234)
		if _, _, err := car.CreateReading(ctx, 84200, "2026-11-01"); err != nil {
			t.Fatal(err)
		}
		dueKm := int64(95000)
		item := domain.NewMaintenance(domain.MaintenanceService)
		item.Title, item.DueOdometerKm = "Масло", &dueKm
		if _, err := car.CreateMaintenance(ctx, item, "2026-11-01"); err != nil {
			t.Fatal(err)
		}
		sender, messages := captureTelegram(t)
		staleNow := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
		svc, _ := New(db, sender, "", func() time.Time { return staleNow })
		if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
			t.Fatalf("check = %+v, %v", result, err)
		}
		msg := <-messages
		if msg.parseMode != "HTML" || msg.disableNotification != "true" {
			t.Fatalf("mileage prompt parse_mode=%q disable_notification=%q", msg.parseMode, msg.disableNotification)
		}
		if !strings.Contains(msg.text, "Обновите пробег для ТО") {
			t.Fatalf("unexpected mileage prompt: %s", msg.text)
		}
	})
}

func TestTelegramHTMLFormattingEscapesUserText(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const carName = "<b>Car & <script>"
	if _, err := db.DB.ExecContext(ctx, "UPDATE cars SET name = ? WHERE id = ?", carName, scope.CarID); err != nil {
		t.Fatal(err)
	}
	const today = "2026-12-11"
	due := today
	item := domain.NewMaintenance(domain.MaintenanceDocument)
	item.Title, item.DueDate = "<script>& Масло", &due
	if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
		t.Fatal(err)
	}
	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if result, err := svc.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
		t.Fatalf("check = %+v, %v", result, err)
	}
	msg := <-messages
	if msg.parseMode != "HTML" {
		t.Fatalf("parse_mode = %q, want HTML", msg.parseMode)
	}
	if strings.Contains(msg.text, "<script>") || strings.Contains(msg.text, "<b>Car") {
		t.Fatalf("unescaped user text in HTML message: %s", msg.text)
	}
	for _, want := range []string{"&lt;script&gt;&amp; Масло", "&lt;b&gt;Car &amp; &lt;script&gt;"} {
		if !strings.Contains(msg.text, want) {
			t.Errorf("message missing escaped %q: %s", want, msg.text)
		}
	}
}

func TestUnrelatedReminderDoesNotSuppressStaleMileagePrompt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	if _, _, err := car.CreateReading(ctx, 84200, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	dueKm := int64(95000)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Масло", &dueKm
	if _, err := car.CreateMaintenance(ctx, item, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	const today = "2026-12-01"
	if _, _, err := car.CreateReminderOn(ctx, "Проверить шины", today, "check-tires", today); err != nil {
		t.Fatal(err)
	}
	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CheckAndSend(ctx, scope)
	if err != nil || result.Sent != 2 || result.Skipped != 1 {
		t.Fatalf("check = %+v, %v, want scheduled + silent mileage prompt", result, err)
	}
	if len(messages) != 2 {
		t.Fatalf("got %d messages, want scheduled reminder + silent mileage prompt", len(messages))
	}
	first := <-messages
	second := <-messages
	if !strings.Contains(first.text, "Проверить шины") || first.disableNotification == "true" {
		t.Fatalf("unexpected scheduled reminder: %+v", first)
	}
	if !strings.Contains(second.text, "Обновите пробег для ТО") || second.disableNotification != "true" {
		t.Fatalf("unexpected standalone mileage prompt: %+v", second)
	}
	again, err := svc.CheckAndSend(ctx, scope)
	if err != nil || again.Sent != 0 || len(messages) != 0 {
		t.Fatalf("second check = %+v, %v, msgs=%d", again, err, len(messages))
	}
}

func TestMaintenanceDigestSplitsMoreThanFiveItems(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	titles := []string{"Дело 1", "Дело 2", "Дело 3", "Дело 4", "Дело 5", "Дело 6"}
	for _, title := range titles {
		due := today
		item := domain.NewMaintenance(domain.MaintenanceDocument)
		item.Title, item.DueDate = title, &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
	}
	sender, messages := captureTelegram(t)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CheckAndSend(ctx, scope)
	if err != nil || result.Checked != 6 || result.Sent != 6 || result.Skipped != 0 {
		t.Fatalf("first check = %+v, %v, want Checked=6 Sent=6", result, err)
	}
	if len(messages) != 2 {
		t.Fatalf("got %d messages, want 2 (batch of 5 + 1)", len(messages))
	}
	first, second := <-messages, <-messages
	combined := first.text + "\n" + second.text
	for _, title := range titles {
		if !strings.Contains(combined, title) {
			t.Errorf("missing %q across split messages:\n%s", title, combined)
		}
	}
	if strings.Count(first.text, "•") != 5 {
		t.Errorf("first digest should render 5 items, got:\n%s", first.text)
	}
	var deliveries int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_deliveries WHERE car_id = ?`, scope.CarID).Scan(&deliveries); err != nil || deliveries != 6 {
		t.Fatalf("deliveries = %d, %v", deliveries, err)
	}
	if again, err := svc.CheckAndSend(ctx, scope); err != nil || again.Sent != 0 {
		t.Fatalf("second check = %+v, %v", again, err)
	}
}

func TestMaintenanceDigestLinkRefAndOutboxRecovery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	for _, title := range []string{"Масло", "ОСАГО"} {
		due := today
		item := domain.NewMaintenance(domain.MaintenanceDocument)
		item.Title, item.DueDate = title, &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)

	// 1. Explicit refusal retries cleanly without stranding any item in uncertain.
	refuse := &fakeSender{failChat: 1234}
	svcRefuse, _ := New(db, refuse, "https://garage.example", func() time.Time { return now })
	if res, err := svcRefuse.CheckAndSend(ctx, scope); err == nil || res.Sent != 0 {
		t.Fatalf("expected refusal error, got %+v, %v", res, err)
	}
	var pendingCount int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_outbox WHERE car_id = ? AND state = 'pending'`, scope.CarID).Scan(&pendingCount); err != nil || pendingCount != 2 {
		t.Fatalf("expected 2 pending outbox rows after refusal, got %d, %v", pendingCount, err)
	}

	// 2. Retry succeeds and records a single matching retention ref that opens cleanly.
	sender, messages := captureTelegram(t)
	svc, _ := New(db, sender, "https://garage.example", func() time.Time { return now })
	res, err := svc.CheckAndSend(ctx, scope)
	if err != nil || res.Sent != 2 || len(messages) != 1 {
		t.Fatalf("retry check = %+v, %v, msgs=%d", res, err, len(messages))
	}
	msg := <-messages
	var linkURL string
	for _, row := range msg.keyboard.InlineKeyboard {
		for _, btn := range row {
			if btn.Text == "Все дела" && btn.WebApp != nil {
				linkURL = btn.WebApp.URL
			}
		}
	}
	parsed, err := url.Parse(linkURL)
	if err != nil {
		t.Fatal(err)
	}
	ref := parsed.Query().Get("notification")
	if ref == "" {
		t.Fatalf("missing notification ref in %q", linkURL)
	}
	db.RecordRetentionNotificationOpened(ctx, scope.UserID, scope.CarID, ref, 0, now.Add(time.Minute))
	var opened int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM retention_events WHERE car_id = ? AND event = 'notification_opened' AND notification_kind = 'maintenance'`, scope.CarID).Scan(&opened); err != nil || opened != 1 {
		t.Fatalf("expected 1 attributed notification_opened for digest ref, got %d, %v", opened, err)
	}

	// 3. Exported SendMaintenanceReminder keeps plain-text contract for unescaped caller text.
	if _, err := sender.SendMaintenanceReminder(ctx, 1234, "Колодки <передние>", "", scope.CarID, domain.MaintenanceItem{ID: 1}, false); err != nil {
		t.Fatal(err)
	}
	plain := <-messages
	if plain.parseMode != "" || plain.text != "Колодки <передние>" {
		t.Fatalf("exported SendMaintenanceReminder should send plain text, got parse_mode=%q text=%q", plain.parseMode, plain.text)
	}
}

type timeoutSender struct{}

func (timeoutSender) SendReminder(context.Context, int64, string, string) (int64, error) {
	return 0, context.DeadlineExceeded
}

func TestMaintenanceDigestAmbiguousTimeoutPreventsDuplicate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1234)
	const today = "2026-12-11"
	for _, title := range []string{"Масло", "ОСАГО"} {
		due := today
		item := domain.NewMaintenance(domain.MaintenanceDocument)
		item.Title, item.DueDate = title, &due
		if _, err := car.CreateMaintenance(ctx, item, today); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	svcTimeout, _ := New(db, timeoutSender{}, "", func() time.Time { return now })
	if res, err := svcTimeout.CheckAndSend(ctx, scope); err == nil || res.Sent != 0 {
		t.Fatalf("expected timeout error, got %+v, %v", res, err)
	}
	var uncertain int
	if err := db.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_outbox WHERE car_id = ? AND state = 'uncertain'`, scope.CarID).Scan(&uncertain); err != nil || uncertain != 2 {
		t.Fatalf("expected 2 uncertain rows after timeout, got %d, %v", uncertain, err)
	}
	healthy := &fakeSender{}
	svcHealthy, _ := New(db, healthy, "", func() time.Time { return now })
	if res, err := svcHealthy.CheckAndSend(ctx, scope); err != nil || res.Sent != 0 || len(healthy.sends) != 0 {
		t.Fatalf("uncertain digest should not duplicate: %+v, %v, sends=%d", res, err, len(healthy.sends))
	}
}

func reminderText(item domain.MaintenanceItem, car domain.Car, today string) string {
	return maintenanceItemText(item, car, today, "", "")
}
