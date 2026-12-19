package botchat

import (
	"os"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func TestEstimateUsesLocalReviewWithoutSaving(t *testing.T) {
	t.Parallel()
	const quote = "Замена масла 1500\nФильтр 900\nИтого 2400"
	for _, kind := range []string{"command", "text", "photo", "pdf", "ocr", "filename", "voice"} {
		t.Run(kind, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, dir := setupBotTest(t)
			ocr := quote
			update := textUpdate(777, 777, "")
			update.Message.ID = 411
			switch kind {
			case "command":
				update.Message.Text = "/estimate\n" + quote
			case "text":
				update.Message.Text = "Проверь смету: " + quote
			case "photo", "ocr", "filename":
				msg.files["file"] = []byte{0xff, 0xd8, 0xff, 0xe0}
				if kind == "filename" {
					update.Message.Document = &models.Document{FileID: "file", FileName: "Смета_17.jpg"}
				} else {
					update.Message.Photo = []models.PhotoSize{{FileID: "file"}}
					if kind == "ocr" {
						ocr = "ООО Сервис\nПредварительная смета № 44\n" + quote
					} else {
						update.Message.Caption = "Смета"
					}
				}
			case "pdf":
				msg.files["pdf"] = []byte("%PDF-1.4\n1 0 obj\nstream\nBT (" + strings.ReplaceAll(quote, "\n", ") Tj\n(") + ") Tj ET\nendstream\nendobj\n%%EOF")
				update.Message.Document = &models.Document{FileID: "pdf", FileName: "service.pdf"}
				update.Message.Caption = "/estimate"
			case "voice":
				msg.files["voice"] = []byte("recording")
				update.Message.Voice = &models.Voice{FileID: "voice"}
			}
			svc.SetIntake(intake.NewEngine(transcript(ocr), transcript("Проверь смету "+quote), nil))
			svc.HandleUpdate(ctx, update)
			svc.HandleUpdate(ctx, update)
			card := msg.lastMessage()
			if len(msg.sent) != 1 || !card.HTML || !strings.Contains(card.Text, "Проверка сметы") ||
				!strings.Contains(card.Text, "2 400 ₽") || !strings.Contains(card.Text, "Суммы совпадают") ||
				!strings.Contains(card.Text, "Вопросы мастеру") ||
				!strings.Contains(card.Text, "Расход не записан") || callbackForText(card, "Исправить смету") == "" ||
				len(card.Buttons) < 2 || !strings.Contains(card.Buttons[1][0].CopyText, "?") {
				t.Fatalf("unexpected estimate response: %+v", msg.sent)
			}
			if len(readBotExpenses(t, db.CarStore)) != 0 {
				t.Fatal("estimate recorded as payment")
			}
			if _, err := os.Stat(dir); !os.IsNotExist(err) {
				t.Fatalf("estimate saved to uploads: %v", err)
			}
			state, err := db.account.TelegramState(ctx, 777)
			if err != nil || state.Mode != domain.ChatModeIdle || state.PendingFilePath != nil || state.DraftJSON != "{}" || state.LastIntakeBatchID != nil {
				t.Fatalf("stored document or unexpected draft: %+v, %v", state, err)
			}
		})
	}
}

func TestEstimatePromptAndCorrections(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	if !strings.Contains(msg.lastMessage().Text, "Сметы") {
		t.Fatal("missing estimate footer in help")
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
	if !strings.Contains(msg.lastMessage().Text, "/cancel") {
		t.Fatalf("expected estimate prompt: %+v", msg.lastMessage())
	}
	restarted, err := New(db.account, svc.uploadDir, "https://garage.example", msg, svc.clock, nil)
	if err != nil {
		t.Fatal(err)
	}
	msg.files["photo"] = []byte{0xff, 0xd8, 0xff, 0xe0}
	restarted.SetIntake(intake.NewEngine(transcript("Замена масла 2000\nИтого 2000"), nil, nil))
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 431
	photo.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
	restarted.HandleUpdate(ctx, photo)
	restarted.HandleUpdate(ctx, photo)
	restart := callbackForText(msg.lastMessage(), "Исправить смету")
	if restart == "" {
		t.Fatalf("missing edit action after restart: %+v", msg.lastMessage())
	}
	restarted.HandleUpdate(ctx, callbackUpdate(777, 777, restart))
	corrected := textUpdate(777, 777, "Замена масла 3000\nИтого 3000")
	corrected.Message.ID = 432
	restarted.HandleUpdate(ctx, corrected)
	restarted.HandleUpdate(ctx, corrected)
	if !strings.Contains(msg.lastMessage().Text, "3 000 ₽") || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("correction not reviewed safely: %+v", msg.sent)
	}
	restarted.SetIntake(nil)
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "мойка 900"))
	if items := readBotExpenses(t, db.CarStore); len(items) != 1 || items[0].Amount != 90000 {
		t.Fatalf("normal quick entry did not resume: %+v", items)
	}
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeIdle || state.LastExpenseID == nil {
		t.Fatalf("cancelling estimate lost previous record: %+v, %v", state, err)
	}
}

func TestEstimateProtectsDraftAndCarScope(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	if _, err := db.account.CreateCar(ctx, db.scope.UserID, "Toyota Corolla"); err != nil {
		t.Fatal(err)
	}
	original := callbackCarKey(db.scope.CarID) + ":estimate:check"
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	before, _ := db.account.TelegramState(ctx, 777)
	for _, text := range []string{"/estimate", "Смета: Замена масла 4500", "Toyota Corolla смета: ремонт 1000"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, text))
		after, err := db.account.TelegramState(ctx, 777)
		if err != nil || before.Mode == domain.ChatModeIdle || before.Mode != after.Mode || before.DraftJSON != after.DraftJSON ||
			len(readBotExpenses(t, db.CarStore)) != 0 {
			t.Fatalf("estimate disturbed %q draft: %+v, %v", text, after, err)
		}
	}
	if !strings.Contains(msg.lastMessage().Text, "/cars") {
		t.Fatal("wrong car accepted")
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Toyota Corolla")))
	count := len(msg.sent)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, original))
	svc.HandleUpdate(ctx, textUpdate(888, 777, "/estimate"))
	svc.HandleUpdate(ctx, textUpdate(777, -777, "Смета: замена масла 3500"))
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeIdle || state.ActiveCarID == db.scope.CarID || count != len(msg.sent) {
		t.Fatalf("stale callback or wrong chat accepted: %+v, %v", state, err)
	}
}

func TestEstimateUnreadableAndPrivateFilesDoNotBecomeExpenses(t *testing.T) {
	t.Parallel()
	svc, db, msg, dir := setupBotTest(t)
	ctx := t.Context()
	msg.files["photo"] = []byte{0xff, 0xd8, 0xff, 0xe0}
	for i, ocr := range []string{"", samplePurchase, strings.Repeat("x", 20001), "Код подтверждения 771344"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
		svc.SetIntake(intake.NewEngine(transcript(ocr), nil, nil))
		u := textUpdate(777, 777, "")
		u.Message.ID = 500 + i
		u.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
		svc.HandleUpdate(ctx, u)
		svc.HandleUpdate(ctx, u)
		got := msg.lastMessage()
		if !strings.Contains(got.Text, "Расход не записан") || strings.Contains(got.Text, "771344") || strings.Contains(got.Text, "VISA1379") {
			t.Fatalf("unexpected reply: %+v", got)
		}
	}
	if items := readBotExpenses(t, db.CarStore); len(items) != 0 {
		t.Fatalf("private or invalid input created a payment: %+v", items)
	}
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("invalid files stored: %v", err)
	}
}

func TestEstimateAdviceUsesOnlySelectedCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	work, _, err := db.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Замена масла", WorkInput: domain.WorkInput{DoneDate: "2026-12-10"},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	err = db.SaveWarranty(ctx, "12345678-1234-4321-8123-123456789abc", domain.WarrantyInput{
		ServiceLogID: &work.Log.ID, Title: "ТО", StartDate: "2026-12-10", Months: 12,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	const quote = "Смета\nЗамена масла 4500\nИтого 6900"
	svc.HandleUpdate(ctx, textUpdate(777, 777, quote))
	answer := msg.lastMessage().Text
	for _, want := range []string{"2 400 ₽", "по гарантии", "повторить"} {
		if !strings.Contains(answer, want) {
			t.Fatalf("missing personal or arithmetic advice %q: %s", want, answer)
		}
	}
	svc.HandleUpdate(ctx, textUpdate(888, 888, quote))
	if got := msg.lastMessage().Text; !strings.Contains(got, "2 400 ₽") || strings.Contains(got, "по гарантии") || strings.Contains(got, "повторить") {
		t.Fatalf("another account received private work history: %s", got)
	}
}

func TestEstimateDoesNotConsumeReminderOrSaveFailedDownloadOnReplay(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Напомни завтра проверить смету"))
	if !strings.Contains(msg.lastMessage().Text, "Напоминание на") {
		t.Fatalf("lost reminder: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
	u := textUpdate(777, 777, "")
	u.Message.ID = 612
	u.Message.Photo = []models.PhotoSize{{FileID: "failed"}}
	svc.HandleUpdate(ctx, u)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
	count := len(msg.sent)
	msg.files["failed"] = []byte{0xff, 0xd8, 0xff, 0xe0}
	svc.SetIntake(intake.NewEngine(transcript("Мойка 950\nИтого 950"), nil, nil))
	svc.HandleUpdate(ctx, u)
	if count != len(msg.sent) || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("redelivered estimate reprocessed after cancellation: %+v", msg.lastMessage())
	}
}

func TestEstimateAlbumMergesPages(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, draft, caption string
		reverse              bool
		clearsWait           bool
	}{
		{"caption first", "", "Смета", false, false},
		{"caption last", "", "Смета", true, false},
		{"waiting", "/estimate", "", false, true},
		{"unrelated draft", "мойка", "Смета", true, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			svc, db, msg, dir := setupBotTest(t)
			svc.albumWindow = 20 * time.Millisecond
			t.Cleanup(svc.Close)
			svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
			if tc.draft != "" {
				svc.HandleUpdate(ctx, textUpdate(777, 777, tc.draft))
			}
			before, err := db.account.TelegramState(ctx, 777)
			if err != nil {
				t.Fatal(err)
			}
			count := len(msg.snapshot())
			ocr := &scriptedOCR{texts: []string{"Замена масла 1500\nФильтр 900", "Итого 2400"}}
			svc.SetIntake(intake.NewEngine(ocr, nil, nil))
			msg.mu.Lock()
			msg.files["page"] = []byte{0xff, 0xd8, 0xff, 0xe0}
			msg.mu.Unlock()
			first, second := textUpdate(777, 777, ""), textUpdate(777, 777, "")
			first.Message.Caption = tc.caption
			for i, page := range []*models.Update{first, second} {
				page.Message.MediaGroupID = "7365123123"
				page.Message.ID = 710 + i
				page.Message.Photo = []models.PhotoSize{{FileID: "page"}}
			}
			if tc.reverse {
				first, second = second, first
			}
			svc.HandleUpdate(ctx, first)
			svc.HandleUpdate(ctx, second)
			svc.HandleUpdate(ctx, first)
			if len(msg.snapshot()) != count {
				t.Fatal("album recognized before the quiet period")
			}
			card := waitAlbum(t, msg, count)
			svc.Close()
			if ocr.calls() != 2 || len(card) != count+1 || !strings.Contains(card[len(card)-1].Text, "2 400") ||
				!strings.Contains(card[len(card)-1].Text, "Суммы совпадают") || strings.Contains(card[len(card)-1].Text, "альбом") {
				t.Fatalf("album review = %+v, ocr %d", card[len(card)-1], ocr.calls())
			}
			after, err := db.account.TelegramState(ctx, 777)
			if err != nil || after.PendingFilePath != nil || len(readBotExpenses(t, db.CarStore)) != 0 {
				t.Fatalf("estimate album saved a payment: %+v, %v", after, err)
			}
			if tc.clearsWait {
				if after.Mode != domain.ChatModeIdle || after.DraftJSON != "{}" {
					t.Fatalf("estimate wait left open: %+v", after)
				}
			} else if after.Mode != before.Mode || after.DraftJSON != before.DraftJSON {
				t.Fatalf("album disturbed draft: before %+v after %+v", before, after)
			}
			if _, err := os.Stat(dir); !os.IsNotExist(err) {
				t.Fatalf("estimate album created attachments: %v", err)
			}
		})
	}
}

func TestEstimateWaitRejectsVoiceAndCommands(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, transcript("Мойка 950"), nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate"))
	voice := textUpdate(777, 777, "")
	voice.Message.Voice = &models.Voice{FileID: "recording"}
	for _, update := range []*models.Update{voice, textUpdate(777, 777, "/add мойка 900"), textUpdate(777, 777, "/undo")} {
		svc.HandleUpdate(ctx, update)
		card := msg.lastMessage()
		if !strings.Contains(card.Text, "Жду смету") || !strings.Contains(card.Text, "/cancel") || !strings.Contains(card.Text, "PDF") {
			t.Fatalf("no guidance while waiting: %+v", card)
		}
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Замена масла 4500\nИтого 4500"))
	if !strings.Contains(msg.lastMessage().Text, "Суммы совпадают") || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("estimate wait was interrupted: %+v", msg.lastMessage())
	}
}

func TestEstimateCopiesAllQuestionsInSeparateButtons(t *testing.T) {
	t.Parallel()
	svc, _, messenger, _ := setupBotTest(t)
	const quote = "Демонтаж защиты картера 300\nУстановка защиты двигателя 600\nРасходники 1500\nАмортизатор левый 1 шт 3000\nЗамена ремня под ключ 9000"
	update := textUpdate(777, 777, "/estimate\n"+quote)
	update.Message.ID = 412
	svc.HandleUpdate(t.Context(), update)
	card := messenger.lastMessage()
	var copied []string
	for _, row := range card.Buttons {
		for _, button := range row {
			if button.CopyText == "" {
				continue
			}
			if utf8.RuneCountInString(button.CopyText) > 256 {
				t.Fatalf("copy text exceeds Telegram limit: %q", button.CopyText)
			}
			copied = append(copied, button.CopyText)
		}
	}
	var expected []string
	for _, flag := range domain.EstimateMarkupFlags(domain.ParseEstimate(quote)) {
		expected = append(expected, flag.Question)
		if !strings.Contains(card.Text, flag.Question) {
			t.Errorf("message omits %q", flag.Question)
		}
	}
	if len(expected) != 4 || len(copied) != 2 || strings.Join(copied, "\n") != strings.Join(expected, "\n") {
		t.Fatalf("expected four complete questions in two buttons, got %q in %+v", copied, card)
	}
}
