package botchat

import (
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func setupFuelReminder(t *testing.T) (*Service, botTestGarage, *fakeMessenger, func(string)) {
	t.Helper()
	svc, db, messenger, _ := setupBotTest(t)
	ctx := t.Context()
	for _, date := range []string{"2026-11-18", "2026-11-25", "2026-12-02"} {
		expense := domain.Expense{Date: date, Category: domain.Fuel, Source: domain.Manual, Amount: 245000}
		if _, _, err := db.CreateExpenseWithTemplate(ctx, expense, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	r, err := db.ClaimMissedFuel(ctx, svc.clock())
	if err != nil || r == nil {
		t.Fatalf("claim: %+v, %v", r, err)
	}
	if err := db.FinishMissedFuel(ctx, r.ID, new(int64(43))); err != nil {
		t.Fatal(err)
	}
	tap := func(action string) {
		update := callbackUpdate(777, 777, callbackCarKey(db.scope.CarID)+":fuelgap:"+action+":"+strconv.FormatInt(r.ID, 36))
		update.CallbackQuery.Message.Message.ID = 43
		svc.HandleUpdate(ctx, update)
	}
	return svc, db, messenger, tap
}

func TestFuelReminderSaveAndUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, tap := setupFuelReminder(t)
	tap("save")
	msg := messenger.lastMessage()
	if !strings.Contains(msg.Text, "Заправка записана") || !strings.Contains(msg.Text, "2 450 ₽") {
		t.Fatalf("missing saved card: %+v", msg)
	}
	tap("save")
	tap("other")
	rows, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(rows) != 2 || rows[0].Amount != 245000 || rows[0].Date != "2026-12-11" {
		t.Fatalf("one tap: %+v, %v", rows, err)
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeIdle || state.LastExpenseID == nil || *state.LastExpenseID != rows[0].ID {
		t.Fatalf("undo state: %+v, %v", state, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg, "Отменить запись")))
	tap("save")
	if rows, err = db.Expenses(ctx, "2026-12"); err != nil || len(rows) != 1 {
		t.Fatalf("resurrected expense: %+v, %v", rows, err)
	}
}

func TestFuelReminderOtherAmountAndDismiss(t *testing.T) {
	t.Parallel()
	for _, action := range []string{"other", "no", "cancel", "save"} {
		t.Run(action, func(t *testing.T) {
			ctx := t.Context()
			svc, db, messenger, tap := setupFuelReminder(t)
			if err := db.account.GrantWhitelist(ctx, 777); err != nil {
				t.Fatal(err)
			}
			second, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая")
			if err != nil {
				t.Fatal(err)
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, "car:pick:"+strconv.FormatInt(int64(second.ID), 10)))
			tap("other")
			if !strings.Contains(messenger.lastMessage().Text, "Напишите сумму") {
				t.Fatalf("no amount prompt: %+v", messenger.lastMessage())
			}
			var want domain.Kopecks
			switch action {
			case "other":
				svc.HandleUpdate(ctx, textUpdate(777, 777, "12 34"))
				if !strings.Contains(messenger.lastMessage().Text, "только сумму") {
					t.Fatalf("accepted malformed amount: %+v", messenger.lastMessage())
				}
				update := textUpdate(777, 777, "2 700,15 ₽")
				update.Message.ID = 168
				svc.HandleUpdate(ctx, update)
				svc.HandleUpdate(ctx, update)
				tap("save")
				want = 270015
			case "no":
				tap("no")
				tap("save")
			case "cancel":
				svc.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
			case "save":
				tap("save")
				want = 245000
			}
			state, err := db.account.TelegramState(ctx, 777)
			if err != nil || state.Mode != domain.ChatModeIdle || state.ActiveCarID != second.ID || state.LastExpenseID != nil {
				t.Fatalf("changed selected car or leaked draft: %+v, %v", state, err)
			}
			rows, err := db.Expenses(ctx, "2026-12")
			if err != nil || (want == 0 && len(rows) != 1) || (want != 0 && (len(rows) != 2 || rows[0].Amount != want)) {
				t.Fatalf("fuel expenses: %+v, %v", rows, err)
			}
			other := db.account.ForCar(domain.CarScope{CarID: second.ID, UserID: db.scope.UserID})
			if rows, err = other.Expenses(ctx, "2026-12"); err != nil || len(rows) != 0 {
				t.Fatalf("wrote to selected car: %+v, %v", rows, err)
			}
		})
	}
}

func TestFuelReminderPreservesDraftAndRejectsForeignChat(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, _, tap := setupFuelReminder(t)
	for _, data := range []string{"c1:fuelgap:save:1", "c1:fuelgap:no:1"} {
		svc.HandleUpdate(ctx, callbackUpdate(999, 999, data))
	}
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 1 {
		t.Fatalf("foreign callback: %+v, %v", expenses, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode == domain.ChatModeIdle {
		t.Fatal("no draft")
	}
	tap("other")
	tap("save")
	after, err := db.account.TelegramState(ctx, 777)
	if err != nil || after.Mode != state.Mode || after.DraftJSON != state.DraftJSON || after.LastExpenseID == nil {
		t.Fatalf("draft lost after save: %+v, %v", after, err)
	}
	if _, err = db.MissedFuel(store.WithActor(ctx, db.scope.UserID), 1); err == nil {
		t.Error("saved reminder still open")
	}
}
