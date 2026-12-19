package botchat

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

const samplePurchase = "VISA1379 10.12.26 12:00 покупка 2850.50р TATNEFT AZS 147 Баланс: 6210.35р"

func TestBankPreviewEditsAndIdempotentConfirmation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	u := textUpdate(777, 777, samplePurchase)
	u.Message.ID = 72
	svc.HandleUpdate(ctx, u)
	svc.HandleUpdate(ctx, u)
	preview := msg.lastMessage()
	stale := callbackForText(preview, "Сохранить")
	if stale == "" || len(msg.sent) != 1 || !strings.Contains(preview.Text, "Татнефть") || !strings.Contains(preview.Text, "2 850,50 ₽") || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("preview = %+v", preview)
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil {
		t.Fatal(err)
	}
	for _, sensitive := range []string{"VISA", "1379", "12:00", "6210", "Баланс"} {
		if strings.Contains(state.DraftJSON+preview.Text, sensitive) {
			t.Errorf("preview leaked %q", sensitive)
		}
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "42,5 л, 84 700 км"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "2899,70"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "сегодня"))
	save := callbackForText(msg.lastMessage(), "Сохранить")
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, stale))
	if len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("stale button saved an edited purchase")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	svc.HandleUpdate(ctx, u)
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 1 || items[0].Amount != 289970 || items[0].Category != domain.Fuel || items[0].Comment != "Татнефть" || items[0].Date != "2026-12-11" || items[0].LitersML == nil || *items[0].LitersML != 42500 || items[0].OdometerKm == nil || *items[0].OdometerKm != 84700 || items[0].IsFullTank {
		t.Fatalf("after edits = %+v, card = %+v", items, msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отменить запись")))
	if len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("could not undo")
	}
}

func TestBankPreviewUnknownMerchantAndExplicitTank(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	u := textUpdate(777, 777, "")
	u.Message.Caption = "Покупка *0192: 780,2 RUR в SELENA Баланс: 2300 RUR"
	u.Message.Photo = []models.PhotoSize{{FileID: "ignored"}}
	svc.HandleUpdate(ctx, u)
	card := msg.lastMessage()
	if callbackForText(card, "Сохранить") != "" || !strings.Contains(card.Text, "SELENA") {
		t.Fatalf("unknown merchant = %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Мойка")))
	if callbackForText(msg.lastMessage(), "Сохранить") == "" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("category choice must lead to preview")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отмена")))
	if len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("cancelled purchase was saved")
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, samplePurchase))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отметить полный бак")))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	if items := readBotExpenses(t, db.CarStore); len(items) != 1 || items[0].Amount != 285050 || items[0].Date != "2026-12-10" || !items[0].IsFullTank {
		t.Fatalf("explicit tank = %+v", items)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/undo"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Удалить расход")))
	if len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("/undo did not remove saved notification")
	}
}

func TestBankPreviewKeepsUnrelatedDraftAndRejectsSecrets(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	for _, initial := range []string{"/symptom", "мойка", samplePurchase} {
		svc, db, msg, _ := setupBotTest(t)
		svc.HandleUpdate(ctx, textUpdate(777, 777, initial))
		before, _ := db.account.TelegramState(ctx, 777)
		svc.SetIntake(intake.NewEngine(nil, nil, nil))
		for _, text := range []string{
			"Покупка 750 рублей FIT SERVICE",
			"Код подтверждения 771344\nПокупка 2300 ₽ TATNEFT",
			"Перевод СБП 850 ₽ Получатель А. Т.",
			"Покупка, карта *0192. 10 USD. FIT SERVICE. Доступно 6200 RUB",
		} {
			svc.HandleUpdate(ctx, textUpdate(777, 777, text))
			after, _ := db.account.TelegramState(ctx, 777)
			if before.Mode == domain.ChatModeIdle || before.DraftJSON != after.DraftJSON || before.Mode != after.Mode || strings.Contains(msg.lastMessage().Text, "771344") || len(readBotExpenses(t, db.CarStore)) != 0 {
				t.Fatalf("new bank input changed %s draft", initial)
			}
		}
	}
}

func TestBankPurchaseMatchesStatementAndUsesRule(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	item := domain.BankItem{
		Fingerprint: strings.Repeat("a", 64), Bank: "sber", Date: "2026-12-10", AmountKopecks: 285050,
		Merchant: "Татнефть", Category: domain.Wash, Remember: true,
	}
	if _, err := db.ImportBank(ctx, "statement-1", []domain.BankItem{item}); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, samplePurchase))
	card := msg.lastMessage()
	if !strings.Contains(card.Text, "Мойка") || !strings.Contains(card.Text, "Возможный повтор") || callbackForText(card, "Сохранить") != "" {
		t.Fatalf("statement duplicate = %+v", card)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	if len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("plain yes bypassed warning")
	}
	override := callbackForText(msg.lastMessage(), "Записать ещё раз")
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, override))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, override))
	if items := readBotExpenses(t, db.CarStore); len(items) != 2 || items[0].Category != domain.Wash {
		t.Fatalf("override = %+v", items)
	}
}

func TestBankDuplicateCheckedAgainAtSaveAndReceiptCanBeAttached(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, samplePurchase))
	save := callbackForText(msg.lastMessage(), "Сохранить")
	item := domain.BankItem{Fingerprint: strings.Repeat("b", 64), Bank: "sber", Date: "2026-12-10", AmountKopecks: 285050, Merchant: "Татнефть", Category: domain.Fuel}
	if _, err := db.ImportBank(ctx, "statement-2", []domain.BankItem{item}); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	if !strings.Contains(msg.lastMessage().Text, "Возможный повтор") || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatalf("concurrent statement not detected = %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
	svc.SetIntake(intake.NewEngine(transcript("Дата 10.12.2026\nБензин 2850,50\nИтого 2850,50"), nil, nil))
	msg.files["photo"] = albumJPEG(0)
	receipt := textUpdate(777, 777, "")
	receipt.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
	svc.HandleUpdate(ctx, receipt)
	card := msg.lastMessage()
	attach := callbackForText(card, "Прикрепить к найденной записи")
	if attach == "" {
		t.Fatalf("missing attachment choice = %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, attach))
	if items := readBotExpenses(t, db.CarStore); len(items) != 1 || items[0].AttachmentCount != 1 {
		t.Fatalf("receipt tie = %+v", items)
	}
}

func TestBankFileAndScreenshotDoNotReachStorageOrAI(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(transcript(samplePurchase), nil, nil))
	for i, tc := range []struct{ name, caption string }{
		{"operations.CSV", ""}, {"таблица.XLSX", ""}, {"Выписка.pdf", ""},
		{"document.pdf", "мойка 900"}, {"document.pdf", samplePurchase}, {"document.pdf", "какой пробег?"},
	} {
		u := textUpdate(777, 777, "")
		u.Message.ID = 100 + i
		u.Message.Document = &models.Document{FileID: "data", FileName: tc.name}
		u.Message.Caption = tc.caption
		if tc.name == "document.pdf" {
			msg.files["data"] = []byte("%PDF-1.4\n1 0 obj\nstream\nBT (Выписка по карте) Tj\n(10.12.26 покупка 1200 руб TATNEFT) Tj ET\nendstream\nendobj\n%%EOF")
		}
		svc.HandleUpdate(ctx, u)
		card := msg.lastMessage()
		button := InlineButton{}
		if len(card.Buttons) == 1 && len(card.Buttons[0]) == 1 {
			button = card.Buttons[0][0]
		}
		link := button.WebAppURL
		if button.Text != "Загрузить выписку" || button.URL != "" ||
			!strings.Contains(link, fmt.Sprintf("car=%d", db.scope.CarID)) ||
			!strings.Contains(link, "tab=expenses") || !strings.Contains(link, "bank=1") ||
			strings.Contains(card.Text, "«Расходы»") {
			t.Errorf("%s statement redirected to %+v", tc.name, card)
		}
	}
	msg.files["photo"] = albumJPEG(0)
	photo := textUpdate(777, 777, "")
	photo.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
	svc.HandleUpdate(ctx, photo)
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.PendingFilePath != nil || !strings.Contains(msg.lastMessage().Text, "Татнефть") || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("screenshot = %+v, err %v", msg.lastMessage(), err)
	}
	if _, err := os.Stat(uploadDir); !os.IsNotExist(err) {
		t.Fatalf("private file reached upload directory, err %v", err)
	}
}

func TestStatementButtonFallsBackToURL(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	httpURL, err := url.Parse("http://garage.example")
	if err != nil {
		t.Fatal(err)
	}
	svc.publicURL = httpURL
	card := sendStatementPDF(ctx, svc, msg, 80)
	button := card.Buttons[0][0]
	if button.Text != "Загрузить выписку" || button.WebAppURL != "" ||
		!strings.Contains(button.URL, fmt.Sprintf("car=%d", db.scope.CarID)) ||
		!strings.Contains(button.URL, "tab=expenses&bank=1") {
		t.Fatalf("http button = %+v", button)
	}

	svc.publicURL = nil
	manual := sendStatementPDF(ctx, svc, msg, 81)
	if len(manual.Buttons) != 0 || !strings.Contains(manual.Text, "«Расходы» → «Выписка из банка»") {
		t.Fatalf("missing app URL = %+v", manual)
	}
}

func sendStatementPDF(ctx context.Context, svc *Service, msg *fakeMessenger, id int) OutgoingMessage {
	u := textUpdate(777, 777, "")
	u.Message.ID = id
	u.Message.Document = &models.Document{FileID: "stmt", FileName: "Выписка.pdf"}
	svc.HandleUpdate(ctx, u)
	return msg.lastMessage()
}

func TestBankMixedReceiptKeepsPersonalOutAndCanAttachOrSplit(t *testing.T) {
	t.Parallel()
	for _, attach := range []bool{true, false} {
		ctx := t.Context()
		svc, db, msg, dir := setupBotTest(t)
		svc.HandleUpdate(ctx, textUpdate(777, 777, "Покупка 10.12.26 2900,50 ₽ TATNEFT"))
		svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
		svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК / ПРИХОД\n"+mixedReceiptText+"\nФН 9960440300123456\nСбербанк\nОплата картой *2244"), nil, nil))
		msg.files["photo"] = albumJPEG(0)
		u := textUpdate(777, 777, "")
		u.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
		svc.HandleUpdate(ctx, u)
		card := msg.lastMessage()
		state, err := db.account.TelegramState(ctx, 777)
		if err != nil || strings.Contains(strings.ToLower(state.DraftJSON), "кофе") || !strings.Contains(card.Text, "Возможный повтор") || len(readBotExpenses(t, db.CarStore)) != 1 {
			t.Fatalf("mixed receipt preview = %+v, err %v", card, err)
		}
		label := "Записать покупки отдельно"
		if attach {
			label = "Прикрепить к найденной записи"
		}
		action := callbackForText(card, label)
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, action))
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, action))
		expenses := readBotExpenses(t, db.CarStore)
		if attach {
			if len(expenses) != 1 || expenses[0].AttachmentCount != 1 {
				t.Fatalf("attach = %+v", expenses)
			}
			checkBotUpload(t, db.CarStore, db.scope, expenses[0].ID, dir)
		} else {
			if len(expenses) != 3 || expenses[0].Amount+expenses[1].Amount != 275050 || expenses[1].AttachmentCount != 1 {
				t.Fatalf("split = %+v", expenses)
			}
			checkBotUpload(t, db.CarStore, db.scope, expenses[1].ID, dir)
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Отменить запись")))
			if len(readBotExpenses(t, db.CarStore)) != 1 {
				t.Fatal("split undo touched the bank purchase")
			}
		}
	}
}

func TestBankReceiptNeverAttachesAnAmbiguousMatch(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Покупка 10.12.26 2900,50 ₽ TATNEFT"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	svc.SetIntake(intake.NewEngine(transcript(mixedReceiptText), nil, nil))
	msg.files["photo"] = albumJPEG(0)
	u := textUpdate(777, 777, "")
	u.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
	svc.HandleUpdate(ctx, u)
	attach := callbackForText(msg.lastMessage(), "Прикрепить к найденной записи")
	item := domain.BankItem{Fingerprint: strings.Repeat("f", 64), Bank: "alfa", Date: "2026-12-10", AmountKopecks: 290050, Merchant: "Лукойл", Category: domain.Fuel}
	if _, err := db.ImportBank(ctx, "statement-3", []domain.BankItem{item}); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, attach))
	if card := msg.lastMessage(); callbackForText(card, "Прикрепить к найденной записи") != "" || !strings.Contains(card.Text, "несколько") {
		t.Fatalf("ambiguous receipt = %+v", card)
	}
	for _, expense := range readBotExpenses(t, db.CarStore) {
		if expense.AttachmentCount != 0 {
			t.Fatal("receipt attached to ambiguous match")
		}
	}
}

func TestBankPreviewSuggestsCategoryFromMerchant(t *testing.T) {
	t.Parallel()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(t.Context(), textUpdate(777, 777, "Покупка 900 ₽ Автомойка Восход"))
	preview := msg.lastMessage()
	if !strings.Contains(preview.Text, "Мойка") || !strings.Contains(preview.Text, "Автомойка Восход") ||
		callbackForText(preview, "Сохранить") == "" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("expected a wash preview, got %+v", preview)
	}
}

func TestForwardedBankPushUsesOriginalDayAndStoresOnlyPurchase(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	update := textUpdate(777, 777, "ВТБ Онлайн\nОплата 850 ₽ Автомойка\n4276 **** 9812\nОстаток 18 900 ₽")
	update.Message.ID = 165
	update.Message.ForwardOrigin = &models.MessageOrigin{
		Type: models.MessageOriginTypeHiddenUser,
		MessageOriginHiddenUser: &models.MessageOriginHiddenUser{
			Date: int(time.Date(2026, 11, 29, 10, 0, 0, 0, time.UTC).Unix()),
		},
	}
	svc.HandleUpdate(ctx, update)
	svc.HandleUpdate(ctx, update)
	card := msg.lastMessage()
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{"4276", "9812", "18 900", "Остаток"} {
		if strings.Contains(card.Text+state.DraftJSON, value) {
			t.Fatalf("private fields reached the draft or preview")
		}
	}
	save := callbackForText(card, "Сохранить")
	if save == "" || len(msg.sent) != 1 {
		t.Fatalf("expected one confirmation: %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	items, err := db.CarStore.Expenses(ctx, "2026-11")
	if err != nil {
		t.Fatal(err)
	}
	if len(items) != 1 || items[0].Date != "2026-11-29" || items[0].Comment != "Автомойка" ||
		items[0].Category != domain.Wash || items[0].Source != domain.Notice || items[0].Amount != 85000 {
		t.Fatalf("saved expenses = %+v", items)
	}
}

func receiptPDF(lines ...string) []byte {
	var b strings.Builder
	b.WriteString("%PDF-1.4\n1 0 obj\nstream\nBT\n")
	for _, line := range lines {
		escaped := strings.NewReplacer(`\`, `\\`, `(`, `\(`, `)`, `\)`).Replace(line)
		fmt.Fprintf(&b, "(%s) Tj\n", escaped)
	}
	b.WriteString("ET\nendstream\nendobj\n%%EOF")
	return []byte(b.String())
}

func buttonWithText(msg OutgoingMessage, text string) (InlineButton, bool) {
	for _, row := range msg.Buttons {
		for _, button := range row {
			if button.Text == text {
				return button, true
			}
		}
	}
	return InlineButton{}, false
}

func TestBankSingleReceiptPDFUsesExpenseConfirmation(t *testing.T) {
	t.Parallel()
	for i, filename := range []string{"receipt.pdf", "чек.pdf", "квитанция.pdf", "sbp_2026-12-10.pdf", "tinkoff_receipt.pdf", "Чек по операции.pdf"} {
		t.Run(filename, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			svc.SetIntake(intake.NewEngine(nil, nil, nil))
			msg.files["doc"] = receiptPDF(
				"Квитанция",
				"Т-Банк",
				"Дата операции: 10.12.2026 12:34",
				"Сумма операции: 2 350,40 ₽",
				"Получатель: TATNEFT AZS 147",
				"Назначение платежа: Оплата топлива",
			)
			update := textUpdate(777, 777, "")
			update.Message.ID = 300 + i
			update.Message.Document = &models.Document{FileID: "doc", FileName: filename}
			svc.HandleUpdate(ctx, update)
			card := msg.lastMessage()
			if strings.Contains(card.Text, "Выписка из банка") {
				t.Fatalf("%s was sent to statement import: %+v", filename, card)
			}
			if _, ok := buttonWithText(card, "Загрузить выписку"); ok {
				t.Fatalf("%s offered statement import: %+v", filename, card)
			}
			if callbackForText(card, "Отменить запись") == "" || !strings.Contains(card.Text, "2 350,40 ₽") {
				t.Fatalf("%s did not produce an expense confirmation: %+v", filename, card)
			}
			items := readBotExpenses(t, db.CarStore)
			if len(items) != 1 || items[0].Amount != 235040 || items[0].Category != domain.Fuel ||
				items[0].Comment != "Татнефть" || items[0].Date != "2026-12-10" || items[0].AttachmentCount != 1 {
				t.Fatalf("%s saved expense = %+v", filename, items)
			}
		})
	}
}

func TestBankOFDPDFRecognizesFuel(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	msg.files["doc"] = receiptPDF(
		"Кассовый чек № 12345",
		`ООО "АЗС Ромашка"`,
		`Пользователь: ООО "АЗС Ромашка"`,
		"Место расчетов: АЗС № 7",
		"Дата и время: 10.12.2026 14:32",
		"Приход",
		"1. АИ-95-К5 ЕВРО",
		"42.50 л x 58.20 = 2 473.50",
		"ИТОГ = 2 473.50",
		"ФН 9960440300123456",
		"ОФД: ООО Такском",
	)
	update := textUpdate(777, 777, "")
	update.Message.ID = 350
	update.Message.Document = &models.Document{FileID: "doc", FileName: "ofd_check.pdf"}
	svc.HandleUpdate(ctx, update)
	card := msg.lastMessage()
	if _, ok := buttonWithText(card, "Загрузить выписку"); ok || !strings.Contains(card.Text, "Заправка записана") {
		t.Fatalf("OFD receipt card = %+v", card)
	}
	items := readBotExpenses(t, db.CarStore)
	if len(items) != 1 || items[0].Category != domain.Fuel || items[0].Amount != 247350 ||
		items[0].LitersML == nil || *items[0].LitersML != 42500 || items[0].Comment != "АИ-95-К5 ЕВРО" ||
		items[0].Date != "2026-12-10" || items[0].TankStatus != domain.TankUnknown || items[0].IsFullTank ||
		!strings.Contains(card.Text, "2 473,50 ₽") {
		t.Fatalf("OFD fuel expense = %+v, card = %+v", items, card)
	}
}

func TestBankStatementPDFStillOpensWebImport(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		filename string
		lines    []string
	}{
		{
			name:     "explicit statement heading",
			filename: "document.pdf",
			lines: []string{
				"Выписка по счёту дебетовой карты",
				"Период: 01.12.2026 - 31.12.2026",
				"Дата операции;Дата платежа;Сумма;Описание",
				"01.12.2026;01.12.2026;1 200,00;Покупка",
				"ИТОГО 1 200,00",
			},
		},
		{
			name:     "statement table header without title",
			filename: "neutral.pdf",
			lines: []string{
				"Дата операции;Дата платежа;Сумма;Описание",
				"01.12.2026;01.12.2026;1 200,00;Покупка",
				"02.12.2026;02.12.2026;850,00;Покупка",
				"ИТОГО 2 050,00",
			},
		},
		{
			name:     "statement filename",
			filename: "Выписка.pdf",
			lines: []string{
				"10.12.2026 покупка 1200 руб TATNEFT",
			},
		},
	}
	for i, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			msg.files["doc"] = receiptPDF(tc.lines...)
			update := textUpdate(777, 777, "")
			update.Message.ID = 360 + i
			update.Message.Document = &models.Document{FileID: "doc", FileName: tc.filename}
			svc.HandleUpdate(ctx, update)
			card := msg.lastMessage()
			if button, ok := buttonWithText(card, "Загрузить выписку"); !ok || button.WebAppURL == "" ||
				!strings.Contains(button.WebAppURL, "bank=1") || len(readBotExpenses(t, db.CarStore)) != 0 {
				t.Fatalf("statement %s did not open web import: %+v", tc.filename, card)
			}
		})
	}
}

func TestBankPastedOFDQRUsesExpenseConfirmation(t *testing.T) {
	t.Parallel()
	for i, tc := range []struct {
		name  string
		input string
	}{
		{name: "bare fiscal QR", input: "t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1"},
		{name: "OFD link", input: "https://ofd.example/receipt?t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			update := textUpdate(777, 777, tc.input)
			update.Message.ID = 380 + i
			svc.HandleUpdate(ctx, update)
			preview := msg.lastMessage()
			if !strings.Contains(preview.Text, "1 234,56 ₽") || !strings.Contains(preview.Text, "10 декабря 2026") ||
				strings.Contains(preview.Text, "Не понял") || callbackForText(preview, "Сохранить") != "" {
				t.Fatalf("QR preview = %+v", preview)
			}
			category := callbackForText(preview, "Мойка")
			if category == "" {
				t.Fatalf("QR preview has no category buttons: %+v", preview)
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, category))
			save := callbackForText(msg.lastMessage(), "Сохранить")
			if save == "" {
				t.Fatalf("QR preview has no save button after category: %+v", msg.lastMessage())
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
			items := readBotExpenses(t, db.CarStore)
			if len(items) != 1 || items[0].Amount != 123456 || items[0].Date != "2026-12-10" ||
				items[0].Category != domain.Wash || items[0].Source != domain.QR || items[0].AttachmentCount != 0 {
				t.Fatalf("QR expense = %+v", items)
			}
		})
	}
}

func TestBankPastedQRRequiresFullFiscalParamsAndSingleMessage(t *testing.T) {
	t.Parallel()
	full := "t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1"
	for _, input := range []string{
		"https://example.com/?t=20261210T1734&s=1234.56",
		"https://ofd.example/receipt?t=20261210T1734&s=1234.56&fn=9960440300123456&n=1",
		"https://ofd.example/receipt?t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345",
		"напомни завтра проверить масло " + full,
		"/start " + full,
	} {
		if draft, ok := parsePastedReceiptQR(input); ok {
			t.Errorf("parsePastedReceiptQR(%q) = %+v, want false", input, draft)
		}
	}

	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	before, err := db.account.TelegramState(ctx, 777)
	if err != nil || before.Mode == domain.ChatModeIdle {
		t.Fatalf("draft was not opened: state=%+v err=%v", before, err)
	}
	update := textUpdate(777, 777, full)
	update.Message.ID = 401
	svc.HandleUpdate(ctx, update)
	after, err := db.account.TelegramState(ctx, 777)
	if err != nil || after.Mode != before.Mode || after.DraftJSON != before.DraftJSON {
		t.Fatalf("pasted QR changed open draft: before=%+v after=%+v err=%v", before, after, err)
	}
	if items := readBotExpenses(t, db.CarStore); len(items) != 0 {
		t.Fatalf("pasted QR silently saved open draft: %+v", items)
	}
	if !strings.Contains(msg.lastMessage().Text, "черновик") {
		t.Fatalf("expected draft notice, got %+v", msg.lastMessage())
	}
}

func TestBankPastedQRFuelTankStatus(t *testing.T) {
	t.Parallel()
	for _, explicitFull := range []bool{false, true} {
		name := "unknown by default"
		if explicitFull {
			name = "explicit full tank"
		}
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			svc.SetIntake(intake.NewEngine(nil, nil, nil))
			update := textUpdate(777, 777, "t=20261210T1734&s=2473.50&fn=9960440300123456&i=12345&fp=987654321&n=1")
			update.Message.ID = 420
			svc.HandleUpdate(ctx, update)
			fuel := callbackForText(msg.lastMessage(), "Топливо")
			if fuel == "" {
				t.Fatalf("QR fuel preview has no fuel button: %+v", msg.lastMessage())
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, fuel))
			if explicitFull {
				tank := callbackForText(msg.lastMessage(), "Отметить полный бак")
				if tank == "" {
					t.Fatalf("QR fuel preview has no tank button: %+v", msg.lastMessage())
				}
				svc.HandleUpdate(ctx, callbackUpdate(777, 777, tank))
			}
			save := callbackForText(msg.lastMessage(), "Сохранить")
			if save == "" {
				t.Fatalf("QR fuel preview has no save button: %+v", msg.lastMessage())
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
			items := readBotExpenses(t, db.CarStore)
			wantStatus := domain.TankUnknown
			if explicitFull {
				wantStatus = domain.TankFull
			}
			if len(items) != 1 || items[0].Category != domain.Fuel || items[0].Source != domain.QR ||
				items[0].TankStatus != wantStatus || items[0].IsFullTank != explicitFull {
				t.Fatalf("QR fuel tank state = %+v, want %q", items, wantStatus)
			}
		})
	}
}
