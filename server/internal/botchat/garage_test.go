package botchat

import (
	"context"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
	"github.com/go-telegram/bot/models"
)

func TestBotPrivateChatsKeepRecordsAndUploadsSeparate(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)
	msg.files["same"] = albumJPEG(0)
	photo := func(id int64, caption string) *models.Update {
		update := textUpdate(id, id, "")
		update.Message.ID = 51
		update.Message.Photo = []models.PhotoSize{{FileID: "same"}}
		update.Message.Caption = caption
		return update
	}

	svc.HandleUpdate(ctx, photo(777, "мойка 900"))
	firstUndo := callbackForText(msg.lastMessage(), "Отменить запись")
	svc.HandleUpdate(ctx, photo(888, "сервис 3200"))
	secondUndo := callbackForText(msg.lastMessage(), "Отменить запись")
	if firstUndo == "" || secondUndo == "" || firstUndo == secondUndo {
		t.Fatalf("expected distinct undo callbacks, got %q and %q", firstUndo, secondUndo)
	}

	first := readBotExpenses(t, db.CarStore)
	if len(first) != 1 || first[0].Amount != 90000 {
		t.Fatalf("first user's expenses: %+v", first)
	}
	secondUser, err := db.account.EnsureUserWithDefaultCar(ctx, 888, "")
	if err != nil {
		t.Fatal(err)
	}
	secondScope, err := db.account.ActiveCarScope(ctx, secondUser.ID)
	if err != nil {
		t.Fatal(err)
	}
	secondCar := db.account.ForCar(secondScope)
	second := readBotExpenses(t, secondCar)
	if len(second) != 1 || second[0].Amount != 320000 {
		t.Fatalf("second user's expenses: %+v", second)
	}

	firstFile := checkBotUpload(t, db.CarStore, db.scope, first[0].ID, uploadDir)
	secondFile := checkBotUpload(t, secondCar, secondScope, second[0].ID, uploadDir)

	// Even a callback addressed to the current car cannot delete another user's expense.
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, firstUndo))
	otherCarUndo := secondUndo[:strings.LastIndexByte(secondUndo, ':')+1] + fmt.Sprint(first[0].ID)
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, otherCarUndo))
	if len(readBotExpenses(t, db.CarStore)) != 1 || len(readBotExpenses(t, secondCar)) != 1 {
		t.Fatal("foreign undo changed an expense")
	}
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, secondUndo))
	if len(readBotExpenses(t, secondCar)) != 0 {
		t.Fatal("owner could not undo their own expense")
	}
	if _, err := os.Stat(secondFile); !os.IsNotExist(err) {
		t.Fatalf("second user's upload remained after undo: %v", err)
	}
	if _, err := os.Stat(firstFile); err != nil {
		t.Fatalf("undo removed first user's upload: %v", err)
	}

	restarted, err := New(db.account, uploadDir, "https://garage.example", msg, svc.clock, nil)
	if err != nil {
		t.Fatal(err)
	}
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	restarted.HandleUpdate(ctx, textUpdate(888, 888, "/start"))
	if msg.configured[777] != 1 || msg.configured[888] != 1 {
		t.Fatalf("expected each menu to persist after restart: %+v", msg.configured)
	}
}

func TestBotSwitchAndAddressedExpenseKeepDraftOnItsCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 500"))
	firstUndo := callbackForText(msg.lastMessage(), "Отменить запись")

	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	second, err := db.account.CreateCar(ctx, db.scope.UserID, "Toyota Corolla")
	if err != nil {
		t.Fatal(err)
	}
	secondCar := db.account.ForCar(domain.CarScope{UserID: db.scope.UserID, CarID: second.ID})

	msg.files["pending"] = albumJPEG(0)
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 50
	photo.Message.Photo = []models.PhotoSize{{FileID: "pending"}}
	svc.HandleUpdate(ctx, photo)
	if !hasCarPickerCommand(msg.commands[777]) {
		t.Fatalf("the second car did not add /cars to the menu: %+v", msg.commands[777])
	}
	cancelFirst := callbackForText(msg.lastMessage(), "Отмена")
	pending, err := db.account.TelegramState(ctx, 777)
	if err != nil || pending.PendingFilePath == nil || cancelFirst == "" {
		t.Fatalf("expected an active file draft, got %+v, %v", pending, err)
	}

	addressed := textUpdate(777, 777, "/add toyota COROLLA мойка 900")
	addressed.Message.ID = 51
	svc.HandleUpdate(ctx, addressed)
	confirmation := msg.lastMessage()
	if !strings.Contains(confirmation.Text, "Toyota Corolla") || len(confirmation.Buttons) != 1 || len(confirmation.Buttons[0]) == 0 {
		t.Fatalf("addressed expense confirmation: %+v", confirmation)
	}
	link, err := url.Parse(confirmation.Buttons[0][0].WebAppURL)
	if err != nil || link.Query().Get("car") != fmt.Sprint(second.ID) {
		t.Fatalf("addressed expense link = %v, %v", link, err)
	}
	svc.HandleUpdate(ctx, addressed)
	if first, other := readBotExpenses(t, db.CarStore), readBotExpenses(t, secondCar); len(first) != 1 ||
		len(other) != 1 || other[0].Amount != 90000 || other[0].AttachmentCount != 0 {
		t.Fatalf("first car expenses = %+v, second car expenses = %+v", first, other)
	}
	afterAddressed, err := db.account.TelegramState(ctx, 777)
	if err != nil || afterAddressed.ActiveCarID != db.scope.CarID ||
		afterAddressed.PendingFilePath == nil || *afterAddressed.PendingFilePath != *pending.PendingFilePath {
		t.Fatalf("addressed expense disturbed selected car or draft: %+v, %v", afterAddressed, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	pick := callbackForText(msg.lastMessage(), "Toyota Corolla")
	if pick == "" {
		t.Fatalf("second car missing from picker: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, pick))
	if _, err := os.Stat(filepath.Join(uploadDir, *pending.PendingFilePath)); !os.IsNotExist(err) {
		t.Fatalf("switching left the previous draft file on disk: %v", err)
	}

	restarted, err := New(db.account, uploadDir, "https://garage.example", msg, svc.clock, nil, Config{SupportBotURL: "https://t.me/checkin_test_support_bot"})
	if err != nil {
		t.Fatal(err)
	}
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "бензин 2200"))
	restarted.HandleUpdate(ctx, callbackUpdate(777, 777, cancelFirst))
	restarted.HandleUpdate(ctx, callbackUpdate(777, 777, firstUndo))
	if first, other := readBotExpenses(t, db.CarStore), readBotExpenses(t, secondCar); len(first) != 1 || len(other) != 2 {
		t.Fatalf("switch or stale callbacks changed the wrong records: first %+v, second %+v", first, other)
	}

	if err := db.account.ArchiveCar(ctx, db.scope.UserID, second.ID); err != nil {
		t.Fatal(err)
	}
	restarted.HandleUpdate(ctx, callbackUpdate(777, 777, pick))
	if hasCarPickerCommand(msg.commands[777]) {
		t.Fatalf("/cars remained in the menu for one car: %+v", msg.commands[777])
	}
	unselected := textUpdate(777, 777, "мойка 1000")
	unselected.Message.ID = 52
	restarted.HandleUpdate(ctx, unselected)
	if first, other := readBotExpenses(t, db.CarStore), readBotExpenses(t, secondCar); len(first) != 1 || len(other) != 2 {
		t.Fatalf("archived selection routed a write: first %+v, second %+v", first, other)
	}
	if !strings.Contains(msg.lastMessage().Text, "Выберите машину") {
		t.Fatalf("expected picker after selected car was archived, got %q", msg.lastMessage().Text)
	}
	requireSupportLink(t, msg.lastMessage())
	chooseFirst := callbackForText(msg.lastMessage(), "Мой автомобиль")
	if chooseFirst == "" {
		t.Fatalf("the remaining car was missing from the picker: %+v", msg.lastMessage())
	}
	restarted.HandleUpdate(ctx, callbackUpdate(777, 777, chooseFirst))
	restarted.HandleUpdate(ctx, unselected)
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "Toyota Corolla мойка 1500"))
	if !strings.Contains(msg.lastMessage().Text, "в архиве") || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatalf("a blocked or archived-car expense reached the selected car: %+v", msg.lastMessage())
	}
	if err := db.account.ArchiveCar(ctx, db.scope.UserID, db.scope.CarID); err != nil {
		t.Fatal(err)
	}
	restarted.HandleUpdate(ctx, textUpdate(777, 777, "пробег 12345"))
	if !strings.Contains(msg.lastMessage().Text, "Нет активных машин") {
		t.Fatalf("expected no active car notice, got %q", msg.lastMessage().Text)
	}
	requireSupportLink(t, msg.lastMessage())
	cars, err := db.account.Cars(ctx, db.scope.UserID)
	if err != nil || len(cars) != 2 || cars[0].ArchivedAt == nil || cars[1].ArchivedAt == nil {
		t.Fatalf("a bot update recreated a default car: %+v, %v", cars, err)
	}
}

func TestBotReceiptRecognitionDoesNotBlockOtherChats(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	svc, db, msg, uploadDir := setupBotTest(t)
	msg.files["receipt"] = albumJPEG(0)
	started, release, firstDone := make(chan struct{}), make(chan struct{}), make(chan struct{})
	svc.receipts = receiptRecognizerFunc(func(ctx context.Context, _ []byte) (receipts.Draft, error) {
		close(started)
		select {
		case <-release:
			amount := domain.Kopecks(180000)
			return receipts.Draft{AmountKopecks: &amount}, nil
		case <-ctx.Done():
			return receipts.Draft{}, ctx.Err()
		}
	})

	photo := textUpdate(777, 777, "")
	photo.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
	go func() {
		defer close(firstDone)
		svc.HandleUpdate(ctx, photo)
	}()
	defer func() {
		cancel()
		<-firstDone
	}()
	select {
	case <-started:
	case <-ctx.Done():
		t.Fatal("receipt recognition did not start")
	}

	secondDone := make(chan struct{})
	go func() {
		defer close(secondDone)
		svc.HandleUpdate(ctx, textUpdate(888, 888, "бензин 3200"))
	}()
	select {
	case <-secondDone:
	case <-ctx.Done():
		t.Fatal("the second chat was blocked by receipt recognition in the first chat")
	}
	if !strings.Contains(msg.lastMessage().Text, "3 200 ₽") {
		t.Fatalf("second chat never saved its expense: %+v", msg.lastMessage())
	}
	if err := db.account.ArchiveCar(ctx, db.scope.UserID, db.scope.CarID); err != nil {
		t.Fatal(err)
	}
	close(release)
	select {
	case <-firstDone:
	case <-ctx.Done():
		t.Fatal("receipt processing did not finish")
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.PendingFilePath != nil {
		t.Fatalf("receipt draft after concurrent archive: %+v, %v", state, err)
	}
	files, err := os.ReadDir(filepath.Join(uploadDir, "users", fmt.Sprint(db.scope.UserID), "cars", fmt.Sprint(db.scope.CarID), "attachments"))
	if err != nil || len(files) != 0 {
		t.Fatalf("receipt uploaded to concurrently archived car: %v, %v", files, err)
	}
}

func TestBotIntakeStaysOnTheActiveCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	second, err := db.account.CreateCar(ctx, db.scope.UserID, "Toyota Corolla")
	if err != nil {
		t.Fatal(err)
	}
	secondScope := domain.CarScope{UserID: db.scope.UserID, CarID: second.ID}
	secondCar := db.account.ForCar(secondScope)
	if err := db.SaveCarPassport(ctx, domain.CarPassport{VIN: "WVGZZZ5NZKW123456"}); err != nil {
		t.Fatal(err)
	}
	if err := secondCar.SaveCarPassport(ctx, domain.CarPassport{
		VIN: "JTDBR32E720123456", Items: []domain.CarPassportItem{{Key: "Масло", Value: "0W-20"}},
	}); err != nil {
		t.Fatal(err)
	}
	for _, car := range []*store.CarStore{db.CarStore, secondCar} {
		if _, _, err := car.CreateReading(ctx, 90000, "2026-12-01"); err != nil {
			t.Fatal(err)
		}
		interval := int64(10000)
		if _, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
			Kind: domain.MaintenanceService, Title: "Замена масла в двигателе", IntervalKm: &interval,
			RemindDaysBefore: 14, RemindKmBefore: 1000,
		}, "2026-12-11"); err != nil {
			t.Fatal(err)
		}
	}

	addressed := textUpdate(777, 777, "Toyota Corolla заменил антифриз на 5000, пробег 91 200")
	addressed.Message.ID = 80
	svc.HandleUpdate(ctx, addressed)
	if !strings.Contains(msg.lastMessage().Text, "категорию и сумму") {
		t.Fatalf("prefix should stay a quick entry, got %q", msg.lastMessage().Text)
	}
	if len(readBotExpenses(t, db.CarStore)) != 0 || len(readBotExpenses(t, secondCar)) != 0 {
		t.Fatal("a car-name prefix created an intake")
	}
	assertDueOdometer(t, db.CarStore, 100000)
	assertDueOdometer(t, secondCar, 100000)

	update := textUpdate(777, 777, "заменил масло в двигателе на 5000, пробег 91 200")
	update.Message.ID = 81
	svc.HandleUpdate(ctx, update)
	card := msg.lastMessage()
	undo := callbackForText(card, "Отменить запись")
	if undo == "" || !strings.HasPrefix(undo, callbackCarKey(db.scope.CarID)+":") || !strings.Contains(card.Text, "ТО обновлено") {
		t.Fatalf("intake confirmation: %+v", card)
	}
	if len(readBotExpenses(t, db.CarStore)) != 1 || len(readBotExpenses(t, secondCar)) != 0 {
		t.Fatal("intake expense crossed cars")
	}
	assertDueOdometer(t, db.CarStore, 101200)
	assertDueOdometer(t, secondCar, 100000)
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.LastIntakeBatchID == nil || state.ActiveCarID != db.scope.CarID {
		t.Fatalf("expected an intake ref on the active car, got %+v, %v", state, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/car"))
	if !strings.Contains(msg.lastMessage().Text, "WVGZZZ5NZKW123456") || strings.Contains(msg.lastMessage().Text, "JTDBR32E720123456") {
		t.Fatalf("passport followed the wrong car: %q", msg.lastMessage().Text)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	pick := callbackForText(msg.lastMessage(), "Toyota Corolla")
	if pick == "" {
		t.Fatalf("second car missing from picker: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, pick))
	switched, err := db.account.TelegramState(ctx, 777)
	if err != nil || switched.ActiveCarID != second.ID || switched.Mode != domain.ChatModeIdle ||
		switched.LastIntakeBatchID != nil || switched.LastExpenseID != nil || switched.LastAttachmentID != nil || switched.PendingFilePath != nil {
		t.Fatalf("switching left a draft or a last ref: %+v, %v", switched, err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/undo"))
	if !strings.Contains(msg.lastMessage().Text, "Нет последней записи") {
		t.Fatalf("undo after switch: %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, undo))
	if len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("stale intake undo changed the previous car")
	}
	assertDueOdometer(t, db.CarStore, 101200)

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/car"))
	if !strings.Contains(msg.lastMessage().Text, "JTDBR32E720123456") || !strings.Contains(msg.lastMessage().Text, "0W-20") {
		t.Fatalf("second passport: %q", msg.lastMessage().Text)
	}

	msg.files["order-pdf"] = []byte("%PDF-1.4\n1 0 obj\n<< /Length 45 >>\nstream\nBT (\\320\\230\\321\\202\\320\\276\\320\\263\\320\\276 \\320\\272 \\320\\276\\320\\277\\320\\273\\320\\260\\321\\202\\320\\265 900 \\321\\200\\321\\203\\320\\261.) Tj ET\nendstream\nendobj\n%%EOF")
	pdf := textUpdate(777, 777, "")
	pdf.Message.ID = 82
	pdf.Message.Document = &models.Document{FileID: "order-pdf", FileName: "order.pdf"}
	svc.HandleUpdate(ctx, pdf)
	pdfCard := msg.lastMessage()
	if !strings.Contains(pdfCard.Text, "900 ₽") || !strings.Contains(pdfCard.Text, "Toyota Corolla") {
		t.Fatalf("PDF intake confirmation: %+v", pdfCard)
	}
	pdfExpenses := readBotExpenses(t, secondCar)
	if len(pdfExpenses) != 1 || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatalf("PDF intake crossed cars: first %d, second %d", len(readBotExpenses(t, db.CarStore)), len(pdfExpenses))
	}
	pdfFile := checkBotUpload(t, secondCar, secondScope, pdfExpenses[0].ID, uploadDir)
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(pdfCard, "Отменить запись")))
	if _, err := os.Stat(pdfFile); !os.IsNotExist(err) {
		t.Fatalf("PDF file remains after undo: %v", err)
	}
	if len(readBotExpenses(t, secondCar)) != 0 || len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("PDF undo changed the wrong car")
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	back := callbackForText(msg.lastMessage(), "Мой автомобиль")
	if back == "" {
		t.Fatalf("first car missing from picker: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, back))
	svc.HandleUpdate(ctx, callbackUpdate(888, 888, undo))
	if len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("another account undid the intake")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, undo))
	if len(readBotExpenses(t, db.CarStore)) != 0 || len(readBotExpenses(t, secondCar)) != 0 {
		t.Fatal("owner undo did not remove only the first car's intake")
	}
	assertDueOdometer(t, db.CarStore, 100000)
	assertDueOdometer(t, secondCar, 100000)
}

func TestBotVoiceWithoutActiveCarDoesNotSave(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, fakeIntakeTranscriber{}, nil))
	if err := db.account.ArchiveCar(ctx, db.scope.UserID, db.scope.CarID); err != nil {
		t.Fatal(err)
	}
	messenger.files["voice-x"] = []byte("ogg")
	update := textUpdate(777, 777, "")
	update.Message.ID = 401
	update.Message.Voice = &models.Voice{FileID: "voice-x", MimeType: "audio/ogg"}
	svc.HandleUpdate(ctx, update)
	if !strings.Contains(messenger.lastMessage().Text, "Нет активных машин") {
		t.Fatalf("voice without a car: %q", messenger.lastMessage().Text)
	}
	if len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("voice wrote without an active car")
	}
}

func assertDueOdometer(t *testing.T, car *store.CarStore, km int64) {
	t.Helper()
	_, items, err := car.Maintenance(t.Context(), "2026-12-11")
	if err != nil || len(items) != 1 || items[0].DueOdometerKm == nil || *items[0].DueOdometerKm != km {
		t.Fatalf("maintenance due = %+v, err = %v, want %d", items, err, km)
	}
}

func hasCarPickerCommand(commands []models.BotCommand) bool {
	for _, command := range commands {
		if command.Command == "cars" {
			return true
		}
	}
	return false
}

func readBotExpenses(t *testing.T, car *store.CarStore) []domain.Expense {
	t.Helper()
	expenses, err := car.Expenses(t.Context(), "2026-12")
	if err != nil {
		t.Fatal(err)
	}
	return expenses
}

func checkBotUpload(t *testing.T, car *store.CarStore, scope domain.CarScope, id int64, uploadDir string) string {
	t.Helper()
	files, err := car.AttachmentsForExpense(t.Context(), id)
	if err != nil || len(files) != 1 {
		t.Fatalf("expected one attached file, got %+v, %v", files, err)
	}
	namespace := fmt.Sprintf("users/%d/cars/%d/attachments/", scope.UserID, scope.CarID)
	if !strings.HasPrefix(files[0].FilePath, namespace) {
		t.Fatalf("attachment %q is outside %q", files[0].FilePath, namespace)
	}
	full := filepath.Join(uploadDir, filepath.FromSlash(files[0].FilePath))
	if _, err := os.Stat(full); err != nil {
		t.Fatal(err)
	}
	return full
}
