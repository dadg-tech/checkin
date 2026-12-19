package botchat

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"github.com/go-telegram/bot/models"
)

const mixedReceiptText = "Дата 10.12.2026\nБензин АИ-95 40 л 2400,50\nКофе 150,00\nОмывайка 350,00\nИтого 2900,50"

func TestBotMixedReceiptAndUndo(t *testing.T) {
	t.Parallel()
	for _, kind := range []string{"photo", "pdf", "text", "qr"} {
		t.Run(kind, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, uploadDir := setupBotTest(t)
			svc.SetIntake(intake.NewEngine(transcript(mixedReceiptText), nil, nil))
			update := textUpdate(777, 777, "")
			update.Message.ID = 142
			date, source := "2026-12-10", domain.Photo
			switch kind {
			case "photo", "qr":
				if kind == "qr" {
					source = domain.QR
					svc.SetIntake(nil)
					svc.receipts = receiptRecognizerFunc(func(context.Context, []byte) (receipts.Draft, error) {
						draft := receipts.ExtractText(mixedReceiptText, svc.clock())
						draft.Source = domain.QR
						return draft, nil
					})
				}
				msg.files["photo"] = albumJPEG(0)
				update.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
			case "pdf":
				lines := strings.ReplaceAll(mixedReceiptText, "\n", ") Tj\n(")
				msg.files["pdf"] = []byte("%PDF-1.4\n1 0 obj\nstream\nBT (" + lines + ") Tj ET\nendstream\nendobj\n%%EOF")
				update.Message.Document = &models.Document{FileID: "pdf", FileName: "receipt.pdf"}
			case "text":
				update.Message.Text = "Бензин АИ-95 40 л 2400,50, кофе 150 и омывайка 350"
				date, source = "2026-12-11", domain.Manual
			}
			svc.HandleUpdate(ctx, update)
			svc.HandleUpdate(ctx, update)
			card := msg.lastMessage()
			undo := callbackForText(card, "Отменить запись")
			if undo == "" || !strings.Contains(card.Text, "2 750,50 ₽") || !strings.Contains(card.Text, "Личные покупки на 150 ₽") {
				t.Fatalf("receipt confirmation = %+v", card)
			}
			items := readBotExpenses(t, db.CarStore)
			if len(items) != 2 {
				t.Fatalf("expected two car expenses after redelivery, got %+v", items)
			}
			washer, fuel := items[0], items[1]
			if fuel.Category != domain.Fuel || fuel.Amount != 240050 || fuel.LitersML == nil || *fuel.LitersML != 40000 ||
				washer.Category != domain.Other || washer.Amount != 35000 || washer.LitersML != nil || washer.AttachmentCount != 0 {
				t.Fatalf("mixed receipt = %+v", items)
			}
			for _, item := range items {
				if item.Date != date || item.Source != source || item.Comment == "" || strings.Contains(strings.ToLower(item.Comment), "кофе") {
					t.Fatalf("unexpected metadata = %+v", item)
				}
			}
			var file string
			if kind != "text" {
				file = checkBotUpload(t, db.CarStore, db.scope, fuel.ID, uploadDir)
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, undo))
			if left := readBotExpenses(t, db.CarStore); len(left) != 0 {
				t.Fatalf("left after undo = %+v", left)
			}
			if file != "" {
				if _, err := os.Stat(file); !os.IsNotExist(err) {
					t.Fatalf("file after undo = %v", err)
				}
			}
		})
	}
}

func TestBotNeverSavesPersonalOrAmbiguousReceiptTotals(t *testing.T) {
	t.Parallel()
	svc, db, msg, uploadDir := setupBotTest(t)
	msg.files["photo"] = albumJPEG(0)
	for i, tc := range []struct{ text, want string }{
		{"Кофе 150,00\nИтого 150,00", "только личные"},
		{"Бензин 2400\nКофе\nИТОГО 2550", "сверить"},
		{"Бензин\nКофе\nОмывайка\nИтого 2900", "цену каждой покупки"},
		{"Бензин 2400\nКофе 150\nИтого 2650", "сверить"},
		{"Бензин 2400\nКофе 150", "сверить"},
		{"Бензин 2400\nКофе 150\nФлакон 100\nИтого 2650", "определить"},
	} {
		svc.SetIntake(intake.NewEngine(transcript(tc.text), nil, nil))
		update := textUpdate(777, 777, "")
		update.Message.ID = 100 + i
		update.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
		svc.HandleUpdate(t.Context(), update)
		if got := msg.lastMessage().Text; !strings.Contains(got, tc.want) || !strings.Contains(got, "Ничего не записал") {
			t.Fatalf("reply to %q = %q", tc.text, got)
		}
	}
	if items := readBotExpenses(t, db.CarStore); len(items) > 0 {
		t.Fatalf("saved despite uncertain receipt = %+v", items)
	}
	dir := filepath.Join(uploadDir, fmt.Sprintf("users/%d/cars/%d/attachments", db.scope.UserID, db.scope.CarID))
	if files, err := os.ReadDir(dir); err != nil || len(files) != 0 {
		t.Fatalf("discarded receipt files = %v, err = %v", files, err)
	}
}

func TestBotChecksMixedPhotoAgainstQR(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	qr, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", "qr_receipt.png"))
	if err != nil {
		t.Fatal(err)
	}
	msg.files["qr"] = qr
	svc.receipts = receipts.NewScanner(nil)
	update := textUpdate(777, 777, "")
	update.Message.Photo = []models.PhotoSize{{FileID: "qr"}}
	update.Message.Caption = "Пробег 84 720 км"
	// The fixture encodes 1,234.56 RUB on 2026-12-10. The printed total
	// can be wrong even if OCR rows appear to reconcile with it.
	for i, raw := range []string{
		"Омывайка 150\nКофе 100\nБензин 995\nИтого 1245",
		"Омывайка 150\nКофе 100\nБензин 984,56",
	} {
		update.Message.ID = 200 + i
		svc.SetIntake(intake.NewEngine(transcript(raw), nil, nil))
		svc.HandleUpdate(ctx, update)
		if i == 0 && len(readBotExpenses(t, db.CarStore)) != 0 {
			t.Fatal("saved expenses despite QR mismatch")
		}
	}
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 2 || items[0].Source != domain.QR || items[0].Date != "2026-12-10" ||
		items[0].Category != domain.Fuel || items[0].Amount != 98456 || items[0].OdometerKm == nil ||
		*items[0].OdometerKm != 84720 || items[1].OdometerKm != nil {
		t.Fatalf("wrong QR date, amount or odometer = %+v, reply = %+v", items, msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отменить запись")))
	if car, err := db.Car(ctx); err != nil || car.OdometerKm != 0 {
		t.Fatalf("odometer after undo = %+v, err = %v", car, err)
	}
}

func TestBotQuickEntryNeverCollapsesMixedReceipt(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	second, err := db.account.CreateCar(ctx, db.scope.UserID, "Toyota")
	if err != nil {
		t.Fatal(err)
	}
	other := db.account.ForCar(domain.CarScope{UserID: db.scope.UserID, CarID: second.ID})
	for _, raw := range []string{
		"Toyota бензин 2400, кофе 150 и омывайка 350",
		"бензин, кофе и омывайка за 2900",
		"бензин 2400, кофе 150 и омывайка",
		"/add",
		"Бензин\nКофе\nОмывайка\nИтого 2900",
	} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, raw))
		if len(readBotExpenses(t, db.CarStore))+len(readBotExpenses(t, other)) != 0 {
			t.Fatalf("created a single expense from %q", raw)
		}
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 2400, кофе 150 и омывайка 350"))
	if len(readBotExpenses(t, db.CarStore)) != 2 || len(readBotExpenses(t, other)) != 0 {
		t.Fatalf("itemized entry after /add = %+v", msg.lastMessage())
	}
}

func TestReceiptPhotoAIRequiresConfirmation(t *testing.T) {
	for _, tc := range []struct {
		name                   string
		disable, providerFails bool
		disableAfterOffering   bool
	}{
		{name: "refine and confirm"},
		{name: "provider fails", providerFails: true},
		{name: "disabled", disable: true},
		{name: "disabled after offering", disableAfterOffering: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			if err := db.account.GrantWhitelist(ctx, 777); err != nil {
				t.Fatal(err)
			}
			ocr := "КАССОВЫЙ ЧЕК\nБензин\nКофе\nОмывайка\nИтого 2900\nТелефон: +7 912 345 67 89"
			svc.SetIntake(intake.NewEngine(transcript(ocr), nil, nil))
			amount, date := domain.Kopecks(240000), "2026-12-10"
			var result any = ai.ReceiptAIResult{Category: domain.Fuel, AmountKopecks: &amount, Date: &date}
			if tc.providerFails {
				result = map[string]string{"invalid": "response"}
			}
			calls := mockBotAI(t, svc, db, result, func(payload string) {
				var input ai.ReceiptAIInput
				if err := json.Unmarshal([]byte(payload), &input); err != nil || !strings.Contains(input.Text, "Итого 2900") ||
					ai.ContainsDocumentPII(input.Text) || strings.Contains(input.Text, "345 67 89") {
					t.Error("receipt request did not contain sanitized OCR text")
				}
			})
			if tc.disable {
				svc.ai = nil
			}
			svc.HandleUpdate(ctx, panelUpdate(msg, 175, ""))
			button := callbackForText(msg.lastMessage(), refineWithAI)
			if (button != "") == tc.disable || calls.Load() != 0 || len(readBotExpenses(t, db.CarStore)) != 0 {
				t.Fatalf("unexpected initial receipt response: %+v", msg.lastMessage())
			}
			if tc.disable {
				if !strings.Contains(msg.lastMessage().Text, "цену каждой покупки") {
					t.Fatalf("missing manual guidance: %+v", msg.lastMessage())
				}
				return
			}

			before, err := db.account.TelegramState(ctx, 777)
			if err != nil || before.PendingFilePath == nil {
				t.Fatal("missing local draft", err)
			}
			if tc.disableAfterOffering {
				svc.ai = nil
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
			if tc.providerFails || tc.disableAfterOffering {
				after, err := db.account.TelegramState(ctx, 777)
				if err != nil || after.DraftJSON != before.DraftJSON || after.PendingFilePath == nil ||
					*after.PendingFilePath != *before.PendingFilePath || len(readBotExpenses(t, db.CarStore)) != 0 {
					t.Fatal("AI failure replaced the local draft or saved an expense", err)
				}
				if tc.providerFails && (calls.Load() != 1 || !strings.Contains(msg.lastMessage().Text, "ИИ не смог")) {
					t.Fatalf("missing error guidance: %+v", msg.lastMessage())
				}
				if tc.disableAfterOffering && calls.Load() != 0 {
					t.Fatal("disabled AI received the receipt")
				}
				return
			}
			reply := msg.lastMessage()
			if calls.Load() != 1 || len(readBotExpenses(t, db.CarStore)) != 0 ||
				callbackForText(reply, "Сохранить") == "" || callbackForText(reply, "Изменить") == "" ||
				!strings.Contains(reply.Text, "2 400 ₽") {
				t.Fatalf("expected an editable draft with the refined amount: %+v", reply)
			}
			svc.HandleUpdate(ctx, textUpdate(777, 777, "2350"))
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Сохранить")))
			expenses := readBotExpenses(t, db.CarStore)
			if len(expenses) != 1 || expenses[0].Amount != 235000 || expenses[0].Date != date || expenses[0].AttachmentCount != 1 {
				t.Fatalf("expected one explicitly confirmed expense with receipt: %+v", expenses)
			}
		})
	}
}

func TestReceiptAIRejectsButtonAfterDraftEdit(t *testing.T) {
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	calls := mockBotAI(t, svc, db, nil, func(string) {})
	svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК\nМойка\nИтого 950"), nil, nil))
	svc.HandleUpdate(ctx, panelUpdate(msg, 176, ""))
	button := callbackForText(msg.lastMessage(), refineWithAI)
	if button == "" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("missing AI offer for a receipt with no date, or the receipt was saved")
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "900"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
	if calls.Load() != 0 || !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "устарела") {
		t.Fatal("an old button could replace an edited draft")
	}
}

func TestReceiptAIOffersFuelMissingLitersAndVisionOnEmptyOCR(t *testing.T) {
	ctx := t.Context()

	t.Run("dated fuel receipt without liters offers AI", func(t *testing.T) {
		svc, db, msg, _ := setupBotTest(t)
		if err := db.account.GrantWhitelist(ctx, 777); err != nil {
			t.Fatal(err)
		}
		calls := mockBotAI(t, svc, db, nil, func(string) {})
		svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК\nАЗС Лукойл\n10.05.2026\nИтого 2400.00"), nil, nil))
		svc.HandleUpdate(ctx, panelUpdate(msg, 180, ""))
		if button := callbackForText(msg.lastMessage(), refineWithAI); button == "" {
			t.Fatalf("expected AI button for fuel receipt missing liters: %+v", msg.lastMessage())
		}
		if calls.Load() != 0 || len(readBotExpenses(t, db.CarStore)) != 0 {
			t.Fatal("AI was called automatically or expense was auto-saved")
		}
	})

	t.Run("empty OCR photo falls back to Vision when enabled", func(t *testing.T) {
		svc, db, msg, _ := setupBotTest(t)
		if err := db.account.GrantWhitelist(ctx, 777); err != nil {
			t.Fatal(err)
		}
		date := "2026-05-10"
		amount := domain.Kopecks(185000)
		calls := mockBotAIProvider(t, svc, db, map[string]any{
			"category": "wash", "amountKopecks": amount, "date": date, "comment": "Мойка", "warnings": []string{},
		}, func(content json.RawMessage) {
			if !strings.Contains(string(content), "image_url") {
				t.Errorf("expected vision image payload, got %s", string(content))
			}
		})
		svc.SetIntake(intake.NewEngine(transcript(""), nil, nil))
		svc.HandleUpdate(ctx, panelUpdate(msg, 181, "чек"))
		button := callbackForText(msg.lastMessage(), refineWithAI)
		if button == "" {
			t.Fatalf("expected Vision AI button when OCR text is empty: %+v", msg.lastMessage())
		}
		if !strings.Contains(msg.lastMessage().Text, "фото чека без EXIF") {
			t.Fatalf("expected Vision consent text: %+v", msg.lastMessage())
		}
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
		reply := msg.lastMessage()
		if calls.Load() != 1 || len(readBotExpenses(t, db.CarStore)) != 0 ||
			!strings.Contains(reply.Text, "1 850 ₽") || callbackForText(reply, "Сохранить") == "" {
			t.Fatalf("expected editable Vision receipt draft: %+v", reply)
		}
	})

	t.Run("mixed receipt preserves reconciled line items when AI fills missing date", func(t *testing.T) {
		svc, db, msg, _ := setupBotTest(t)
		if err := db.account.GrantWhitelist(ctx, 777); err != nil {
			t.Fatal(err)
		}
		date := "2026-05-10"
		calls := mockBotAI(t, svc, db, map[string]any{
			"category": "fuel", "amountKopecks": domain.Kopecks(250000), "date": date, "comment": "АЗС", "warnings": []string{},
		}, func(string) {})
		svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК\nАЗС Лукойл\nАИ-95 40.00 л 2200.00\nОмыватель 300.00\nИтого 2500.00"), nil, nil))
		svc.HandleUpdate(ctx, panelUpdate(msg, 182, ""))
		button := callbackForText(msg.lastMessage(), refineWithAI)
		if button == "" {
			t.Fatalf("expected AI button for mixed receipt missing date: %+v", msg.lastMessage())
		}
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
		if calls.Load() != 1 || len(readBotExpenses(t, db.CarStore)) != 0 {
			t.Fatalf("expected single AI call and no auto-save, calls=%d", calls.Load())
		}
		state, err := db.account.TelegramState(ctx, 777)
		if err != nil {
			t.Fatal(err)
		}
		var refined ParsedExpense
		if err := json.Unmarshal([]byte(state.DraftJSON), &refined); err != nil {
			t.Fatal(err)
		}
		if len(refined.ReceiptItems) != 2 || refined.Date != date || refined.Amount != 250000 {
			t.Fatalf("expected preserved 2 receipt items with updated date, got %+v", refined)
		}
	})
}
