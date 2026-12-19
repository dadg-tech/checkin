package botchat

import (
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

const (
	forwardTestCart  = "Exist\nATE | 13.0460-7294.2 | Колодки <передние> | 1 | 6 890"
	forwardTestQuote = "Замена масла 1500 ₽\nДиагностика подвески 900 ₽\nИтого 2400 ₽"
	forwardTestFuel  = "АЗС 39 л 2500 ₽"
)

func TestClassifyForwardedMessage(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 17, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name, text, caption, filename string
		photo, ordinary               bool
		want                          ForwardIntent
	}{
		{name: "fuel", text: forwardTestFuel, want: ForwardIntentExpense},
		{name: "estimate from work lines", text: forwardTestQuote, want: ForwardIntentEstimate},
		{name: "estimate mention", text: "Предварительная смета на завтра", want: ForwardIntentEstimate},
		{name: "parts", text: forwardTestCart, want: ForwardIntentPartsCart},
		{name: "OBD", text: "P0300", want: ForwardIntentSymptom},
		{name: "check engine", text: "Появился Check Engine", want: ForwardIntentSymptom},
		{name: "symptom with bare number", text: "На холодную стук 10 секунд", want: ForwardIntentSymptom},
		{name: "symptom vocabulary in paid work", text: "Диагностика вибрации 900 ₽", want: ForwardIntentExpense},
		{name: "PDF work order", filename: "заказ-наряд-17.pdf", want: ForwardIntentEstimate},
		{name: "PDF estimate", filename: "Смета_2.pdf", want: ForwardIntentEstimate},
		{name: "PDF receipt", filename: "чек из сервиса.pdf", want: ForwardIntentExpense},
		{name: "photo estimate", photo: true, caption: "Расчёт работ", want: ForwardIntentEstimate},
		{name: "photo receipt", photo: true, want: ForwardIntentExpense},
		{name: "unrecognized text", text: "Добрый вечер"},
		{name: "regular message", text: forwardTestFuel, ordinary: true},
		{name: "explicit command", text: "/estimate\n" + forwardTestQuote},
		{name: "explicit caption command", photo: true, caption: "/estimate"},
		{name: "statement", filename: "operations.csv"},
		{name: "bank push", text: "ВТБ Онлайн\nОплата 850 ₽ Автомойка\n4276 **** 9812\nОстаток 18 900 ₽"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			msg := &models.Message{Text: tc.text, Caption: tc.caption}
			if !tc.ordinary {
				msg.ForwardOrigin = &models.MessageOrigin{}
			}
			if tc.filename != "" {
				msg.Document = &models.Document{FileName: tc.filename}
			}
			if tc.photo {
				msg.Photo = []models.PhotoSize{{FileID: "photo"}}
			}
			got, summary, ok := classifyForwardedMessage(msg, now)
			if got != tc.want || ok != (tc.want != "") {
				t.Fatalf("classify = %q, %q, %v, want %q", got, summary, ok, tc.want)
			}
		})
	}
}

func forwardedTextUpdate(id int, text string) *models.Update {
	update := textUpdate(777, 777, text)
	update.Message.ID = id
	update.Message.ForwardOrigin = &models.MessageOrigin{
		Type: models.MessageOriginTypeHiddenUser,
		MessageOriginHiddenUser: &models.MessageOriginHiddenUser{
			Date: int(time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC).Unix()),
		},
	}
	return update
}

func forwardTestCallback(t *testing.T, messenger *fakeMessenger, action string) *models.Update {
	t.Helper()
	for _, row := range messenger.lastMessage().Buttons {
		for _, button := range row {
			if strings.HasSuffix(button.CallbackData, ":"+action) {
				update := callbackUpdate(777, 777, button.CallbackData)
				update.CallbackQuery.Message.Message.ID = messenger.nextID
				return update
			}
		}
	}
	t.Fatalf("missing %q in %+v", action, messenger.lastMessage())
	return nil
}

func TestTelegramForwardRouterConfirm(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text, reply string
		intent      ForwardIntent
	}{
		{forwardTestCart, "Деталей в плане покупки: 1", ForwardIntentPartsCart},
		{forwardTestQuote, "Проверка сметы", ForwardIntentEstimate},
		{"На повороте стучит, ошибка P0300", "Симптом записан", ForwardIntentSymptom},
		{forwardTestFuel, "Заправка записана", ForwardIntentExpense},
	} {
		t.Run(string(tc.intent), func(t *testing.T) {
			ctx := t.Context()
			svc, db, messenger, _ := setupBotTest(t)
			update := forwardedTextUpdate(41, tc.text)
			svc.HandleUpdate(ctx, update)
			svc.HandleUpdate(ctx, update)
			card := messenger.lastMessage()
			if len(messenger.sent) != 1 || !card.HTML || len(card.Buttons) != 3 || len(card.Buttons[0]) != 1 ||
				card.Buttons[0][0].Style != "primary" || !strings.HasSuffix(card.Buttons[0][0].CallbackData, ":fwd:run:"+string(tc.intent)) {
				t.Fatalf("expected one confirmation card: %+v", messenger.sent)
			}
			before, err := db.account.TelegramState(ctx, 777)
			if err != nil || before.Mode != domain.ChatModeClarifyExpense || !strings.Contains(before.DraftJSON, `"forwardRouter":true`) {
				t.Fatalf("expected router draft: %+v, %v", before, err)
			}
			if parts, err := db.PartsPlan(ctx); err != nil || len(parts) != 0 {
				t.Fatalf("parts before confirmation: %+v, %v", parts, err)
			}
			if symptoms, err := db.Symptoms(ctx); err != nil || len(symptoms) != 0 {
				t.Fatalf("symptoms before confirmation: %+v, %v", symptoms, err)
			}
			if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 0 {
				t.Fatalf("expenses before confirmation: %+v", expenses)
			}

			tap := forwardTestCallback(t, messenger, "fwd:run:"+string(tc.intent))
			svc.HandleUpdate(ctx, tap)
			if !strings.Contains(messenger.lastMessage().Text, tc.reply) {
				t.Fatalf("after confirmation: %+v", messenger.lastMessage())
			}
			svc.HandleUpdate(ctx, tap)
			svc.HandleUpdate(ctx, update)
			if got := messenger.callbacks[len(messenger.callbacks)-1]; !strings.Contains(got, "устарело") {
				t.Fatalf("repeated tap = %q", got)
			}
			state, err := db.account.TelegramState(ctx, 777)
			if err != nil || state.Mode != domain.ChatModeIdle {
				t.Fatalf("state after confirmation: %+v, %v", state, err)
			}
			switch tc.intent {
			case ForwardIntentPartsCart:
				if parts, err := db.PartsPlan(ctx); err != nil || len(parts) != 1 || parts[0].SKU != "13.0460-7294.2" {
					t.Fatalf("parts = %+v, %v", parts, err)
				}
			case ForwardIntentSymptom:
				if symptoms, err := db.Symptoms(ctx); err != nil || len(symptoms) != 1 || symptoms[0].Date != "2026-11-29" || symptoms[0].Note != tc.text {
					t.Fatalf("symptoms = %+v, %v", symptoms, err)
				}
			case ForwardIntentExpense:
				if expenses, err := db.Expenses(ctx, "2026-11"); err != nil || len(expenses) != 1 || expenses[0].Amount != 250000 || expenses[0].Category != domain.Fuel || expenses[0].Date != "2026-11-29" {
					t.Fatalf("expenses = %+v, %v", expenses, err)
				}
			case ForwardIntentEstimate:
				if card := messenger.lastMessage(); !strings.Contains(card.Text, "2 400 ₽") || len(readBotExpenses(t, db.CarStore)) != 0 {
					t.Fatalf("review = %+v", card)
				}
			}
		})
	}
}

func TestTelegramForwardRouterCancelAndOverride(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, forwardedTextUpdate(51, forwardTestFuel))
	old := forwardTestCallback(t, messenger, "fwd:run:expense")
	cancel := forwardTestCallback(t, messenger, "fwd:cancel")
	svc.HandleUpdate(ctx, cancel)
	if got := messenger.lastMessage(); got.Text != "Пересылка отменена." || len(got.Buttons) != 0 {
		t.Fatalf("cancel = %+v", got)
	}

	svc.HandleUpdate(ctx, forwardedTextUpdate(52, forwardTestFuel))
	override := forwardTestCallback(t, messenger, "fwd:run:symptom")
	svc.HandleUpdate(ctx, old)
	if got := messenger.callbacks[len(messenger.callbacks)-1]; !strings.Contains(got, "устарело") {
		t.Fatalf("old card tap = %q", got)
	}
	svc.HandleUpdate(ctx, override)
	if symptoms, err := db.Symptoms(ctx); err != nil || len(symptoms) != 1 || symptoms[0].Note != forwardTestFuel {
		t.Fatalf("override symptoms = %+v, %v", symptoms, err)
	}
	if all, err := db.Expenses(ctx, "2026-11"); err != nil || len(all) != 0 {
		t.Fatalf("cancelled or overridden expense saved: %+v, %v", all, err)
	}
}

func TestTelegramForwardRouterPDFEstimateOnConfirmation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	update := forwardedTextUpdate(61, "")
	update.Message.Document = &models.Document{FileID: "pdf", FileName: "Смета_СТО.pdf", MimeType: "application/pdf"}
	svc.HandleUpdate(ctx, update)
	tap := forwardTestCallback(t, messenger, "fwd:run:estimate")
	if got := messenger.lastMessage().Text; !strings.Contains(got, "Похоже на смету СТО") {
		t.Fatalf("preview = %q", got)
	}
	messenger.files["pdf"] = receiptPDF(strings.Split(forwardTestQuote, "\n")...)
	svc.HandleUpdate(ctx, tap)
	if got := messenger.lastMessage().Text; !strings.Contains(got, "Проверка сметы") || !strings.Contains(got, "2 400 ₽") {
		t.Fatalf("review = %q", got)
	}
	if expenses := readBotExpenses(t, db.CarStore); len(expenses) != 0 {
		t.Fatalf("review saved an expense: %+v", expenses)
	}
}
