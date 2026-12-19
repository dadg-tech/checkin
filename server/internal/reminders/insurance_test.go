package reminders

import (
	"errors"
	"strconv"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func insurancePolicy(t *testing.T, car *store.CarStore, kind domain.InsurancePolicyKind, number, end string) domain.InsurancePolicy {
	t.Helper()
	policy, err := car.CreateInsurancePolicy(t.Context(), domain.InsurancePolicyInput{
		Company: "Альфа", PolicyNumber: number, Kind: kind, StartDate: "2026-01-01", EndDate: end,
	})
	if err != nil {
		t.Fatal(err)
	}
	return policy
}

func outboxKeys(t *testing.T, car *store.CarStore, carID domain.CarID) map[string]string {
	t.Helper()
	rows, err := car.DB.QueryContext(t.Context(), `SELECT dedup_key, state FROM reminder_outbox WHERE car_id = ?`, carID)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	got := map[string]string{}
	for rows.Next() {
		var key, state string
		if err := rows.Scan(&key, &state); err != nil {
			t.Fatal(err)
		}
		got[key] = state
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestInsuranceExpiryThresholdsAndDedup(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 4242)
	otherScope, otherCar := activeCar(t, db, 5252)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	today := now.Format(time.DateOnly)
	osago := insurancePolicy(t, car, domain.InsuranceOSAGO, "AAA", domain.AddCalendarDays(today, 30))
	kasko := insurancePolicy(t, car, domain.InsuranceKASKO, "BBB", domain.AddCalendarDays(today, 14))
	otherKind := insurancePolicy(t, car, domain.InsuranceOther, "CCC", domain.AddCalendarDays(today, 3))
	endsToday := insurancePolicy(t, car, domain.InsuranceOSAGO, "DDD", today)
	far := insurancePolicy(t, car, domain.InsuranceOSAGO, "EEE", domain.AddCalendarDays(today, 31))
	insurancePolicy(t, car, domain.InsuranceKASKO, "FFF", domain.AddCalendarDays(today, -1))
	foreign := insurancePolicy(t, otherCar, domain.InsuranceOSAGO, "ZZZ", domain.AddCalendarDays(today, 14))

	sender := &fakeSender{}
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	got, err := svc.CheckAndSend(ctx, scope)
	if err != nil || got.Sent != 4 {
		t.Fatalf("first check = %+v, %v", got, err)
	}
	joined := ""
	for _, msg := range sender.sends {
		if msg.chatID != 4242 {
			t.Fatalf("sent to %d", msg.chatID)
		}
		joined += msg.text + "\n"
	}
	for _, part := range []string{"ОСАГО", "КАСКО", "Другое", "срок сегодня", "Альфа"} {
		if !strings.Contains(joined, part) {
			t.Fatalf("missing %q in %s", part, joined)
		}
	}
	keys := outboxKeys(t, car, scope.CarID)
	for _, key := range []string{
		domain.InsuranceReminderKey(osago.ID, 30, osago.EndDate),
		domain.InsuranceReminderKey(kasko.ID, 14, kasko.EndDate),
		domain.InsuranceReminderKey(otherKind.ID, 3, otherKind.EndDate),
		domain.InsuranceReminderKey(endsToday.ID, 3, endsToday.EndDate),
	} {
		if keys[key] != "sent" {
			t.Fatalf("key %s = %q", key, keys[key])
		}
	}
	if len(keys) != 4 {
		t.Fatalf("outbox keys = %+v", keys)
	}

	restart, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if got, err = restart.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 || len(sender.sends) != 1 {
		t.Fatalf("restart = %+v sends %d, %v", got, len(sender.sends), err)
	}
	if got, err = svc.CheckAndSend(ctx, otherScope); err != nil || got.Sent != 1 || sender.sends[len(sender.sends)-1].chatID != 5252 {
		t.Fatalf("other car = %+v, %v", got, err)
	}
	if outboxKeys(t, otherCar, otherScope.CarID)[domain.InsuranceReminderKey(foreign.ID, 14, foreign.EndDate)] != "sent" {
		t.Fatal("foreign policy was not delivered on its own car")
	}

	if _, err = db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(false), Overdue: new(true)}); err != nil {
		t.Fatal(err)
	}
	now = now.AddDate(0, 0, 16)
	if got, err = svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 {
		t.Fatalf("preferences off = %+v, %v", got, err)
	}
	if _, err = db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{DueSoon: new(true)}); err != nil {
		t.Fatal(err)
	}
	before := len(sender.sends)
	if got, err = svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 2 {
		t.Fatalf("14-day follow-up = %+v, %v", got, err)
	}
	keys = outboxKeys(t, car, scope.CarID)
	follow := domain.InsuranceReminderKey(osago.ID, 14, osago.EndDate)
	opened := domain.InsuranceReminderKey(far.ID, 30, far.EndDate)
	if keys[follow] != "sent" || keys[opened] != "sent" {
		t.Fatalf("follow-up keys = %+v", keys)
	}
	if got, err = svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 || len(sender.sends) != before+1 {
		t.Fatalf("duplicate follow-up = %+v sends %d, %v", got, len(sender.sends), err)
	}
}

func TestInsuranceReminderDedupOnRetry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 4242)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	policy := insurancePolicy(t, car, domain.InsuranceKASKO, "BBB", domain.AddCalendarDays(now.Format(time.DateOnly), 14))
	sender := &fakeSender{failChat: 4242}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if _, err = svc.CheckAndSend(ctx, scope); !errors.Is(err, errSend) {
		t.Fatal(err)
	}
	if outboxKeys(t, car, scope.CarID)[domain.InsuranceReminderKey(policy.ID, 14, policy.EndDate)] != "pending" {
		t.Fatalf("after refusal: %+v", outboxKeys(t, car, scope.CarID))
	}
	sender.failChat = 0
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 || len(sender.sends) != 2 {
		t.Fatalf("retry = %+v sends %d, %v", got, len(sender.sends), err)
	}
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 0 || len(sender.sends) != 2 {
		t.Fatalf("second retry = %+v sends %d, %v", got, len(sender.sends), err)
	}
	if outboxKeys(t, car, scope.CarID)[domain.InsuranceReminderKey(policy.ID, 14, policy.EndDate)] != "sent" {
		t.Fatalf("after retry: %+v", outboxKeys(t, car, scope.CarID))
	}
}

func TestInsuranceReminderButton(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	sender, messages := captureTelegram(t)
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	policy := insurancePolicy(t, car, domain.InsuranceOSAGO, "AAA", domain.AddCalendarDays(now.Format(time.DateOnly), 30))
	svc, err := New(db, sender, "https://garage.example", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 {
		t.Fatalf("send = %+v, %v", got, err)
	}
	rows := (<-messages).keyboard.InlineKeyboard
	want := "c" + strconv.FormatInt(int64(scope.CarID), 36) + ":insurance:" + strconv.FormatInt(policy.ID, 10) + ":" + policy.EndDate
	if len(rows) != 2 || len(rows[0]) != 1 || rows[0][0].Text != "Продлил" || rows[0][0].CallbackData != want || len(want) > 64 {
		t.Fatalf("button = %+v, want %s", rows, want)
	}
	if rows[1][0].Text != "Напомнить через неделю" || rows[1][0].CallbackData != "c"+strconv.FormatInt(int64(scope.CarID), 36)+":week" {
		t.Fatalf("week button = %+v", rows[1])
	}
	sender.SetPollingEnabled(false)
	later := insurancePolicy(t, car, domain.InsuranceKASKO, "BBB", domain.AddCalendarDays(now.Format(time.DateOnly), 14))
	if got, err := svc.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 {
		t.Fatalf("plain send = %+v, %v", got, err)
	}
	if rows = (<-messages).keyboard.InlineKeyboard; len(rows) != 0 {
		t.Fatalf("polling disabled keyboard = %+v for %d", rows, later.ID)
	}
}

func TestInsuranceRemindersRespectQuietHours(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 4242)
	zone := time.FixedZone("MSK", 3*60*60)
	now := time.Date(2026, 12, 11, 22, 0, 0, 0, zone)
	insurancePolicy(t, car, domain.InsuranceOSAGO, "AAA", domain.AddCalendarDays(now.Format(time.DateOnly), 3))
	if _, err := db.UpdateNotifications(ctx, scope.UserID, domain.NotificationSettingsPatch{MonthlyReport: new(false), MissedFuel: new(false)}); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	hours := Hours{start: 9, end: 21}
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 0 || len(sender.sends) != 0 {
		t.Fatalf("quiet hours = %+v sends %d, %v", got, len(sender.sends), err)
	}
	now = time.Date(2026, 12, 11, 10, 0, 0, 0, zone)
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 1 || !strings.Contains(sender.sends[0].text, "ОСАГО") {
		t.Fatalf("open hours = %+v, %v, %+v", got, err, sender.sends)
	}
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 0 || len(sender.sends) != 1 {
		t.Fatalf("repeat during open hours = %+v sends %d, %v", got, len(sender.sends), err)
	}
}
