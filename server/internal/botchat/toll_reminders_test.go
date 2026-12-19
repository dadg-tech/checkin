package botchat

import (
	"strings"
	"testing"
)

func TestParseFreeFlowToll(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ text, name string }{
		{"цкад", "ЦКАД"},
		{"М-12", "М-12"},
		{"проехал мсд", "МСД"},
		{"платка проспект багратиона", "Проспект Багратиона"},
		{"  ЦКАД! ", "ЦКАД"},
		{"проехала м-12?", "М-12"},
	} {
		toll, ok := parseFreeFlowToll(tc.text)
		if !ok || toll.Name != tc.name || toll.PayURL == "" || toll.RemindDays != 3 || toll.DeadlineDays != 5 {
			t.Errorf("%q = %+v, %v; want %q", tc.text, toll, ok, tc.name)
		}
	}
	for _, text := range []string{"цкад 500", "мсд 150р", "м11", "напомни завтра про цкад", "", "проспект"} {
		if toll, ok := parseFreeFlowToll(text); ok {
			t.Errorf("%q matched %+v", text, toll)
		}
	}
}

func TestTollReminderShortcut(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	update := textUpdate(777, 777, "цкад")
	update.Message.ID = 61
	svc.HandleUpdate(ctx, update)
	card := msg.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "ЦКАД") || !strings.Contains(card.Text, "Для поездки сегодня") || !strings.Contains(card.Text, "14 декабря 2026") || !strings.Contains(card.Text, "16 декабря 2026") {
		t.Fatalf("wrong reply: %+v", card)
	}
	if button := findButton(card, "Проверить и оплатить"); button.URL != "https://avtodor-tr.ru/pay/" {
		t.Fatalf("missing pay button: %+v", card.Buttons)
	}
	reminders, err := db.DueReminders(ctx, "9999-12-31")
	if err != nil || len(reminders) != 1 || reminders[0].RemindOn != "2026-12-14" || reminders[0].Title != "Оплатить проезд ЦКАД (для поездки 11 декабря 2026 — без штрафа до 16 декабря 2026)" {
		t.Fatalf("wrong reminders: %+v, %v", reminders, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "цкад 500"))
	expenses := readBotExpenses(t, db.CarStore)
	if len(expenses) != 1 || expenses[0].Amount != 50000 {
		t.Fatalf("expense not recorded: %+v", expenses)
	}
	if reminders, err := db.DueReminders(ctx, "9999-12-31"); err != nil || len(reminders) != 1 {
		t.Fatalf("toll amount created a reminder: %+v, %v", reminders, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "500"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "м12"))
	expenses = readBotExpenses(t, db.CarStore)
	if len(expenses) != 2 || expenses[0].Amount != 50000 {
		t.Fatalf("pending expense draft was not completed by toll category: %+v", expenses)
	}
	if reminders, err := db.DueReminders(ctx, "9999-12-31"); err != nil || len(reminders) != 1 {
		t.Fatalf("toll category reply in expense draft created a reminder: %+v, %v", reminders, err)
	}
}
