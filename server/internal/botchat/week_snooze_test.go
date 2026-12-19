package botchat

import (
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestWeekSnoozeOwnerOnlyAndIdempotent(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, _ := setupFamilyBot(t)
	owner := garage.account.ForCar(domain.CarScope{UserID: garage.scope.UserID, CarID: shared.ID})
	due := "2026-12-15"
	task := domain.NewMaintenance(domain.MaintenanceDocument)
	task.Title, task.DueDate = "Техосмотр", &due
	item, err := owner.CreateMaintenance(ctx, task, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	policy, err := owner.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Альфа", PolicyNumber: "AAA", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-01-10", EndDate: "2027-01-10",
	})
	if err != nil {
		t.Fatal(err)
	}
	const messageID = 41
	keys := []string{
		"item:" + strconv.FormatInt(item.ID, 10) + ":stage:due_soon:date:2026-12-15:km:none",
		domain.InsuranceReminderKey(policy.ID, 30, policy.EndDate),
	}
	for _, key := range keys {
		if _, err := garage.account.DB.ExecContext(ctx, `
			INSERT INTO reminder_outbox (car_id, dedup_key, state, attempt, telegram_message_id)
			VALUES (?, ?, 'sent', 'test', ?)`, shared.ID, key, messageID); err != nil {
			t.Fatal(err)
		}
	}
	data := callbackCarKey(shared.ID) + ":week"
	tap := func(user int64) {
		t.Helper()
		update := callbackUpdate(user, user, data)
		update.CallbackQuery.Message.Message.ID = messageID
		svc.HandleUpdate(ctx, update)
	}
	snoozeDate := func() string {
		t.Helper()
		var when string
		err := garage.account.DB.QueryRowContext(ctx, `
			SELECT remind_on FROM reminder_snoozes WHERE car_id = ? AND maintenance_item_id = ?`, shared.ID, item.ID).Scan(&when)
		if err != nil {
			t.Fatal(err)
		}
		return when
	}
	followUps := func() int {
		t.Helper()
		var n int
		if err := garage.account.DB.QueryRowContext(ctx, `
			SELECT count(*) FROM scheduled_reminders WHERE car_id = ? AND sent_at IS NULL`, shared.ID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	tap(811)
	if len(msg.callbacks) == 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "владел") {
		t.Fatalf("editor callback = %v", msg.callbacks)
	}
	var snoozes int
	if err := garage.account.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_snoozes WHERE car_id = ?`, shared.ID).Scan(&snoozes); err != nil || snoozes != 0 || followUps() != 0 {
		t.Fatalf("editor snoozed the car: snoozes=%d followUps=%d err=%v", snoozes, followUps(), err)
	}

	tap(888)
	if err := garage.account.DB.QueryRowContext(ctx, `SELECT count(*) FROM reminder_snoozes WHERE car_id = ?`, shared.ID).Scan(&snoozes); err != nil || snoozes != 0 || followUps() != 0 {
		t.Fatalf("foreign user snoozed the car: snoozes=%d followUps=%d err=%v callbacks=%v", snoozes, followUps(), err, msg.callbacks)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	tap(777)
	if when := snoozeDate(); when != "2026-12-18" || followUps() != 1 {
		t.Fatalf("snooze = %s followUps=%d", when, followUps())
	}
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "Напомню через неделю") || !strings.Contains(card.Text, "18 декабря 2026") || !strings.Contains(card.Text, "Семейная BMW") {
		t.Fatalf("confirmation = %q", card.Text)
	}
	if _, items, err := owner.Maintenance(ctx, "2026-12-11"); err != nil || len(items) != 1 || items[0].DueDate == nil || *items[0].DueDate != due {
		t.Fatalf("snooze moved the deadline: %+v, %v", items, err)
	}

	tap(777)
	if when := snoozeDate(); when != "2026-12-18" || followUps() != 1 {
		t.Fatalf("second tap moved the snooze: %s followUps=%d", when, followUps())
	}
	if !strings.Contains(msg.lastMessage().Text, "Уже перенесено") || !strings.Contains(msg.lastMessage().Text, "18 декабря 2026") {
		t.Fatalf("repeat confirmation = %q", msg.lastMessage().Text)
	}
}
