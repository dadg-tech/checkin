package botchat

import (
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"

	"github.com/go-telegram/bot/models"
)

func TestParkingMessageAndTimerCallback(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "я припарковался P2 1.5ч"))
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "P2") || !strings.Contains(card.Text, "90 мин") {
		t.Fatalf("parking card: %+v", card)
	}
	key := callbackForText(card, "2 ч")
	if !strings.HasPrefix(key, "pk_dur:") {
		t.Fatalf("timer callback: %q", key)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, key))
	if !strings.Contains(msg.lastMessage().Text, "120 мин") {
		t.Fatalf("updated parking card: %+v", msg.lastMessage())
	}
	location := textUpdate(777, 777, "")
	location.Message.Location = &models.Location{Latitude: 55, Longitude: 37}
	svc.HandleUpdate(ctx, location)
	if !strings.Contains(msg.lastMessage().Text, "Яндекс Карты") {
		t.Fatalf("location card: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "где машина"))
	card = msg.lastMessage()
	if !strings.Contains(card.Text, "P2") || !strings.Contains(card.Text, "Яндекс Карты") {
		t.Fatalf("lookup card: %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Уехал")))
	active, err := db.ActiveParking(ctx)
	if active != nil || err != nil {
		t.Fatalf("active after departure: %+v, %v", active, err)
	}
}

func TestParkingAmountStaysAnExpense(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text   string
		amount domain.Kopecks
	}{
		{"парковка: 250", 25000},
		{"парковка — 300,75", 30075},
		{"парковка-250", 25000},
	} {
		t.Run(tc.text, func(t *testing.T) {
			svc, db, msg, _ := setupBotTest(t)
			svc.HandleUpdate(t.Context(), textUpdate(777, 777, tc.text))
			if save := callbackForText(msg.lastMessage(), "Сохранить"); save != "" {
				svc.HandleUpdate(t.Context(), callbackUpdate(777, 777, save))
			}
			items := readBotExpenses(t, db.CarStore)
			if len(items) != 1 || items[0].Category != domain.Parking || items[0].Amount != tc.amount {
				t.Fatalf("parking expense: %+v, last reply: %q", items, msg.lastMessage().Text)
			}
			active, err := db.ActiveParking(t.Context())
			if err != nil || active != nil {
				t.Fatalf("unexpected parking session: %+v, %v", active, err)
			}
		})
	}
}

func TestPurchaseLocationPhotoGoesToReceiptOCR(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	ocr := &scriptedOCR{texts: []string{"Мойка 900\nИтого 900"}}
	svc.SetIntake(intake.NewEngine(ocr, nil, nil))
	msg.files["receipt"] = albumJPEG(1)
	update := textUpdate(777, 777, "")
	update.Message.ID = 42
	update.Message.Caption = "место покупки"
	update.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
	svc.HandleUpdate(ctx, update)
	if ocr.calls() != 1 {
		t.Fatalf("receipt OCR calls: %d, last reply: %q", ocr.calls(), msg.lastMessage().Text)
	}
	active, err := db.ActiveParking(ctx)
	if err != nil || active != nil {
		t.Fatalf("unexpected parking session: %+v, %v", active, err)
	}
}
