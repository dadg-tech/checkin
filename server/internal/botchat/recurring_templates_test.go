package botchat

import (
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestRecurringTemplateCallbackChecksCarAndAuthor(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, messenger, shared, _ := setupFamilyBot(t)
	db := garage.account
	car := db.ForCar(domain.CarScope{UserID: garage.scope.UserID, CarID: shared.ID})
	template, _, err := car.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Парковка", Category: domain.Parking, Amount: new(domain.Kopecks(50000)),
		RecurrenceKind: "monthly", RecurrenceDay: new(31),
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = db.DB.ExecContext(ctx, "UPDATE expense_templates SET next_due_date = '2024-01-31' WHERE id = ?", template.ID); err != nil {
		t.Fatal(err)
	}
	prefix := callbackCarKey(shared.ID) + ":pay:"
	id := strconv.FormatInt(template.ID, 36)
	first := "2024-01-31"
	template.NextDueDate = &first
	oldRevision := template.RecurringRevision()
	tap := func(user int64, action, day, revision, want string) {
		t.Helper()
		svc.HandleUpdate(ctx, callbackUpdate(user, user, prefix+action+":"+id+":"+day+":"+revision))
		got := messenger.callbacks
		if len(got) == 0 || !strings.Contains(got[len(got)-1], want) {
			t.Fatalf("callback = %v, want %q", got, want)
		}
	}
	tap(811, "save", first, oldRevision, "только свои")
	template, err = car.UpdateTemplate(ctx, template.ID, func(t *domain.ExpenseTemplate) error {
		t.Amount = new(domain.Kopecks(75000))
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	tap(777, "save", first, oldRevision, "Шаблон изменился после напоминания")
	tap(777, "skip", first, oldRevision, "Шаблон изменился после напоминания")
	revision := template.RecurringRevision()
	tap(777, "save", first, revision, "Платёж записан")
	tap(777, "save", first, revision, "Платёж записан")
	tap(777, "skip", first, revision, "уже недоступен")
	next, err := car.TemplateByID(ctx, template.ID)
	if err != nil || next.NextDueDate == nil || *next.NextDueDate != "2024-02-29" {
		t.Fatalf("template after confirmation = %+v, %v", next, err)
	}
	tap(777, "skip", *next.NextDueDate, next.RecurringRevision(), "Платёж пропущен")

	var count int
	if err := db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", shared.ID).Scan(&count); err != nil || count != 1 {
		t.Fatalf("expenses in shared car = %d, %v", count, err)
	}
	saved, err := car.TemplateByID(ctx, template.ID)
	if err != nil || saved.NextDueDate == nil || *saved.NextDueDate != "2024-03-31" {
		t.Fatalf("template after skipping = %+v, %v", saved, err)
	}
}
