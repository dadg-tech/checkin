package reminders

import (
	"errors"
	"math"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecurringReminderDelivery(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, repo := activeCar(t, db, 1234)
	if err := db.GrantWhitelist(ctx, 1234); err != nil {
		t.Fatal(err)
	}
	template, _, err := repo.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Абонемент", Category: domain.Parking, Amount: new(domain.Kopecks(78000)),
		RecurrenceKind: "monthly", RecurrenceDay: new(31),
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	day, err := time.Parse(time.DateOnly, *template.NextDueDate)
	if err != nil {
		t.Fatal(err)
	}
	now := day.Add(8 * time.Hour)
	sender := &fakeSender{}
	svc, err := New(db, sender, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	hours, err := ParseHours("09-21")
	if err != nil {
		t.Fatal(err)
	}
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 0 || len(sender.sends) != 0 {
		t.Fatalf("outside hours: %+v, %v, %+v", got, err, sender.sends)
	}
	now = now.Add(time.Hour)
	sender.failChat = 1234
	if _, err := svc.CheckDue(ctx, hours); !errors.Is(err, errSend) {
		t.Fatalf("failed notification = %v", err)
	}
	sender.failChat = 0
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 1 {
		t.Fatalf("retry = %+v, %v", got, err)
	}
	if got, err := svc.CheckDue(ctx, hours); err != nil || got.Sent != 0 {
		t.Fatalf("repeat = %+v, %v", got, err)
	}
	saved, err := repo.TemplateByID(ctx, template.ID)
	if err != nil || saved.LastRemindedDate == nil || *saved.LastRemindedDate != *template.NextDueDate {
		t.Fatalf("saved reminder = %+v, %v", saved, err)
	}
	if len(sender.sends) != 2 || !strings.Contains(sender.sends[1].text, "Абонемент") {
		t.Fatalf("messages = %+v", sender.sends)
	}
	message := recurringTemplateMessage(domain.Car{ID: int64(scope.CarID)}, saved, true)
	if len(message.Buttons) != 1 || message.Buttons[0][0].Text != "Записать" || message.Buttons[0][1].Text != "Пропустить" {
		t.Fatalf("buttons = %+v", message.Buttons)
	}
	saved.ID = math.MaxInt64
	buttons := recurringTemplateMessage(domain.Car{ID: math.MaxInt64}, saved, true).Buttons
	for _, button := range buttons[0] {
		if len(button.CallbackData) > 64 || !strings.HasSuffix(button.CallbackData, ":"+saved.RecurringRevision()) {
			t.Fatalf("invalid callback data %q", button.CallbackData)
		}
	}
}
