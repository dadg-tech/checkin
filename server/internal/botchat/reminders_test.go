package botchat

import (
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func TestAssistantSummary(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 84200"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 950,75"))
	task := domain.NewMaintenance(domain.MaintenanceService)
	next := int64(85000)
	task.Title, task.DueOdometerKm = "Масло <ДВС>", &next
	if _, err := db.CreateMaintenance(ctx, task, "2026-12-11"); err != nil {
		t.Fatal(err)
	}
	for _, text := range []string{"/start", "Что по машине?", "сводка"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		card := msg.lastMessage()
		for _, want := range []string{"84\u202f200 км", "950,75 ₽", "Масло &lt;ДВС&gt;", "800 км", "мойка 900", "фото чека"} {
			if !card.HTML || !strings.Contains(card.Text, want) {
				t.Fatalf("%q missing %q in %s", text, want, card.Text)
			}
		}
		if callbackForText(card, "Расходы") == "" || callbackForText(card, "Ближайшие дела") == "" {
			t.Fatalf("missing shortcuts: %+v", card)
		}
	}
	if len(msg.commands[777]) != 5 || !commandListed(msg.commands[777], commandPriemka) {
		t.Fatalf("single car menu: %+v", msg.commands[777])
	}
}

func TestReminderCalendar(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ text, title, date string }{
		{"Напомни мне завтра проверить ОСАГО.", "проверить ОСАГО", "2028-02-01"},
		{"напомни проверить масло через 2 дня", "проверить масло", "2028-02-02"},
		{"напомни через неделю помыть машину", "помыть машину", "2028-02-07"},
		{"Напомни через 2  недели, продлить полис", "продлить полис", "2028-02-14"},
		{"напомни через 5 недель проверить колодки", "проверить колодки", "2028-03-06"},
		{"напомни про ТО через месяц", "про ТО", "2028-02-29"},
		{"напомни через 2 месяца про ТО", "про ТО", "2028-03-31"},
		{"напомни на 2028-08-11 проверить шины", "проверить шины", "2028-08-11"},
	} {
		title, date := parseReminder(tc.text, "2028-01-31")
		if title != tc.title || date != tc.date {
			t.Errorf("%q = %q %q, want %q %q", tc.text, title, date, tc.title, tc.date)
		}
	}
}

func TestReminderAndQuestionsPreserveReceipt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	msg.files["receipt"] = albumJPEG(0)
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 51
	photo.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
	svc.HandleUpdate(ctx, photo)
	before, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.PendingFilePath == nil {
		t.Fatalf("missing draft: %+v, %v", before, err)
	}
	for _, text := range []string{
		"напомни про ОСАГО за 5000", "напомни через 0 дней про мойку 900", "напомни завтра",
		"напомни завтра в 17:30 проверить ТО", "напомни завтра или через 2 дня проверить шины",
		"напомни 2026-02-31 про шины", "напомни 2026-12-10 сменить масло",
	} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		if !strings.Contains(msg.lastMessage().Text, "не создано") || callbackForText(msg.lastMessage(), "К черновику") == "" {
			t.Fatalf("invalid request %q: %+v", text, msg.lastMessage())
		}
	}
	for _, text := range []string{"покажи расходы на бензин за 30 дней", "а когда менять масло 5000", "что по машине?", "можешь напомнить про ТО через 3 дня"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		if callbackForText(msg.lastMessage(), "К черновику") == "" {
			t.Fatalf("question %q interrupted a draft: %+v", text, msg.lastMessage())
		}
	}
	request := textUpdate(777, 777, "напомни через 10 дней про ОСАГО <авто>")
	request.Message.ID = 52
	svc.HandleUpdate(ctx, request)
	first := msg.lastMessage()
	if !strings.Contains(first.Text, "21 декабря 2026") || !strings.Contains(first.Text, "&lt;авто&gt;") || callbackForText(first, "К черновику") == "" {
		t.Fatal(first)
	}
	svc.HandleUpdate(ctx, request)
	for i, text := range []string{"Когда ТО?", "напомни завтра проверить масло"} {
		svc.SetIntake(intake.NewEngine(nil, transcript(text), nil))
		voice := textUpdate(777, 777, "")
		voice.Message.ID = 53 + i
		voice.Message.Voice = &models.Voice{FileID: "voice"}
		svc.HandleUpdate(ctx, voice)
		if callbackForText(msg.lastMessage(), "К черновику") == "" {
			t.Fatalf("missing resume on %q: %+v", text, msg.lastMessage())
		}
	}
	after, err := db.account.TelegramState(ctx, 777)
	if err != nil || after.DraftJSON != before.DraftJSON || after.PendingFilePath == nil || *after.PendingFilePath != *before.PendingFilePath || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("request changed the receipt: %+v, %v", after, err)
	}
	if reminders, err := db.DueReminders(ctx, "9999-12-31"); err != nil || len(reminders) != 2 || reminders[0].Title != "проверить масло" || reminders[1].Title != "про ОСАГО <авто>" {
		t.Fatalf("wrong reminders: %+v, %v", reminders, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 900"))
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 1 || expenses[0].AttachmentCount != 1 {
		t.Fatalf("lost receipt: %+v", expenses)
	}
}

func TestReminderButtonsUseOriginalCarAndCycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "900"))
	draft := callbackForText(msg.lastMessage(), "Мойка")
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	other, err := db.account.CreateCar(ctx, db.scope.UserID, "Mini <S>")
	if err != nil {
		t.Fatal(err)
	}
	car := db.account.ForCar(domain.CarScope{UserID: db.scope.UserID, CarID: other.ID})
	due, months := "2026-12-15", int64(6)
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueDate, task.IntervalMonths = "Масло & фильтр", &due, &months
	item, err := car.CreateMaintenance(ctx, task, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	taskAction := func(action string) string {
		return callbackCarKey(other.ID) + ":" + domain.TaskCallback(action, item)
	}
	tap := func(data string) OutgoingMessage {
		t.Helper()
		if data == "" || len(data) > 64 {
			t.Fatalf("invalid callback %q", data)
		}
		update := callbackUpdate(777, 777, data)
		update.CallbackQuery.Message.Message.ID = 23
		svc.HandleUpdate(ctx, update)
		return msg.lastMessage()
	}
	options := tap(taskAction("later"))
	if !strings.Contains(options.Text, "Mini &lt;S&gt;") || callbackForText(options, "К черновику") != "" {
		t.Fatalf("wrong car or leaked draft: %+v", options)
	}
	for label, date := range map[string]string{"Завтра": "2026-12-12", "Через неделю": "2026-12-18"} {
		card := tap(callbackForText(options, label))
		var when string
		err = db.DB.QueryRowContext(ctx, "SELECT remind_on FROM reminder_snoozes WHERE car_id = ? AND maintenance_item_id = ?", other.ID, item.ID).Scan(&when)
		if err != nil || when != date || !strings.Contains(card.Text, dateLabel(date)) {
			t.Fatalf("snooze %s = %q, %v, %+v", label, when, err, card)
		}
	}
	_, items, err := car.Maintenance(ctx, "2026-12-11")
	if err != nil || len(items) != 1 || items[0].DueDate == nil || *items[0].DueDate != due {
		t.Fatalf("snooze moved deadline: %+v, %v", items, err)
	}
	question := tap(taskAction("done"))
	back := tap(callbackForText(question, "Назад"))
	if callbackForText(back, "Выполнено") != taskAction("done") {
		t.Fatal(back)
	}
	confirm := callbackForText(tap(taskAction("done")), "Подтвердить")
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, confirm))
	if logs, err := car.ServiceLogs(ctx); err != nil || len(logs) != 0 {
		t.Fatalf("completed before owner confirmation: %+v, %v", logs, err)
	}
	completed := tap(confirm)
	if !strings.Contains(completed.Text, "11 июня 2027") || !strings.Contains(completed.Buttons[0][0].WebAppURL, fmt.Sprintf("car=%d&item=%d", other.ID, item.ID)) {
		t.Fatalf("wrong next cycle or link: %+v", completed)
	}
	edited := len(msg.edited)
	tap(confirm)
	tap(taskAction("later"))
	tap(callbackForText(options, "Завтра"))
	if len(msg.edited) != edited {
		t.Fatal("buttons from previous cycle were accepted")
	}
	if logs, err := car.ServiceLogs(ctx); err != nil || len(logs) != 1 || logs[0].Amount != nil || len(readBotExpenses(t, car)) != 0 {
		t.Fatalf("wrong completion: %+v, %v", logs, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, draft))
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 1 || expenses[0].Amount != 90000 {
		t.Fatalf("lost draft on original car: %+v", expenses)
	}
}

func TestReminderNeedsCurrentMileageForNextInterval(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if _, _, err := db.CreateReading(ctx, 84300, "2026-11-11"); err != nil {
		t.Fatal(err)
	}
	next, interval := int64(85000), int64(10000)
	task := domain.NewMaintenance(domain.MaintenanceService)
	task.Title, task.DueOdometerKm, task.IntervalKm = "Масло", &next, &interval
	item, err := db.CreateMaintenance(ctx, task, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "11 ноября") || strings.Contains(card.Text, "Осталось 700") {
		t.Fatal(card)
	}
	done := callbackCarKey(db.scope.CarID) + ":" + domain.TaskCallback("done", item)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, done))
	if callbackForText(msg.lastMessage(), "Подтвердить") != "" || !strings.Contains(msg.lastMessage().Text, "обновите пробег") {
		t.Fatal(msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 85 050"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, done))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Подтвердить")))
	_, items, err := db.Maintenance(ctx, "2026-12-11")
	if err != nil || len(items) != 1 || items[0].DueOdometerKm == nil || *items[0].DueOdometerKm != 95050 {
		t.Fatalf("next interval uses wrong mileage: %+v, %v", items, err)
	}
}
