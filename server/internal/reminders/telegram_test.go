package reminders

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"github.com/go-telegram/bot"
	"github.com/go-telegram/bot/models"
)

type telegramDelivery struct {
	text                string
	parseMode           string
	disableNotification string
	keyboard            models.InlineKeyboardMarkup
}

func captureTelegram(t *testing.T) (*TelegramSender, <-chan telegramDelivery) {
	t.Helper()
	messages := make(chan telegramDelivery, 8)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if err := r.ParseMultipartForm(1 << 20); err != nil {
			t.Error(err)
		}
		msg := telegramDelivery{
			text:                r.FormValue("text"),
			parseMode:           r.FormValue("parse_mode"),
			disableNotification: r.FormValue("disable_notification"),
		}
		if markup := r.FormValue("reply_markup"); markup != "" {
			if err := json.Unmarshal([]byte(markup), &msg.keyboard); err != nil {
				t.Error(err)
			}
		}
		messages <- msg
		_, _ = io.WriteString(w, `{"ok":true,"result":{"message_id":12}}`)
	}))
	t.Cleanup(srv.Close)
	client, err := bot.New("123:test", bot.WithServerURL(srv.URL), bot.WithSkipGetMe())
	if err != nil {
		t.Fatal(err)
	}
	return NewTelegramSenderWithBot(client), messages
}

func TestMaintenanceTelegramButtons(t *testing.T) {
	t.Parallel()
	sender, messages := captureTelegram(t)
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	due := "2026-12-11"
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &due,
	}, due)
	if err != nil {
		t.Fatal(err)
	}
	service, _ := New(db, sender, "https://garage.example", func() time.Time {
		return time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	})
	service.SetPilotAvailability(func(context.Context) bool { return true })
	if got, err := service.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 {
		t.Fatalf("Telegram send = %+v, %v", got, err)
	}
	rows := (<-messages).keyboard.InlineKeyboard
	if len(rows) != 3 || len(rows[0]) != 2 || len(rows[1]) != 1 || len(rows[2]) != 1 {
		t.Fatalf("unexpected keyboard: %+v", rows)
	}
	if rows[1][0].Text != "Напомнить через неделю" || rows[1][0].CallbackData != "c1:week" || len(rows[1][0].CallbackData) > 64 {
		t.Fatalf("week button = %+v", rows[1][0])
	}
	for i, action := range []string{"done", "later"} {
		want := "c1:task:" + action + ":1:" + domain.MaintenanceVersion(item)
		if rows[0][i].CallbackData != want || len(want) > 64 {
			t.Fatalf("callback = %+v, expected %s", rows[0][i], want)
		}
	}
	if rows[2][0].Text != "Открыть дело" || rows[2][0].WebApp == nil {
		t.Fatalf("incorrect Mini App link: %+v", rows[2])
	}
	link := rows[2][0].WebApp.URL
	if reminderDestination(t, link) != "https://garage.example/?car=1&item=1&tab=maintenance" {
		t.Fatalf("incorrect tracked maintenance link: %s", link)
	}

	const warrantyID = "12345678-1234-4321-8123-123456789abc"
	expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2024-12-18", Category: domain.Service, Source: domain.Manual, Amount: 500000,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.CreateAttachment(ctx, domain.Attachment{
		ExpenseID: &expense.ID, OriginalName: "receipt.pdf", FilePath: "receipt.pdf", ContentType: "application/pdf", SizeBytes: 10,
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveWarranty(ctx, warrantyID, domain.WarrantyInput{
		ExpenseID: &expense.ID, Title: "АКБ", Months: 24, StartDate: expense.Date,
	}, due); err != nil {
		t.Fatal(err)
	}
	if got, err := service.CheckAndSend(ctx, scope); err != nil || got.Sent != 1 {
		t.Fatalf("warranty send = %+v, %v", got, err)
	}
	rows = (<-messages).keyboard.InlineKeyboard
	if len(rows) != 2 || len(rows[0]) != 2 || len(rows[1]) != 1 ||
		rows[0][0].CallbackData != "c1:warranty_ok:"+warrantyID || rows[0][0].Text != "Всё ок" ||
		rows[0][1].CallbackData != "c1:warranty_sym:"+warrantyID || rows[0][1].Text != "Записать симптом" ||
		rows[1][0].CallbackData != "c1:warranty:"+warrantyID || rows[1][0].Text != "Получить чек" {
		t.Fatalf("warranty keyboard: %+v", rows)
	}
	sender.SetPollingEnabled(false)
	if _, err := sender.SendMaintenanceReminder(ctx, 1001, "ОСАГО", link, scope.CarID, item, false); err != nil {
		t.Fatal(err)
	}
	rows = (<-messages).keyboard.InlineKeyboard
	if len(rows) != 1 || len(rows[0]) != 1 || rows[0][0].WebApp == nil || rows[0][0].WebApp.URL != link {
		t.Fatalf("polling disabled: %+v", rows)
	}
	date := "2026-09-01"
	if hint := service.mileagePrompt(domain.Car{OdometerUpdatedAt: &date}, 2); strings.Contains(hint, "/cars") || !strings.Contains(hint, "в гараже") {
		t.Fatalf("prompt with polling disabled: %s", hint)
	}
}

func TestStaleMileagePromptOncePerReading(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	if err := db.GrantWhitelist(ctx, 1001); err != nil {
		t.Fatal(err)
	}
	if _, err := db.CreateCar(ctx, scope.UserID, "Второй автомобиль"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CreateReading(ctx, 84200, "2026-11-01"); err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	check := func(date string, expected int) {
		t.Helper()
		now, _ := time.Parse(time.DateOnly, date)
		service, _ := New(db, sender, "", func() time.Time { return now })
		if got, err := service.CheckAndSend(ctx, scope); err != nil || got.Sent != expected {
			t.Fatalf("check %s = %+v, %v", date, got, err)
		}
	}
	check("2026-12-01", 0) // No mileage-dependent maintenance yet.
	km := int64(95000)
	for _, title := range []string{"Масло", "Фильтр"} {
		if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: title, DueOdometerKm: &km,
		}, "2026-11-01"); err != nil {
			t.Fatal(err)
		}
	}
	check("2026-11-30", 0)
	check("2026-12-01", 1)
	check("2026-12-15", 0)
	if !strings.Contains(sender.sends[0].text, "/cars") || !strings.Contains(sender.sends[0].text, "1 ноября 2026") {
		t.Fatalf("missing multi-car mileage instructions: %s", sender.sends[0].text)
	}
	if _, _, err := car.CreateReading(ctx, 84500, "2026-12-15"); err != nil {
		t.Fatal(err)
	}
	check("2027-01-14", 1)
	check("2027-01-15", 0)
}

func TestReminderForecastPricesAndStaleReading(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	for date, reading := range map[string]int64{"2026-12-01": 84000, "2026-12-11": 85000} {
		if _, _, err := car.CreateReading(ctx, reading, date); err != nil {
			t.Fatal(err)
		}
	}
	due, km := "2026-12-24", int64(85500)
	price, previous := domain.Kopecks(123456), domain.Kopecks(90000)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Масло", DueDate: &due, DueOdometerKm: &km,
		RemindKmBefore: 1000, ExpectedAmountKopecks: &price,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	sender := &fakeSender{}
	now := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	service, _ := New(db, sender, "", func() time.Time { return now })
	if result, err := service.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
		t.Fatalf("due reminder = %+v, %v", result, err)
	}
	for _, text := range []string{"Осталось 500 км", "ориентировочно 16 декабря 2026", "1 234,56 ₽"} {
		if !strings.Contains(sender.sends[0].text, text) {
			t.Fatalf("missing %q in %q", text, sender.sends[0].text)
		}
	}

	now = now.AddDate(0, 0, 30)
	if result, err := service.CheckAndSend(ctx, scope); err != nil || result.Sent != 1 {
		t.Fatalf("combined reminder = %+v, %v", result, err)
	}
	msg := sender.sends[1].text
	if !strings.Contains(msg, "текущий пробег") || strings.Contains(msg, "ориентировочно") || !strings.Contains(msg, "ТО на 85\u202f500 км") {
		t.Fatalf("stale forecast: %s", msg)
	}
	if result, err := service.CheckAndSend(ctx, scope); err != nil || result.Sent != 0 {
		t.Fatalf("repeated mileage prompt = %+v, %v", result, err)
	}
	item.ExpectedAmountKopecks, item.LastAmountKopecks = nil, &previous
	if text := reminderText(item, domain.Car{}, "2026-12-11"); !strings.Contains(text, "В прошлый раз 900 ₽") {
		t.Fatalf("missing previous price: %s", text)
	}
}

func TestPilotReminderAtMileageThreshold(t *testing.T) {
	t.Parallel()
	t.Run("enabled", func(t *testing.T) { checkMileageReminder(t, true) })
	t.Run("disabled", func(t *testing.T) { checkMileageReminder(t, false) })
}

func checkMileageReminder(t *testing.T, pilot bool) {
	sender, messages := captureTelegram(t)
	ctx := t.Context()
	db := reminderStore(t)
	scope, car := activeCar(t, db, 1001)
	const date = "2026-12-11"
	for _, stock := range []domain.CreateSupplyInput{
		{Name: "Масло", Unit: domain.SupplyMilliliters, Quantity: 4500, PurchaseDate: date, Location: domain.SupplyGarage},
		{Name: "Фильтр", Unit: domain.SupplyPieces, Quantity: 1, PurchaseDate: date, Location: domain.SupplyTrunk},
	} {
		if _, _, err := car.CreateSupply(ctx, stock, stock.Name); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := car.CreateReading(ctx, 83999, date); err != nil {
		t.Fatal(err)
	}
	due := int64(85000)
	item := domain.NewMaintenance(domain.MaintenanceService)
	item.Title, item.DueOdometerKm = "Замена масла", &due
	if _, err := car.CreateMaintenance(ctx, item, date); err != nil {
		t.Fatal(err)
	}
	service, err := New(db, sender, "https://garage.example", func() time.Time {
		return time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	})
	if err != nil {
		t.Fatal(err)
	}
	if pilot {
		service.SetPilotAvailability(func(context.Context) bool { return true })
	}
	check := func(sent int) {
		t.Helper()
		if got, err := service.CheckAndSend(ctx, scope); err != nil || got.Sent != sent {
			t.Fatalf("reminders = %+v, %v, want %d sent", got, err, sent)
		}
	}
	check(0)
	if _, _, err := car.CreateReading(ctx, 84000, date); err != nil {
		t.Fatal(err)
	}
	check(1)
	check(0)
	msg := <-messages
	if !strings.Contains(msg.text, "Осталось 1\u202f000 км") {
		t.Errorf("missing mileage in %q", msg.text)
	}
	for _, fragment := range []string{"Масло · 4,5 л", "Фильтр · 1 шт."} {
		if strings.Contains(msg.text, fragment) != pilot {
			t.Errorf("unexpected stock details for pilot=%t in %q", pilot, msg.text)
		}
	}
	rows := msg.keyboard.InlineKeyboard
	if len(rows) != 3 || len(rows[0]) != 2 || len(rows[1]) != 1 || rows[1][0].Text != "Напомнить через неделю" || len(rows[2]) != 1 {
		t.Fatalf("unexpected keyboard: %+v", rows)
	}
	button := rows[2][0]
	label := "Открыть дело"
	if pilot {
		label = "Организовать ТО"
	}
	if button.Text != label || button.WebApp == nil || reminderDestination(t, button.WebApp.URL) != "https://garage.example/?car=1&item=1&tab=maintenance" {
		t.Fatalf("unexpected pilot action: %+v", button)
	}
}
