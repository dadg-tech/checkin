package botchat

import (
	"net/url"
	"strconv"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func TestQuickFuelOneMessage(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))

	first := textUpdate(777, 777, "95 50л 3100 84500")
	first.Message.ID = 501
	svc.HandleUpdate(ctx, first)
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "Заправка записана") || !strings.Contains(card.Text, "3 100 ₽") || !strings.Contains(card.Text, "50 л") || callbackForText(card, "Отменить запись") == "" {
		t.Fatalf("compact fuel confirmation = %+v", card)
	}
	items, err := db.Expenses(ctx, "2026-12")
	car, carErr := db.Car(ctx)
	if err != nil || carErr != nil || len(items) != 1 || items[0].Amount != 310000 || items[0].LitersML == nil || *items[0].LitersML != 50000 ||
		items[0].OdometerKm == nil || *items[0].OdometerKm != 84500 || car.OdometerKm != 84500 {
		t.Fatalf("saved fuel = %+v car=%+v err=%v %v", items, car, err, carErr)
	}
	svc.HandleUpdate(ctx, first)
	if again, _ := db.Expenses(ctx, "2026-12"); len(again) != 1 {
		t.Fatalf("redelivery duplicated the fill: %+v", again)
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Отменить запись")))
	if left, _ := db.Expenses(ctx, "2026-12"); len(left) != 0 {
		t.Fatalf("undo left expenses: %+v", left)
	}
	if car, _ = db.Car(ctx); car.OdometerKm != 0 {
		t.Fatalf("undo left mileage %d", car.OdometerKm)
	}

	graded := textUpdate(777, 777, "АИ-95 45.5л 2850р 120300км")
	graded.Message.ID = 502
	svc.HandleUpdate(ctx, graded)
	items, _ = db.Expenses(ctx, "2026-12")
	car, _ = db.Car(ctx)
	if len(items) != 1 || items[0].Amount != 285000 || *items[0].LitersML != 45500 || *items[0].OdometerKm != 120300 || car.OdometerKm != 120300 {
		t.Fatalf("graded fill = %+v car=%d", items, car.OdometerKm)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отменить запись")))

	diesel := textUpdate(777, 777, "ДТ 60л 4200")
	diesel.Message.ID = 503
	svc.HandleUpdate(ctx, diesel)
	items, _ = db.Expenses(ctx, "2026-12")
	if len(items) != 1 || items[0].Amount != 420000 || *items[0].LitersML != 60000 || items[0].OdometerKm != nil || !strings.Contains(items[0].Comment, "ДТ") {
		t.Fatalf("diesel fill = %+v", items)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отменить запись")))

	petrol := textUpdate(777, 777, "бензин 50л 3100 84500")
	petrol.Message.ID = 504
	svc.HandleUpdate(ctx, petrol)
	items, _ = db.Expenses(ctx, "2026-12")
	if len(items) != 1 || items[0].OdometerKm == nil || *items[0].OdometerKm != 84500 || items[0].Comment != "" {
		t.Fatalf("petrol fill = %+v", items)
	}

	wash := textUpdate(777, 777, "мойка 900")
	wash.Message.ID = 506
	svc.HandleUpdate(ctx, wash)
	items, _ = db.Expenses(ctx, "2026-12")
	got := map[domain.Category]int{}
	for _, item := range items {
		got[item.Category]++
	}
	if len(items) != 2 || got[domain.Fuel] != 1 || got[domain.Wash] != 1 {
		t.Fatalf("non-fuel lines = %+v", items)
	}

	before := len(items)
	ambiguous := textUpdate(777, 777, "95 50л 3100 200")
	ambiguous.Message.ID = 505
	svc.HandleUpdate(ctx, ambiguous)
	if !strings.Contains(msg.lastMessage().Text, "Уточните сумму") {
		t.Fatalf("ambiguous line saved or skipped clarify: %q", msg.lastMessage().Text)
	}
	if items, _ = db.Expenses(ctx, "2026-12"); len(items) != before {
		t.Fatalf("ambiguous line wrote an expense: %+v", items)
	}
}

func TestQuickFuelFamilyScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, garage, msg, shared, guest := setupFamilyBot(t)
	db := garage.account

	line := textUpdate(811, 811, "95 50л 3100 84500")
	line.Message.ID = 601
	svc.HandleUpdate(ctx, line)
	if !strings.Contains(msg.lastMessage().Text, "Заправка записана") || callbackForText(msg.lastMessage(), "Отменить запись") == "" {
		t.Fatalf("editor fuel reply = %+v", msg.lastMessage())
	}
	var author int64
	var carID int64
	if err := db.DB.QueryRowContext(ctx, `SELECT created_by_user_id, car_id FROM expenses WHERE liters_ml = 50000`).Scan(&author, &carID); err != nil ||
		domain.UserID(author) != guest.ID || domain.CarID(carID) != shared.ID {
		t.Fatalf("editor fill author=%d car=%d shared=%d err=%v", author, carID, shared.ID, err)
	}
	sharedCar := db.ForCar(domain.CarScope{UserID: garage.scope.UserID, CarID: shared.ID})
	if car, err := sharedCar.Car(ctx); err != nil || car.OdometerKm != 84500 {
		t.Fatalf("shared mileage = %+v err=%v", car, err)
	}
	if car, err := db.ForCar(garage.scope).Car(ctx); err != nil || car.OdometerKm != 0 {
		t.Fatalf("private mileage changed: %+v err=%v", car, err)
	}
	undo := callbackForText(msg.lastMessage(), "Отменить запись")

	ownerExpense := domain.NewExpense("2026-12-11")
	ownerExpense.Category, ownerExpense.Amount = domain.Fuel, 180000
	saved, _, err := sharedCar.CreateExpenseWithTemplate(store.WithActor(ctx, garage.scope.UserID), ownerExpense, "owner-fill", nil)
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(811, 811, callbackCarKey(shared.ID)+":undo:exp:"+strconv.FormatInt(saved.ID, 10)))
	if !strings.Contains(msg.lastMessage().Text, "другого участника") {
		t.Fatalf("editor undid the owner's fill: %q", msg.lastMessage().Text)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM expenses WHERE id = ?`, saved.ID).Scan(&author); err != nil || author != 1 {
		t.Fatalf("owner fill count = %d err=%v", author, err)
	}

	svc.HandleUpdate(ctx, callbackUpdate(811, 811, undo))
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM expenses WHERE created_by_user_id = ?`, guest.ID).Scan(&author); err != nil || author != 0 {
		t.Fatalf("editor fill remains: %d err=%v", author, err)
	}

	svc.HandleUpdate(ctx, textUpdate(811, 811, "/priemka"))
	if !strings.Contains(msg.lastMessage().Text, "только владелец") {
		t.Fatalf("editor workshop link = %q", msg.lastMessage().Text)
	}
	var shares int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sto_shares`).Scan(&shares); err != nil || shares != 0 {
		t.Fatalf("editor created a workshop link: %d err=%v", shares, err)
	}
	for _, command := range msg.commands[811] {
		if command.Command == "priemka" {
			t.Fatalf("editor menu lists /priemka: %+v", msg.commands[811])
		}
	}
}

func TestStoVisitLink(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/priemka"))
	if !strings.Contains(msg.lastMessage().Text, "нечего показать") {
		t.Fatalf("empty workshop link = %q", msg.lastMessage().Text)
	}
	var shares int
	if err := db.account.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM sto_shares`).Scan(&shares); err != nil || shares != 0 {
		t.Fatalf("empty car created a link: %d %v", shares, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom Стук слева"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	if callbackForText(msg.lastMessage(), "На приёмку в СТО") == "" {
		t.Fatalf("overview has no reception button: %+v", msg.lastMessage().Buttons)
	}
	for _, command := range msg.commands[777] {
		if command.Command == commandPriemka && command.Description == "" {
			t.Fatal("priemka command has no description")
		}
	}
	if !commandListed(msg.commands[777], commandPriemka) {
		t.Fatalf("owner menu = %+v", msg.commands[777])
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "На приёмку в СТО")))
	first := workshopToken(t, msg.lastMessage())
	if strings.Contains(msg.lastMessage().Text, first) || !strings.Contains(msg.lastMessage().Text, "Мой автомобиль") {
		t.Fatalf("token leaked into text or wrong car: %q", msg.lastMessage().Text)
	}
	dossier, err := db.account.StoDossier(ctx, first)
	if err != nil || len(dossier.Symptoms) != 1 || dossier.Symptoms[0].Note != "Стук слева" {
		t.Fatalf("dossier = %+v err=%v", dossier, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "на приёмку"))
	second := workshopToken(t, msg.lastMessage())
	if second == first {
		t.Fatal("repeat tap reused an unrecoverable fragment")
	}
	if _, err := db.account.StoDossier(ctx, first); err == nil {
		t.Fatal("replaced fragment still opens")
	}
	if dossier, err = db.account.StoDossier(ctx, second); err != nil || dossier.Symptoms[0].Note != "Стук слева" {
		t.Fatalf("replacement dossier = %+v err=%v", dossier, err)
	}

	svc.HandleUpdate(ctx, textUpdate(888, 888, "/priemka"))
	if strings.Contains(msg.lastMessage().Text, second) || strings.Contains(msg.lastMessage().Text, "/sto/#") {
		t.Fatalf("other account saw the link: %q", msg.lastMessage().Text)
	}

	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	secondCar, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая")
	if err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Вторая")))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/priemka"))
	if !strings.Contains(msg.lastMessage().Text, "нечего показать") || strings.Contains(msg.lastMessage().Text, second) {
		t.Fatalf("second car reused the first link: %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom Дрожит руль"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/priemka"))
	scoped := workshopToken(t, msg.lastMessage())
	dossier, err = db.account.StoDossier(ctx, scoped)
	if err != nil || len(dossier.Symptoms) != 1 || dossier.Symptoms[0].Note != "Дрожит руль" || dossier.Name != "Вторая" {
		t.Fatalf("scoped dossier = %+v err=%v", dossier, err)
	}
	if kept, err := db.account.StoDossier(ctx, second); err != nil || kept.Symptoms[0].Note != "Стук слева" || kept.Name == "Вторая" {
		t.Fatalf("first car link changed after the switch: %+v err=%v", kept, err)
	}
	_ = secondCar
}

func workshopToken(t *testing.T, msg OutgoingMessage) string {
	t.Helper()
	button := findButton(msg, "Показать приёмщику")
	if button.URL == "" || button.WebAppURL != "" || button.CallbackData != "" {
		t.Fatalf("reception button = %+v", button)
	}
	parsed, err := url.Parse(button.URL)
	if err != nil || parsed.Path != "/sto/" || len(parsed.Fragment) != 43 || parsed.RawQuery != "" {
		t.Fatalf("reception url = %q err=%v", button.URL, err)
	}
	if !strings.Contains(button.URL, "/sto/#"+parsed.Fragment) {
		t.Fatalf("fragment is not in the button url: %q", button.URL)
	}
	return parsed.Fragment
}

func findButton(msg OutgoingMessage, text string) InlineButton {
	for _, row := range msg.Buttons {
		for _, button := range row {
			if button.Text == text {
				return button
			}
		}
	}
	return InlineButton{}
}

func commandListed(commands []models.BotCommand, name string) bool {
	for _, command := range commands {
		if command.Command == name {
			return true
		}
	}
	return false
}
