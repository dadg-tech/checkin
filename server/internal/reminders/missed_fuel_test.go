package reminders

import (
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMissedFuelTelegram(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, first := activeCar(t, db, 1234)
	if err := db.GrantWhitelist(ctx, 1234); err != nil {
		t.Fatal(err)
	}
	option, err := db.CreateCar(ctx, scope.UserID, "Вторая")
	if err != nil {
		t.Fatal(err)
	}
	second := db.ForCar(domain.CarScope{UserID: scope.UserID, CarID: option.ID})
	for _, date := range []string{"2026-11-11", "2026-11-18", "2026-11-25", "2026-12-02"} {
		addExpense(t, first, date, 245000)
		addExpense(t, second, date, 150000)
	}
	settings, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{
		MonthlyReport: new(false), DueSoon: new(false), Overdue: new(false),
	})
	if err != nil || !settings.MissedFuel {
		t.Fatalf("independent default: %+v, %v", settings, err)
	}

	now := time.Date(2026, 12, 12, 10, 0, 0, 0, time.UTC)
	sender, messages := captureTelegram(t)
	// A fresh service on each check also exercises persistence across restarts.
	service := func() *Service {
		t.Helper()
		svc, err := New(db, sender, "", func() time.Time { return now })
		if err != nil {
			t.Fatal(err)
		}
		return svc
	}
	check := func(want int) {
		t.Helper()
		if _, err := service().CheckAll(ctx); err != nil || len(messages) != want {
			t.Fatalf("at %s got %d messages, %v, want %d", now, len(messages), err, want)
		}
	}
	if _, err := service().CheckAndSend(ctx, scope); err != nil || len(messages) != 0 {
		t.Fatalf("manual check sent %d messages, %v", len(messages), err)
	}
	sender.SetPollingEnabled(false)
	check(0)
	sender.SetPollingEnabled(true)
	toggle := func(enabled bool) {
		t.Helper()
		if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{MissedFuel: &enabled}); err != nil {
			t.Fatal(err)
		}
	}
	toggle(false)
	check(0)
	toggle(true)
	if _, err := service().checkAll(ctx, Hours{start: 8, end: 10}); err != nil || len(messages) != 0 {
		t.Fatalf("delivery after closing time: %d messages, %v", len(messages), err)
	}
	check(1)
	msg := <-messages
	if msg.parseMode != "HTML" || msg.disableNotification != "true" {
		t.Fatalf("missed fuel delivery = parse_mode %q, disable_notification %q", msg.parseMode, msg.disableNotification)
	}
	for _, want := range []string{"Мой автомобиль", "заправка", "2 450 ₽"} {
		if !strings.Contains(msg.text, want) {
			t.Errorf("missing %q in %q", want, msg.text)
		}
	}
	actions := map[string]string{"Записать 2 450 ₽": "save", "Другая сумма": "other", "Не было": "no"}
	prefix := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":fuelgap:"
	var notificationID int64
	var disablePrompts bool
	for _, row := range msg.keyboard.InlineKeyboard {
		for _, button := range row {
			if button.Text == "Отключить подсказки" {
				if button.CallbackData != "notif:off:missedFuel" {
					t.Fatalf("unexpected disable prompt callback: %+v", button)
				}
				disablePrompts = true
				continue
			}
			action, ok := actions[button.Text]
			rawID, valid := strings.CutPrefix(button.CallbackData, prefix+action+":")
			id, err := strconv.ParseInt(rawID, 36, 64)
			if !ok || !valid || err != nil || id <= 0 || (notificationID != 0 && notificationID != id) {
				t.Fatalf("unexpected fuel button: %+v", button)
			}
			notificationID = id
			delete(actions, button.Text)
		}
	}
	if len(actions) != 0 {
		t.Fatalf("missing buttons: %v", actions)
	}
	if !disablePrompts {
		t.Fatal("missing disable prompts button")
	}

	// Even a different car must wait 72 hours after the owner's last alert.
	// Once eligible it gets a turn before the first car can repeat.
	now = now.Add(72*time.Hour - time.Minute)
	check(0)
	now = now.Add(time.Minute)
	check(1)
	if got := (<-messages).text; !strings.Contains(got, option.Name) || !strings.Contains(got, "1 500 ₽") {
		t.Fatalf("wrong car after cooldown: %q", got)
	}
}
