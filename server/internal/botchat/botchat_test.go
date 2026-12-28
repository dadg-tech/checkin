package botchat

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
	"checkin/server/internal/storetest"
	"github.com/go-telegram/bot/models"
)

func TestParseQuickExpense(t *testing.T) {
	t.Parallel()
	today := "2026-12-11"

	got := ParseQuickExpense("бензин 3200, 42 л, 84200 км", today)
	if got.Category != domain.Fuel || got.Amount != 320000 || got.LitersML == nil || *got.LitersML != 42000 || got.OdometerKm == nil || *got.OdometerKm != 84200 {
		t.Fatalf("parsed classic fuel = %+v", got)
	}

	got = ParseQuickExpense("95й 3180.50 48,5л 84 200 км Газпромнефть", today)
	if got.Category != domain.Fuel || got.Amount != 318050 || got.LitersML == nil || *got.LitersML != 48500 || got.OdometerKm == nil || *got.OdometerKm != 84200 || !strings.Contains(got.Comment, "Газпромнефть") {
		t.Fatalf("parsed detailed fuel = %+v", got)
	}

	got = ParseQuickExpense("мойка 900 вчера", today)
	if got.Category != domain.Wash || got.Amount != 90000 || got.Date != "2026-12-10" {
		t.Fatalf("parsed wash yesterday = %+v", got)
	}

	got = ParseQuickExpense("бензин 3\u00a0200,50, 42 л, 84\u202f200 км", today)
	if got.Amount != 320050 || got.OdometerKm == nil || *got.OdometerKm != 84200 || got.Comment != "" {
		t.Fatalf("parsed grouped amounts = %+v", got)
	}

	got = ParseQuickExpense("осаго 14200", today)
	if got.Category != domain.Insurance || got.Amount != 1420000 || got.Comment != "осаго" {
		t.Fatalf("parsed insurance = %+v", got)
	}

	got = ParseQuickExpense("3200", today)
	if got.Category != "" || got.Amount != 320000 {
		t.Fatalf("parsed amount-only = %+v", got)
	}

	got = ParseQuickExpense("бензин 42 л", today)
	if got.Category != domain.Fuel || got.Amount != 0 || got.LitersML == nil || *got.LitersML != 42000 || !got.FuelHold || got.DirectFuel {
		t.Fatalf("parsed missing-amount = %+v", got)
	}

	got = ParseQuickExpense("95 50л 3100 84500", today)
	if !got.DirectFuel || got.Category != domain.Fuel || got.Amount != 310000 || got.LitersML == nil || *got.LitersML != 50000 || got.OdometerKm == nil || *got.OdometerKm != 84500 {
		t.Fatalf("parsed compact octane = %+v", got)
	}
	got = ParseQuickExpense("АИ-95 45.5л 2850р 120300км", today)
	if !got.DirectFuel || got.Amount != 285000 || got.LitersML == nil || *got.LitersML != 45500 || got.OdometerKm == nil || *got.OdometerKm != 120300 || !strings.Contains(got.Comment, "АИ-95") {
		t.Fatalf("parsed ai-95 = %+v", got)
	}
	got = ParseQuickExpense("ДТ 60л 4200", today)
	if !got.DirectFuel || got.Amount != 420000 || got.LitersML == nil || *got.LitersML != 60000 || got.OdometerKm != nil || !strings.Contains(got.Comment, "ДТ") {
		t.Fatalf("parsed diesel without odometer = %+v", got)
	}
	got = ParseQuickExpense("бензин 50л 3100 84500", today)
	if !got.DirectFuel || got.Amount != 310000 || got.OdometerKm == nil || *got.OdometerKm != 84500 || got.Comment != "" {
		t.Fatalf("parsed petrol line = %+v", got)
	}
	got = ParseQuickExpense("95 50л 3100 200", today)
	if got.DirectFuel || !got.FuelHold || got.Amount != 0 || got.OdometerKm != nil {
		t.Fatalf("parsed ambiguous tail = %+v", got)
	}
	got = ParseQuickExpense("масло 4л 2500", today)
	if got.DirectFuel || got.FuelHold || got.Category != domain.Service || got.Amount != 250000 {
		t.Fatalf("parsed service liters as fuel = %+v", got)
	}
	got = ParseQuickExpense("мойка 900", today)
	if got.DirectFuel || got.Category != domain.Wash || got.Amount != 90000 {
		t.Fatalf("parsed wash = %+v", got)
	}

	for raw, want := range map[string]domain.Category{
		"МСД 300": domain.Parking,
		"Проспект Багратиона 500": domain.Parking,
		"Автодор 800":             domain.Parking,
		"АМПП 250":                domain.Parking,
		"МАДИ 500":                domain.Other,
	} {
		if got = ParseQuickExpense(raw, today); got.Category != want {
			t.Fatalf("parsed %q = %+v, want %s", raw, got, want)
		}
	}
}

type fakeMessenger struct {
	mu         sync.Mutex
	report     []byte
	sent       []OutgoingMessage
	documents  []string
	edited     []int
	nextID     int
	callbacks  []string
	configured map[int64]int
	commands   map[int64][]models.BotCommand
	files      map[string][]byte
	fileNames  map[string]string
	onOutgoing func(OutgoingMessage)
}

func (f *fakeMessenger) Send(_ context.Context, _ int64, msg OutgoingMessage) (int, error) {
	f.mu.Lock()
	f.sent = append(f.sent, msg)
	f.nextID++
	id, hook := f.nextID, f.onOutgoing
	f.mu.Unlock()
	if hook != nil {
		hook(msg)
	}
	return id, nil
}

func (f *fakeMessenger) SendDocument(ctx context.Context, chatID int64, name string, data io.Reader, caption OutgoingMessage) error {
	payload, err := io.ReadAll(data)
	if err != nil {
		return err
	}
	f.mu.Lock()
	f.report = payload
	f.documents = append(f.documents, fmt.Sprintf("%d %s %s %s", chatID, name, caption.Text, f.report))
	f.mu.Unlock()
	_, err = f.Send(ctx, chatID, caption)
	return err
}

func (f *fakeMessenger) Edit(_ context.Context, _ int64, messageID int, msg OutgoingMessage) error {
	f.mu.Lock()
	f.sent = append(f.sent, msg)
	f.edited = append(f.edited, messageID)
	hook := f.onOutgoing
	f.mu.Unlock()
	if hook != nil {
		hook(msg)
	}
	return nil
}

func (f *fakeMessenger) ConfigureChat(_ context.Context, chatID int64, _ string, commands []models.BotCommand) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.configured[chatID]++
	f.commands[chatID] = commands
	return nil
}

func (f *fakeMessenger) AnswerCallback(_ context.Context, _ string, text string) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.callbacks = append(f.callbacks, text)
	return nil
}

func (f *fakeMessenger) DownloadFile(_ context.Context, fileID string, _ int64) ([]byte, string, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.files[fileID], f.fileNames[fileID], nil
}

func (f *fakeMessenger) lastMessage() OutgoingMessage {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.sent) == 0 {
		return OutgoingMessage{}
	}
	return f.sent[len(f.sent)-1]
}

func (f *fakeMessenger) snapshot() []OutgoingMessage {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]OutgoingMessage, len(f.sent))
	copy(out, f.sent)
	return out
}

type botTestGarage struct {
	*store.CarStore
	account *store.Store
	scope   domain.CarScope
}

func setupBotTest(t *testing.T) (*Service, botTestGarage, *fakeMessenger, string) {
	t.Helper()
	ctx := t.Context()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	user, err := db.EnsureUserWithDefaultCar(ctx, 777, "Водитель")
	if err != nil {
		t.Fatal(err)
	}
	scope, err := db.ActiveCarScope(ctx, user.ID)
	if err != nil {
		t.Fatal(err)
	}
	uploadDir := filepath.Join(dir, "uploads")
	msg := &fakeMessenger{
		configured: make(map[int64]int),
		commands:   make(map[int64][]models.BotCommand),
		files:      make(map[string][]byte),
		fileNames:  make(map[string]string),
	}
	fixedNow := func() time.Time { return time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC) }
	svc, err := New(db, uploadDir, "https://garage.example", msg, fixedNow, nil, Config{SupportBotURL: "https://t.me/checkin_test_support_bot"})
	if err != nil {
		t.Fatal(err)
	}
	return svc, botTestGarage{CarStore: db.ForCar(scope), account: db, scope: scope}, msg, uploadDir
}

func textUpdate(userID, chatID int64, text string) *models.Update {
	return &models.Update{
		Message: &models.Message{
			From: &models.User{ID: userID},
			Chat: models.Chat{ID: chatID, Type: models.ChatTypePrivate},
			Text: text,
		},
	}
}

func callbackUpdate(userID, chatID int64, data string) *models.Update {
	return &models.Update{
		CallbackQuery: &models.CallbackQuery{
			ID:   "cb-1",
			From: models.User{ID: userID},
			Message: models.MaybeInaccessibleMessage{
				Message: &models.Message{Chat: models.Chat{ID: chatID, Type: models.ChatTypePrivate}},
			},
			Data: data,
		},
	}
}

func TestBotCarPassport(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/car"))
	if got := messenger.lastMessage().Text; !strings.Contains(got, "Паспорт машины пока пуст") {
		t.Fatalf("unexpected empty passport reply: %q", got)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/add мойка"))
	vin := "WVGZZZ5NZKW123456"
	value := "VW 504 00 & 4,8 л"
	if err := db.SaveCarPassport(ctx, domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{
		{Key: "Масло <двигатель>", Value: value},
		{Key: "Полис", Value: "ААА 001"},
	}}); err != nil {
		t.Fatal(err)
	}

	before := len(messenger.sent)
	svc.HandleUpdate(ctx, textUpdate(999, 999, "/car"))
	svc.HandleUpdate(ctx, textUpdate(777, -777, "/car"))
	if len(messenger.sent) != before+1 || strings.Contains(messenger.lastMessage().Text, vin) {
		t.Fatal("passport leaked to another account or a mismatched chat")
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	if got := messenger.lastMessage().Text; !strings.Contains(got, "Гараж") {
		t.Fatalf("minimal help is missing the garage note: %q", got)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/car"))
	card := messenger.lastMessage()
	want := "📄 <b>Паспорт машины</b>\n<blockquote>VIN: <code>" + vin +
		"</code>\nМасло &lt;двигатель&gt;: <code>VW 504 00 &amp; 4,8 л</code>\nПолис: <code>ААА 001</code></blockquote>"
	if !card.HTML || card.Text != want {
		t.Fatalf("unexpected passport: %+v", card)
	}
	if len(card.Buttons) != 3 || card.Buttons[0][0].CopyText != vin ||
		card.Buttons[1][0].CopyText != value || card.Buttons[2][0].CopyText != "ААА 001" {
		t.Fatalf("unexpected passport clipboard buttons: %+v", card.Buttons)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "900"))
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Category != domain.Wash || expenses[0].Amount != 90000 {
		t.Fatalf("passport interrupted the wash draft: %+v, %v", expenses, err)
	}
}

func TestBotQuickEntryClarificationAndUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	// Groups and mismatched private sender IDs are ignored.
	group := textUpdate(999, -999, "бензин 3200")
	group.Message.Chat.Type = models.ChatTypeGroup
	svc.HandleUpdate(ctx, group)
	svc.HandleUpdate(ctx, textUpdate(999, 777, "бензин 3200"))
	if len(msg.sent) != 0 {
		t.Fatalf("expected non-private updates to be ignored, got %d messages", len(msg.sent))
	}

	// 2. Quick entry creates expense and updates car odometer.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 3200, 42 л, 84200 км"))
	if !strings.Contains(msg.lastMessage().Text, "✅ <b>Заправка записана</b>\n<blockquote><b>3 200 ₽</b>") {
		t.Fatalf("unexpected confirmation: %q", msg.lastMessage().Text)
	}
	items, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 || items[0].Amount != 320000 || *items[0].LitersML != 42000 || *items[0].OdometerKm != 84200 {
		t.Fatalf("expenses after quick entry = %+v, err = %v", items, err)
	}

	// 3. Undo removes the last expense.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/undo"))
	undo := callbackForText(msg.lastMessage(), "Удалить расход")
	if undo == "" {
		t.Fatalf("expected an undo confirmation, got %+v", msg.lastMessage())
	}
	if expenses, _ := db.Expenses(ctx, "2026-12"); len(expenses) != 1 {
		t.Fatalf("undo should wait for confirmation, got %d expenses", len(expenses))
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, undo))
	if !strings.Contains(msg.lastMessage().Text, "отменена") {
		t.Fatalf("unexpected undo reply: %q", msg.lastMessage().Text)
	}
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 0 {
		t.Fatalf("expected 0 expenses after undo, got %d", len(items))
	}

	// 4. Incomplete message (missing amount) asks for clarification, then merges follow-up.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 42 л"))
	if !strings.Contains(msg.lastMessage().Text, "Уточните сумму") {
		t.Fatalf("expected amount clarification, got %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "3150"))
	if !strings.Contains(msg.lastMessage().Text, "<b>3 150 ₽</b>") {
		t.Fatalf("expected saved expense after clarification, got %q", msg.lastMessage().Text)
	}

	// 5. Amount-only message asks for category via buttons, then saves on callback click.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "950"))
	if !strings.Contains(msg.lastMessage().Text, "Выберите категорию") {
		t.Fatalf("expected category prompt, got %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Мойка")))
	if !strings.Contains(msg.lastMessage().Text, "<b>950 ₽</b> · Мойка") {
		t.Fatalf("expected wash expense after callback, got %q", msg.lastMessage().Text)
	}
}

type fakeIntakeTranscriber struct{}

func (fakeIntakeTranscriber) Transcribe(context.Context, []byte, string) (string, error) {
	return "залил 45 литров на 2800, пробег 91 200", nil
}

func TestBotVoiceIntakeAndUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, uploadDir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, fakeIntakeTranscriber{}, nil))
	messenger.files["photo-draft"] = albumJPEG(0)
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 100
	photo.Message.Photo = []models.PhotoSize{{FileID: "photo-draft"}}
	svc.HandleUpdate(ctx, photo)
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.PendingFilePath == nil {
		t.Fatalf("expected a pending photo: %+v, %v", state, err)
	}
	pendingFile := filepath.Join(uploadDir, *state.PendingFilePath)
	if _, err := os.Stat(pendingFile); err != nil {
		t.Fatal(err)
	}

	messenger.files["voice-1"] = []byte("ogg-audio")
	update := textUpdate(777, 777, "")
	update.Message.ID = 101
	update.Message.Voice = &models.Voice{FileID: "voice-1", MimeType: "audio/ogg"}
	svc.HandleUpdate(ctx, update)
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "Черновик расхода") || !strings.Contains(card.Text, "45 л") ||
		!strings.Contains(card.Text, "91\u202f200 км") || callbackForText(card, "Сохранить") == "" ||
		callbackForText(card, "Отмена") == "" {
		t.Fatalf("unexpected voice confirmation card: %+v", card)
	}
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 0 {
		t.Fatalf("voice preview saved before confirmation: %+v, err = %v", expenses, err)
	}
	if _, err := os.Stat(pendingFile); !os.IsNotExist(err) {
		t.Fatalf("voice preview left the discarded draft file: %v", err)
	}
	before := len(messenger.sent)
	svc.HandleUpdate(ctx, update)
	if len(messenger.sent) != before {
		t.Fatalf("voice redelivery duplicated the preview: %+v", messenger.sent)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Сохранить")))
	saved := messenger.lastMessage()
	if !strings.Contains(saved.Text, "Заправка записана") || !strings.Contains(saved.Text, "45 л") ||
		!strings.Contains(saved.Text, "Декабрь 2026 · всего 2 800 ₽") ||
		!strings.Contains(saved.Text, "91\u202f200 км") || callbackForText(saved, "Отменить запись") == "" {
		t.Fatalf("unexpected voice save confirmation: %+v", saved)
	}
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Source != domain.Voice || expenses[0].Amount != 280000 ||
		expenses[0].OdometerKm == nil || *expenses[0].OdometerKm != 91200 {
		t.Fatalf("voice expenses = %+v, err = %v", expenses, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(saved, "Отменить запись")))
	expenses, _ = db.Expenses(ctx, "2026-12")
	car, _ := db.Car(ctx)
	if len(expenses) != 0 || car.OdometerKm != 0 {
		t.Fatalf("voice undo failed: expenses=%+v car=%+v", expenses, car)
	}
}

func TestBotPDFIntakeStoresAttachmentAndUndoRemovesFile(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, uploadDir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	messenger.files["order-pdf"] = []byte("%PDF-1.4\n1 0 obj\n<< /Length 45 >>\nstream\nBT (\\320\\230\\321\\202\\320\\276\\320\\263\\320\\276 \\320\\272 \\320\\276\\320\\277\\320\\273\\320\\260\\321\\202\\320\\265 900 \\321\\200\\321\\203\\320\\261.) Tj ET\nendstream\nendobj\n%%EOF")
	update := textUpdate(777, 777, "")
	update.Message.ID = 103
	update.Message.Document = &models.Document{FileID: "order-pdf", FileName: "order.pdf"}
	svc.HandleUpdate(ctx, update)
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "Записано") || !strings.Contains(card.Text, "900 ₽") {
		t.Fatalf("PDF confirmation = %+v", card)
	}
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Source != domain.Photo || expenses[0].AttachmentCount != 1 {
		t.Fatalf("PDF expenses = %+v, err = %v", expenses, err)
	}
	attachments, err := db.AttachmentsForExpense(ctx, expenses[0].ID)
	if err != nil || len(attachments) != 1 {
		t.Fatalf("PDF attachments = %+v, err = %v", attachments, err)
	}
	namespace := fmt.Sprintf("users/%d/cars/%d/attachments/", db.scope.UserID, db.scope.CarID)
	if !strings.HasPrefix(attachments[0].FilePath, namespace) {
		t.Fatalf("PDF attachment %q is outside %s", attachments[0].FilePath, namespace)
	}
	fullPath := filepath.Join(uploadDir, filepath.FromSlash(attachments[0].FilePath))
	if _, err := os.Stat(fullPath); err != nil {
		t.Fatalf("stored PDF: %v", err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Отменить запись")))
	if _, err := os.Stat(fullPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("PDF file remains after undo: %v", err)
	}
}

func TestBotTextIntakeReschedulesAndRestoresMaintenance(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, nil, nil))
	if _, _, err := db.CreateReading(ctx, 90000, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	interval := int64(10000)
	item, err := db.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceService, Title: "Замена масла в двигателе", IntervalKm: &interval,
		RemindDaysBefore: 14, RemindKmBefore: 1000,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	update := textUpdate(777, 777, "заменил масло в двигателе на 5000, пробег 91 200")
	update.Message.ID = 102
	svc.HandleUpdate(ctx, update)
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "ТО обновлено") || !strings.Contains(card.Text, "101\u202f200 км") {
		t.Fatalf("maintenance confirmation = %+v", card)
	}
	logs, _ := db.ServiceLogs(ctx)
	_, items, err := db.Maintenance(ctx, "2026-12-11")
	if err != nil || len(logs) != 1 || len(items) != 1 || items[0].DueOdometerKm == nil || *items[0].DueOdometerKm != 101200 {
		t.Fatalf("intake logs=%+v maintenance=%+v err=%v", logs, items, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Отменить запись")))
	_, restored, _ := db.Maintenance(ctx, "2026-12-11")
	logs, _ = db.ServiceLogs(ctx)
	if len(logs) != 0 || len(restored) != 1 || restored[0].ID != item.ID || restored[0].DueOdometerKm == nil || *restored[0].DueOdometerKm != 100000 {
		t.Fatalf("restored logs=%+v maintenance=%+v", logs, restored)
	}
}

func msgSentWithText(messages []OutgoingMessage, fragment string) []OutgoingMessage {
	var found []OutgoingMessage
	for _, msg := range messages {
		if strings.Contains(msg.Text, fragment) {
			found = append(found, msg)
		}
	}
	return found
}

func TestBotRedeliveredExpenseAndOpenRecord(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	update := textUpdate(777, 777, "/add мойка 900 <b>мойка & воск</b>")
	update.Message.ID = 51
	svc.HandleUpdate(ctx, update)
	svc.HandleUpdate(ctx, update)
	items, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 {
		t.Fatalf("expected one expense after redelivery, got %+v, %v", items, err)
	}
	card := messenger.lastMessage()
	if !card.HTML || !strings.Contains(card.Text, "&lt;b&gt;") || !strings.Contains(card.Text, "&amp;") {
		t.Fatalf("unsafe or unformatted confirmation: %+v", card)
	}
	wantLink := fmt.Sprintf("https://garage.example/?car=%d&expense=%d&tab=journal", db.scope.CarID, items[0].ID)
	if button := card.Buttons[0][0]; button.Text != "Открыть запись" || button.WebAppURL != wantLink {
		t.Fatalf("expected a link to this expense, got %+v", button)
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Отменить запись")))
	svc.HandleUpdate(ctx, update)
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 0 {
		t.Fatalf("redelivery must not restore a deleted expense, got %+v, %v", items, err)
	}

	for _, id := range []int{52, 53} {
		repeat := textUpdate(777, 777, "мойка 900")
		repeat.Message.ID = id
		svc.HandleUpdate(ctx, repeat)
	}
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 2 {
		t.Fatalf("two distinct messages must create two expenses, got %+v, %v", items, err)
	}
}

func TestTelegramDraftReceiptSourceAndTank(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		source  domain.EntrySource
		receipt bool
		want    domain.EntrySource
	}{
		{domain.QR, true, domain.QR},
		{domain.QR, false, domain.QR},
		{domain.Voice, true, domain.Photo},
		{domain.Voice, false, domain.Voice},
	} {
		draft := ParsedExpense{Category: domain.Fuel, Amount: 300000, Source: tc.source, LitersML: new(int64(40000))}
		e, err := telegramExpenseDraft("2026-12-11", draft, tc.receipt).Prepare()
		if err != nil || e.Source != tc.want || e.Date != "2026-12-11" {
			t.Fatalf("draft %+v: %+v, %v", tc, e, err)
		}
		if tc.source == domain.QR && (e.IsFullTank || e.TankStatus != domain.TankUnknown) {
			t.Fatalf("QR without full-tank confirmation: %+v", e)
		}
	}
}

func TestBotReceiptRedeliveryAndStaleButtons(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	messenger.files["receipt"] = []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")
	first := textUpdate(777, 777, "")
	first.Message.ID = 61
	first.Message.Document = &models.Document{FileID: "receipt", FileName: "receipt.pdf"}
	first.Message.Caption = "900"
	svc.HandleUpdate(ctx, first)
	oldCard := messenger.lastMessage()
	svc.HandleUpdate(ctx, first)
	if len(messenger.sent) != 1 {
		t.Fatalf("redelivered file reopened the draft: %+v", messenger.sent)
	}

	newReceipt := textUpdate(777, 777, "")
	newReceipt.Message.ID = 62
	newReceipt.Message.Document = first.Message.Document
	svc.HandleUpdate(ctx, newReceipt)
	if !strings.Contains(messenger.lastMessage().Text, "Напишите сумму и категорию") {
		t.Fatalf("new receipt inherited the old amount: %+v", messenger.lastMessage())
	}
	amount := textUpdate(777, 777, "1200")
	amount.Message.ID = 63
	svc.HandleUpdate(ctx, amount)
	newCard := messenger.lastMessage()
	staleCategory := callbackForText(oldCard, "Мойка")
	staleCancel := callbackForText(oldCard, "Отмена")
	if staleCategory == "" || staleCancel == "" {
		t.Fatalf("expected actions on the first receipt, got %+v", oldCard)
	}
	for _, stale := range []string{staleCategory, staleCancel} {
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, stale))
		if last := messenger.callbacks[len(messenger.callbacks)-1]; !strings.Contains(last, "Черновик закрыт") {
			t.Fatalf("expected a stale draft acknowledgment, got %q", last)
		}
	}
	save := callbackUpdate(777, 777, callbackForText(newCard, "Мойка"))
	save.CallbackQuery.Message.Message.ID = 2
	svc.HandleUpdate(ctx, save)
	svc.HandleUpdate(ctx, save)
	svc.HandleUpdate(ctx, newReceipt)
	items, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 || items[0].Amount != 120000 || items[0].AttachmentCount != 1 {
		t.Fatalf("expected one new receipt and one expense, got %+v, %v", items, err)
	}
	if len(messenger.edited) != 2 || messenger.edited[0] != 2 || messenger.edited[1] != 2 {
		t.Fatalf("expected to edit the active receipt card, got %v", messenger.edited)
	}
}

func TestBotReceiptRetriesAfterAttachmentFailure(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	messenger.files["receipt"] = []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n")
	storetest.InstallAbortTrigger(t, db.account, "reject_receipt", "BEFORE INSERT", "attachments", "", "test attachment failure")
	update := textUpdate(777, 777, "")
	update.Message.ID = 71
	update.Message.Document = &models.Document{FileID: "receipt", FileName: "receipt.pdf"}
	update.Message.Caption = "мойка 900"
	svc.HandleUpdate(ctx, update)
	items, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 0 {
		t.Fatalf("could not attach the file but the expense survived: %+v, %v", items, err)
	}
	storetest.DropTrigger(t, db.account, "reject_receipt", "attachments")
	svc.HandleUpdate(ctx, update)
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 || items[0].AttachmentCount != 1 {
		t.Fatalf("retry did not save the expense and receipt together: %+v, %v", items, err)
	}
}

func TestBotPhotoNewExpenseAndAttachExisting(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, uploadDir := setupBotTest(t)

	var jpegFile bytes.Buffer
	if err := jpeg.Encode(&jpegFile, image.NewGray(image.Rect(0, 0, 800, 600)), nil); err != nil {
		t.Fatal(err)
	}
	jpegBytes := jpegFile.Bytes()
	pdfBytes := append([]byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\n"), bytes.Repeat([]byte(" "), 64)...)
	msg.files["photo-1"] = jpegBytes
	msg.fileNames["photo-1"] = "check1.jpg"
	msg.files["pdf-1"] = pdfBytes
	msg.fileNames["pdf-1"] = "order.pdf"

	// Flow A: Send photo with no caption -> bot asks for amount or existing record -> user replies "сервис 4500".
	svc.HandleUpdate(ctx, &models.Update{
		Message: &models.Message{
			From:  &models.User{ID: 777},
			Chat:  models.Chat{ID: 777, Type: models.ChatTypePrivate},
			Photo: []models.PhotoSize{{FileID: "photo-1", Width: 800, Height: 600}},
		},
	})
	if !strings.Contains(msg.lastMessage().Text, "Напишите сумму") {
		t.Fatalf("expected photo prompt, got %q", msg.lastMessage().Text)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "сервис 4500 замена свечей"))
	if !strings.Contains(msg.lastMessage().Text, "Чек прикреплён") {
		t.Fatalf("expected photo attached confirmation, got %q", msg.lastMessage().Text)
	}
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Source != domain.Photo || expenses[0].AttachmentCount != 1 {
		t.Fatalf("expenses after photo flow = %+v, err = %v", expenses, err)
	}
	atts, err := db.AttachmentsForExpense(ctx, expenses[0].ID)
	if err != nil || len(atts) != 1 {
		t.Fatalf("attachments = %+v, err = %v", atts, err)
	}
	savedData, err := os.ReadFile(filepath.Join(uploadDir, filepath.FromSlash(atts[0].FilePath)))
	if err != nil || len(savedData) != int(atts[0].SizeBytes) {
		t.Fatalf("saved attachment bytes mismatch, err = %v", err)
	}

	// Flow B: Send PDF document -> attach to an existing service log via callback button.
	logRes, _, err := db.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind:      domain.LogRepair,
		Title:     "Замена тормозных колодок",
		WorkInput: domain.WorkInput{DoneDate: "2026-12-10"},
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	svc.HandleUpdate(ctx, &models.Update{
		Message: &models.Message{
			From:     &models.User{ID: 777},
			Chat:     models.Chat{ID: 777, Type: models.ChatTypePrivate},
			Document: &models.Document{FileID: "pdf-1", FileName: "order.pdf"},
		},
	})
	// Ensure existing service log button is offered.
	button := callbackForText(msg.lastMessage(), "Замена тормозных колодок · 10 декабря 2026")
	if button == "" {
		t.Fatalf("expected service log attach button in %+v", msg.lastMessage().Buttons)
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
	if !strings.Contains(msg.lastMessage().Text, "Файл прикреплён к работе") {
		t.Fatalf("unexpected attach-to-log reply: %q", msg.lastMessage().Text)
	}
	logAtts, err := db.AttachmentsForServiceLog(ctx, logRes.Log.ID)
	if err != nil || len(logAtts) != 1 || logAtts[0].ContentType != "application/pdf" {
		t.Fatalf("service log attachments = %+v, err = %v", logAtts, err)
	}
}

type receiptRecognizerFunc func(context.Context, []byte) (receipts.Draft, error)

func (f receiptRecognizerFunc) Recognize(ctx context.Context, data []byte) (receipts.Draft, error) {
	return f(ctx, data)
}

func TestBotRecognizedPhotoRequiresConfirmation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	photo := albumJPEG(0)
	msg.files["receipt"] = photo
	amount, date := domain.Kopecks(123345), "2026-12-07"
	recognitions := 0
	svc.receipts = receiptRecognizerFunc(func(_ context.Context, image []byte) (receipts.Draft, error) {
		recognitions++
		if !bytes.Equal(image, photo) {
			t.Fatalf("wrong image sent to recognition: %x", image)
		}
		return receipts.Draft{AmountKopecks: &amount, Date: &date}, nil
	})
	update := textUpdate(777, 777, "")
	update.Message.ID = 81
	update.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
	svc.HandleUpdate(ctx, update)
	svc.HandleUpdate(ctx, update)
	preview := msg.lastMessage()
	if recognitions != 1 || !strings.Contains(preview.Text, "<b>1 233,45 ₽</b>") || !strings.Contains(preview.Text, "7 декабря 2026") {
		t.Fatalf("wrong photo preview: %q", preview.Text)
	}
	items, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 0 || callbackForText(preview, "Сохранить") != "" {
		t.Fatalf("photo saved or offered save before category: %+v, %v", items, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка 1230 2026-12-08"))
	save := callbackForText(msg.lastMessage(), "Сохранить")
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 0 || save == "" {
		t.Fatalf("edit saved unexpectedly or lacks confirmation: %+v, %v", items, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 || items[0].Amount != 123000 || items[0].Date != "2026-12-08" ||
		items[0].Category != domain.Wash || items[0].Source != domain.Photo || items[0].AttachmentCount != 1 {
		t.Fatalf("confirmed photo expense = %+v, %v", items, err)
	}

	update.Message.ID = 82
	svc.HandleUpdate(ctx, update)
	attach := callbackForText(msg.lastMessage(), "Мойка · 1 230 ₽ · 8 декабря 2026")
	if attach == "" {
		t.Fatalf("existing expense missing from photo preview: %+v", msg.lastMessage().Buttons)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, attach))
	items, err = db.Expenses(ctx, "2026-12")
	if err != nil || len(items) != 1 || items[0].AttachmentCount != 2 {
		t.Fatalf("attach to existing expense = %+v, %v", items, err)
	}
}

func TestApplyTemplateEdit(t *testing.T) {
	t.Parallel()
	tplID := int64(7)
	origLiters := int64(42000)
	base := ParsedExpense{
		Category:     domain.Fuel,
		Amount:       320000,
		LitersML:     &origLiters,
		Date:         "2026-12-11",
		Comment:      "Лукойл АИ-95",
		TemplateID:   &tplID,
		TemplateName: "АЗС Лукойл 95",
	}

	edited := ApplyTemplateEdit(base, ParseQuickExpense("3450, 44 л, 85100 км", "2026-12-11"))
	if edited.Amount != 345000 || edited.LitersML == nil || *edited.LitersML != 44000 ||
		edited.OdometerKm == nil || *edited.OdometerKm != 85100 ||
		edited.Date != "2026-12-11" || edited.Comment != "Лукойл АИ-95" ||
		edited.TemplateID == nil || *edited.TemplateID != 7 || edited.TemplateName != "АЗС Лукойл 95" {
		t.Fatalf("unexpected edited template draft: %+v", edited)
	}

	editedDate := ApplyTemplateEdit(edited, ParseQuickExpense("вчера", "2026-12-11"))
	if editedDate.Date != "2026-12-10" || editedDate.Amount != 345000 || editedDate.Comment != "Лукойл АИ-95" {
		t.Fatalf("unexpected date-edited template draft: %+v", editedDate)
	}

	editedComment := ApplyTemplateEdit(editedDate, ParseQuickExpense("Газпромнефть МКАД", "2026-12-11"))
	if editedComment.Comment != "Газпромнефть МКАД" || editedComment.Amount != 345000 {
		t.Fatalf("unexpected comment-edited template draft: %+v", editedComment)
	}
}

func callbackWithAction(msg OutgoingMessage, action string) string {
	for _, row := range msg.Buttons {
		for _, btn := range row {
			if strings.HasSuffix(btn.CallbackData, ":"+action) {
				return btn.CallbackData
			}
		}
	}
	return ""
}

func pickTemplate(t *testing.T, svc *Service, msg *fakeMessenger, id int64) {
	t.Helper()
	svc.HandleUpdate(t.Context(), textUpdate(777, 777, "/templates"))
	callback := callbackWithAction(msg.lastMessage(), fmt.Sprintf("tpl:pick:%d", id))
	if callback == "" {
		t.Fatalf("template %d missing from %+v", id, msg.lastMessage())
	}
	svc.HandleUpdate(t.Context(), callbackUpdate(777, 777, callback))
}

func TestBotTemplateFlowPreviewEditSaveAndUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	if !strings.Contains(msg.lastMessage().Text, "<b>🚘 Чек-ин</b>") || callbackForText(msg.lastMessage(), "Шаблоны") != "" {
		t.Fatalf("expected /start to hide empty templates, got %+v", msg.lastMessage())
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/templates"))
	if !strings.Contains(msg.lastMessage().Text, "пока нет") {
		t.Fatalf("expected empty templates notice, got %q", msg.lastMessage().Text)
	}

	fuelAmt := domain.Kopecks(320000)
	fuelLiters := int64(42000)
	fuelTpl, _, err := db.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "АЗС Лукойл 95", Category: domain.Fuel, Amount: &fuelAmt, LitersML: &fuelLiters, Comment: "Лукойл АИ-95",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	washTpl, _, err := db.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Мойка у дома", Category: domain.Wash, Comment: "Комплекс",
	}, "")
	if err != nil {
		t.Fatal(err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Шаблоны")))
	if callbackWithAction(msg.lastMessage(), fmt.Sprintf("tpl:pick:%d", fuelTpl.ID)) == "" {
		t.Fatalf("expected templates from /start, got %+v", msg.lastMessage())
	}

	for _, cmd := range []string{"/templates", "/t", "Шаблоны", "пресеты"} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, cmd))
		if callbackWithAction(msg.lastMessage(), fmt.Sprintf("tpl:pick:%d", fuelTpl.ID)) == "" ||
			callbackWithAction(msg.lastMessage(), fmt.Sprintf("tpl:pick:%d", washTpl.ID)) == "" {
			t.Fatalf("command %q did not list template buttons: %+v", cmd, msg.lastMessage().Buttons)
		}
	}

	pickTemplate(t, svc, msg, fuelTpl.ID)
	preview := msg.lastMessage()
	oldSave := callbackForText(preview, "Сохранить")
	oldCancel := callbackForText(preview, "Отмена")
	if !strings.Contains(preview.Text, "АЗС Лукойл 95") || !strings.Contains(preview.Text, "3 200 ₽") ||
		oldSave == "" || callbackForText(preview, "Изменить") == "" || oldCancel == "" {
		t.Fatalf("unexpected template preview: %+v", preview)
	}
	if exps, _ := db.Expenses(ctx, "2026-12"); len(exps) != 0 {
		t.Fatalf("picking template must not auto-save expense, got %d", len(exps))
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "3450, 44 л, 85100 км"))
	preview = msg.lastMessage()
	if !strings.Contains(preview.Text, "3 450 ₽") || !strings.Contains(preview.Text, "44 л") ||
		!strings.Contains(preview.Text, "85\u202f100 км") || !strings.Contains(preview.Text, "Лукойл АИ-95") {
		t.Fatalf("unexpected edited preview: %q", preview.Text)
	}
	for _, oldAction := range []string{oldSave, oldCancel} {
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, oldAction))
		if !strings.Contains(msg.callbacks[len(msg.callbacks)-1], "устарел") {
			t.Fatalf("old button must report a stale preview: %v", msg.callbacks)
		}
	}
	if exps, _ := db.Expenses(ctx, "2026-12"); len(exps) != 0 {
		t.Fatalf("editing template preview must not auto-save expense, got %d", len(exps))
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(preview, "Изменить")))
	serviceButton := callbackForText(msg.lastMessage(), "Сервис")
	if serviceButton == "" {
		t.Fatalf("expected category buttons, got %+v", msg.lastMessage().Buttons)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, serviceButton))
	if !strings.Contains(msg.lastMessage().Text, "Сервис ·") || callbackForText(msg.lastMessage(), "Сохранить") == "" {
		t.Fatalf("expected updated preview after category change, got %+v", msg.lastMessage())
	}
	if exps, _ := db.Expenses(ctx, "2026-12"); len(exps) != 0 {
		t.Fatalf("changing category in confirm_template must not auto-save, got %d", len(exps))
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Изменить")))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Топливо")))

	saveButton := callbackForText(msg.lastMessage(), "Сохранить")
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, saveButton))
	savedMsg := msg.lastMessage()
	if !strings.Contains(savedMsg.Text, "<b>3 450 ₽</b>") {
		t.Fatalf("unexpected saved message: %q", savedMsg.Text)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, saveButton))
	exps, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(exps) != 1 || exps[0].Amount != 345000 || *exps[0].LitersML != 44000 || *exps[0].OdometerKm != 85100 || exps[0].Comment != "Лукойл АИ-95" {
		t.Fatalf("saved expense mismatch: %+v, err=%v", exps, err)
	}
	updatedFuelTpl, err := db.TemplateByID(ctx, fuelTpl.ID)
	if err != nil || updatedFuelTpl.UseCount != 1 || updatedFuelTpl.LastUsedAt == nil {
		t.Fatalf("expected fuel template useCount=1, got %+v, err=%v", updatedFuelTpl, err)
	}
	st, err := db.account.TelegramState(ctx, 777)
	if err != nil || st.Mode != domain.ChatModeIdle {
		t.Fatalf("expected state reset to idle after save, got %+v, err=%v", st, err)
	}

	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(savedMsg, "Отменить запись")))
	if exps, _ := db.Expenses(ctx, "2026-12"); len(exps) != 0 {
		t.Fatalf("expected 0 expenses after undo, got %d", len(exps))
	}

	pickTemplate(t, svc, msg, washTpl.ID)
	if !strings.Contains(msg.lastMessage().Text, "не указана") || callbackForText(msg.lastMessage(), "Сохранить") != "" {
		t.Fatalf("expected no-amount preview without save button, got %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	if !strings.Contains(msg.lastMessage().Text, "укажите сумму") {
		t.Fatalf("expected prompt for amount on text confirm without amount, got %q", msg.lastMessage().Text)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "950"))
	if !strings.Contains(msg.lastMessage().Text, "950 ₽") || callbackForText(msg.lastMessage(), "Сохранить") == "" {
		t.Fatalf("expected preview with amount and save button, got %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, saveButton))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	if !strings.Contains(msg.lastMessage().Text, "<b>950 ₽</b> · Мойка") {
		t.Fatalf("expected wash expense saved via text confirmation, got %q", msg.lastMessage().Text)
	}
	updatedWashTpl, err := db.TemplateByID(ctx, washTpl.ID)
	if err != nil || updatedWashTpl.UseCount != 1 {
		t.Fatalf("expected wash template useCount=1, got %+v, err=%v", updatedWashTpl, err)
	}

	pickTemplate(t, svc, msg, fuelTpl.ID)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "отмена"))
	if !strings.Contains(msg.lastMessage().Text, "Черновик закрыт") {
		t.Fatalf("expected cancel confirmation, got %q", msg.lastMessage().Text)
	}
	st, _ = db.account.TelegramState(ctx, 777)
	if st.Mode != domain.ChatModeIdle {
		t.Fatalf("expected idle after 'отмена', got %+v", st)
	}

	pickTemplate(t, svc, msg, fuelTpl.ID)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
	st, _ = db.account.TelegramState(ctx, 777)
	if st.Mode != domain.ChatModeIdle {
		t.Fatalf("expected idle after '/cancel', got %+v", st)
	}
}

func callbackForText(msg OutgoingMessage, text string) string {
	for _, row := range msg.Buttons {
		for _, button := range row {
			if button.Text == text {
				return button.CallbackData
			}
		}
	}
	return ""
}

func TestBotTemplateKeepsReceiptUntilConfirmation(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		photoFirst bool
		caption    string
	}{
		{name: "receipt first", photoFirst: true, caption: "1850"},
		{name: "template first", caption: "бензин 1850"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, uploadDir := setupBotTest(t)
			amount := domain.Kopecks(180000)
			tpl, _, err := db.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
				Name: "АЗС", Category: domain.Fuel, Amount: &amount, Comment: "АИ-95",
			}, "")
			if err != nil {
				t.Fatal(err)
			}
			msg.files["receipt"] = albumJPEG(0)
			photo := textUpdate(777, 777, "")
			photo.Message.Photo = []models.PhotoSize{{FileID: "receipt"}}
			photo.Message.Caption = tc.caption
			if tc.photoFirst {
				svc.HandleUpdate(ctx, photo)
				pickTemplate(t, svc, msg, tpl.ID)
			} else {
				pickTemplate(t, svc, msg, tpl.ID)
				svc.SetIntake(intake.NewEngine(transcript("Итого 1850 руб."), nil, nil))
				svc.HandleUpdate(ctx, photo)
			}
			preview := msg.lastMessage()
			if !strings.Contains(preview.Text, "1 850 ₽") || !strings.Contains(preview.Text, "Чек прикрепится") {
				t.Fatalf("preview must keep the amount and the receipt: %q", preview.Text)
			}
			if exps, err := db.Expenses(ctx, "2026-12"); err != nil || len(exps) != 0 {
				t.Fatalf("expected no expenses before confirmation, got %+v, err=%v", exps, err)
			}
			svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(preview, "Сохранить")))
			exps, err := db.Expenses(ctx, "2026-12")
			if err != nil || len(exps) != 1 || exps[0].AttachmentCount != 1 || exps[0].Amount != 185000 {
				t.Fatalf("expected one expense with the receipt, got %+v, err=%v", exps, err)
			}
			files, err := os.ReadDir(filepath.Join(uploadDir, "users", fmt.Sprint(db.scope.UserID), "cars", fmt.Sprint(db.scope.CarID), "attachments"))
			if err != nil || len(files) != 1 {
				t.Fatalf("expected the saved receipt file, got %+v, err=%v", files, err)
			}
		})
	}
}

func TestParseOdometerReading(t *testing.T) {
	t.Parallel()
	valid := []struct {
		raw  string
		want int64
	}{
		{raw: "84720", want: 84720},
		{raw: "1", want: 1},
		{raw: "9999999", want: 9999999},
		{raw: "84 720", want: 84720},
		{raw: "84\u00a0720", want: 84720},
		{raw: "84\u202f720", want: 84720},
		{raw: "84\u2009720", want: 84720},
		{raw: "1 234 567", want: 1234567},
		{raw: "1\u202f234\u00a0567", want: 1234567},
		{raw: "84 720 км", want: 84720},
		{raw: "84720км", want: 84720},
		{raw: "84\u202f720\u202fКМ", want: 84720},
		{raw: "  84 720 Км  ", want: 84720},
	}
	for _, tc := range valid {
		got, ok := ParseOdometerReading(tc.raw)
		if !ok || got != tc.want {
			t.Errorf("ParseOdometerReading(%q) = (%d, %v), want (%d, true)", tc.raw, got, ok, tc.want)
		}
	}

	invalid := []string{
		"",
		"   ",
		"0",
		"000",
		"0 500",
		"084720",
		"-84720",
		"+84720",
		"84.5",
		"84,720",
		"84 72",
		"84 7200",
		"1234 567",
		"84  720",
		"84\n720",
		"84\t720",
		"10000000",
		"10 000 000",
		"9999999999999999999999",
		"abc",
		"км",
		"84 720 руб",
		"84 720 км лишнее",
	}
	for _, raw := range invalid {
		if got, ok := ParseOdometerReading(raw); ok {
			t.Errorf("ParseOdometerReading(%q) = (%d, true), want invalid", raw, got)
		}
	}
}

func TestBotOdometerReadingRefreshesMaintenanceAndDedupes(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	// Seed an initial reading and mileage-based maintenance items.
	if _, _, err := db.CreateReading(ctx, 80000, "2026-12-01"); err != nil {
		t.Fatal(err)
	}
	int64Ptr := func(v int64) *int64 { return &v }
	oilItem := domain.NewMaintenance(domain.MaintenanceService)
	oilItem.Title = "Замена масла"
	oilItem.DueOdometerKm = int64Ptr(84500)
	oilItem, err := db.CreateMaintenance(ctx, oilItem, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	plugsItem := domain.NewMaintenance(domain.MaintenanceService)
	plugsItem.Title = "Замена свечей"
	plugsItem.DueOdometerKm = int64Ptr(85000)
	plugsItem, err = db.CreateMaintenance(ctx, plugsItem, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	beltItem := domain.NewMaintenance(domain.MaintenanceService)
	beltItem.Title = "Ремень ГРМ"
	beltItem.DueOdometerKm = int64Ptr(95000)
	beltItem, err = db.CreateMaintenance(ctx, beltItem, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	if oilItem.Status != domain.MaintenanceOK || plugsItem.Status != domain.MaintenanceOK || beltItem.Status != domain.MaintenanceOK {
		t.Fatalf("expected all maintenance items ok initially, got %s, %s, %s", oilItem.Status, plugsItem.Status, beltItem.Status)
	}

	// An update with mismatched sender and chat IDs is ignored.
	svc.HandleUpdate(ctx, textUpdate(999, 777, "пробег 84 720"))
	svc.HandleUpdate(ctx, textUpdate(777, -100123456, "пробег 84 720"))
	if len(msg.sent) != 0 {
		t.Fatalf("expected unauthorized odometer messages to be ignored, got %+v", msg.sent)
	}
	if readings, err := db.Readings(ctx); err != nil || len(readings) != 1 {
		t.Fatalf("expected only seed reading, got %+v, err=%v", readings, err)
	}

	// Sample owner input: "пробег 84 720" records manual reading, confirms, and refreshes maintenance.
	sample := textUpdate(777, 777, "пробег 84 720")
	sample.Message.ID = 91
	svc.HandleUpdate(ctx, sample)

	card := msg.lastMessage()
	if !card.HTML ||
		!strings.Contains(card.Text, "<b>Пробег записан</b>") ||
		!strings.Contains(card.Text, "<b>84\u202f720 км</b>") ||
		!strings.Contains(card.Text, "11 декабря 2026") {
		t.Fatalf("unexpected odometer confirmation: %+v", card)
	}
	if len(card.Buttons) != 1 || len(card.Buttons[0]) != 1 || card.Buttons[0][0].WebAppURL != fmt.Sprintf("https://garage.example/?car=%d&tab=maintenance", db.scope.CarID) {
		t.Fatalf("expected maintenance link button, got %+v", card.Buttons)
	}

	readings, err := db.Readings(ctx)
	if err != nil || len(readings) != 2 {
		t.Fatalf("expected 2 readings, got %+v, err=%v", readings, err)
	}
	if readings[0].OdometerKm != 84720 || readings[0].RecordedDate != "2026-12-11" || readings[0].Source != "manual" {
		t.Fatalf("unexpected saved reading: %+v", readings[0])
	}
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 0 {
		t.Fatalf("odometer command must not create expenses, got %+v, err=%v", expenses, err)
	}

	car, items, err := db.Maintenance(ctx, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}
	if car.OdometerKm != 84720 || car.OdometerUpdatedAt == nil || *car.OdometerUpdatedAt != "2026-12-11" {
		t.Fatalf("car odometer not reconciled: %+v", car)
	}
	byID := make(map[int64]domain.MaintenanceItem, len(items))
	for _, item := range items {
		byID[item.ID] = item
	}
	if got := byID[oilItem.ID]; got.Status != domain.MaintenanceOverdue || got.KmRemaining == nil || *got.KmRemaining != -220 {
		t.Fatalf("oil item not recalculated to overdue: %+v", got)
	}
	if got := byID[plugsItem.ID]; got.Status != domain.MaintenanceDueSoon || got.KmRemaining == nil || *got.KmRemaining != 280 {
		t.Fatalf("plugs item not recalculated to due_soon: %+v", got)
	}
	if got := byID[beltItem.ID]; got.Status != domain.MaintenanceOK || got.KmRemaining == nil || *got.KmRemaining != 10280 {
		t.Fatalf("belt item unexpectedly changed: %+v", got)
	}

	// Duplicate delivery of the same Telegram message ID is ignored and transactionally deduped.
	sentBeforeDup := len(msg.sent)
	svc.HandleUpdate(ctx, sample)
	if len(msg.sent) != sentBeforeDup {
		t.Fatalf("duplicate delivery should not send another reply, got %+v", msg.sent[sentBeforeDup:])
	}
	if readings, err := db.Readings(ctx); err != nil || len(readings) != 2 {
		t.Fatalf("duplicate delivery must not create duplicate reading, got %+v, err=%v", readings, err)
	}
	if _, _, err := db.SaveTelegramReading(ctx, 777, 91, 84720, "2026-12-11"); !errors.Is(err, store.ErrTelegramMessageProcessed) {
		t.Fatalf("expected ErrTelegramMessageProcessed on duplicate SaveTelegramReading, got %v", err)
	}

	// Retry succeeds after a transient DB error rolls back the processed-message marker.
	storetest.InstallAbortTrigger(t, db.account, "reject_reading", "BEFORE INSERT", "odometer_readings", "", "test reading failure")
	unicodeMsg := textUpdate(777, 777, "Пробег\u00a085\u202f100\u202fкм")
	unicodeMsg.Message.ID = 92
	svc.HandleUpdate(ctx, unicodeMsg)
	if readings, err := db.Readings(ctx); err != nil || len(readings) != 2 {
		t.Fatalf("failed reading insert should roll back cleanly, got %+v, err=%v", readings, err)
	}
	storetest.DropTrigger(t, db.account, "reject_reading", "odometer_readings")
	svc.HandleUpdate(ctx, unicodeMsg)
	if !strings.Contains(msg.lastMessage().Text, "<b>85\u202f100 км</b>") {
		t.Fatalf("expected retry confirmation for 85 100, got %+v", msg.lastMessage())
	}
	car, items, err = db.Maintenance(ctx, "2026-12-11")
	if err != nil || car.OdometerKm != 85100 {
		t.Fatalf("expected car odometer 85100 after retry, got %+v, err=%v", car, err)
	}
	for _, item := range items {
		if item.ID == plugsItem.ID && (item.Status != domain.MaintenanceOverdue || item.KmRemaining == nil || *item.KmRemaining != -100) {
			t.Fatalf("plugs item should now be overdue (-100 km), got %+v", item)
		}
	}

	// Lower reading on the same day records the reading and shows the reconciled car odometer.
	lowerMsg := textUpdate(777, 777, "пробег 84900")
	lowerMsg.Message.ID = 93
	svc.HandleUpdate(ctx, lowerMsg)
	if !strings.Contains(msg.lastMessage().Text, "<b>84\u202f900 км</b>") ||
		!strings.Contains(msg.lastMessage().Text, "Текущий пробег: 85\u202f100 км") {
		t.Fatalf("expected reconciled odometer note in confirmation, got %+v", msg.lastMessage())
	}

	// Malformed odometer inputs return usage without saving readings or expenses.
	readingsBeforeMalformed, _ := db.Readings(ctx)
	for i, bad := range []string{"пробег", "пробег abc", "пробег 0", "пробег -500", "пробег 84 72", "пробег 10000000", "пробег 84 720 руб"} {
		upd := textUpdate(777, 777, bad)
		upd.Message.ID = 100 + i
		svc.HandleUpdate(ctx, upd)
		reply := msg.lastMessage()
		if !reply.HTML || !strings.Contains(reply.Text, "<code>пробег 84 720</code>") {
			t.Fatalf("malformed input %q did not return usage, got %+v", bad, reply)
		}
	}
	if readingsAfter, err := db.Readings(ctx); err != nil || len(readingsAfter) != len(readingsBeforeMalformed) {
		t.Fatalf("malformed inputs must not save readings: before=%d after=%d err=%v", len(readingsBeforeMalformed), len(readingsAfter), err)
	}
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 0 {
		t.Fatalf("malformed odometer inputs must not create expenses, got %+v, err=%v", expenses, err)
	}

	// /help includes the odometer entry.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	if !strings.Contains(msg.lastMessage().Text, "<code>пробег 84 720</code>") {
		t.Fatalf("expected /help to document odometer command, got %q", msg.lastMessage().Text)
	}
}

func TestBotOdometerLeavesPendingDraftIntact(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	// 1. Active expense clarification draft remains intact across valid and malformed odometer commands.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 42 л"))
	beforeState, err := db.account.TelegramState(ctx, 777)
	if err != nil || beforeState.Mode != domain.ChatModeClarifyExpense {
		t.Fatalf("expected clarify_expense draft, got %+v, err=%v", beforeState, err)
	}

	odo := textUpdate(777, 777, "пробег 84 720")
	odo.Message.ID = 201
	svc.HandleUpdate(ctx, odo)
	if !strings.Contains(msg.lastMessage().Text, "<b>84\u202f720 км</b>") {
		t.Fatalf("expected odometer confirmation, got %+v", msg.lastMessage())
	}
	badOdo := textUpdate(777, 777, "пробег abc")
	badOdo.Message.ID = 202
	svc.HandleUpdate(ctx, badOdo)
	if !strings.Contains(msg.lastMessage().Text, "<code>пробег 84 720</code>") {
		t.Fatalf("expected usage reply for malformed odometer, got %+v", msg.lastMessage())
	}

	afterState, err := db.account.TelegramState(ctx, 777)
	if err != nil || afterState.Mode != beforeState.Mode || afterState.DraftJSON != beforeState.DraftJSON {
		t.Fatalf("odometer command altered pending clarify draft: before=%+v after=%+v err=%v", beforeState, afterState, err)
	}

	// Completing the original pending draft still works.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "3150"))
	if !strings.Contains(msg.lastMessage().Text, "<b>3 150 ₽</b>") {
		t.Fatalf("expected original pending draft to complete, got %+v", msg.lastMessage())
	}

	// 2. Active template preview draft also remains intact when recording odometer.
	amount := domain.Kopecks(95000)
	tpl, _, err := db.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Мойка у дома", Category: domain.Wash, Amount: &amount, Comment: "Комплекс",
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	pickTemplate(t, svc, msg, tpl.ID)
	tplStateBefore, err := db.account.TelegramState(ctx, 777)
	if err != nil || tplStateBefore.Mode != domain.ChatModeConfirmTemplate {
		t.Fatalf("expected confirm_template draft, got %+v, err=%v", tplStateBefore, err)
	}

	odo2 := textUpdate(777, 777, "пробег 84\u202f800 км")
	odo2.Message.ID = 203
	svc.HandleUpdate(ctx, odo2)
	if !strings.Contains(msg.lastMessage().Text, "<b>84\u202f800 км</b>") {
		t.Fatalf("expected odometer confirmation during template preview, got %+v", msg.lastMessage())
	}
	tplStateAfter, err := db.account.TelegramState(ctx, 777)
	if err != nil || tplStateAfter.Mode != tplStateBefore.Mode || tplStateAfter.DraftJSON != tplStateBefore.DraftJSON {
		t.Fatalf("odometer command altered template preview draft: before=%+v after=%+v err=%v", tplStateBefore, tplStateAfter, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "да"))
	if !strings.Contains(msg.lastMessage().Text, "<b>950 ₽</b> · Мойка") {
		t.Fatalf("expected template draft to confirm after odometer command, got %+v", msg.lastMessage())
	}
}

func TestBotPhotoQRWithRealScannerWithoutOCR(t *testing.T) {
	t.Parallel()
	qrPNG, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", "qr_receipt.png"))
	if err != nil {
		t.Fatal(err)
	}
	qrJPEG, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", "qr_receipt.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	plainPNG, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", "receipt.png"))
	if err != nil {
		t.Fatal(err)
	}

	t.Run("QR photo requires confirmation, is idempotent, and persists source qr with attachment", func(t *testing.T) {
		t.Parallel()
		ctx := t.Context()
		svc, db, msg, uploadDir := setupBotTest(t)
		svc.SetIntake(intake.NewEngine(nil, nil, nil))
		svc.receipts = receipts.NewScanner(nil)
		msg.files["qr-photo"] = qrJPEG

		update := textUpdate(777, 777, "")
		update.Message.ID = 301
		update.Message.Photo = []models.PhotoSize{{FileID: "qr-photo"}}
		svc.HandleUpdate(ctx, update)
		svc.HandleUpdate(ctx, update)

		preview := msg.lastMessage()
		if !strings.Contains(preview.Text, "<b>1 234,56 ₽</b>") || !strings.Contains(preview.Text, "10 декабря 2026") {
			t.Fatalf("unexpected QR photo preview: %q", preview.Text)
		}
		if callbackForText(preview, "Сохранить") != "" {
			t.Fatalf("preview must not offer save before category is selected")
		}
		if items, err := db.Expenses(ctx, "2026-12"); err != nil || len(items) != 0 {
			t.Fatalf("QR photo must not auto-save: %+v, %v", items, err)
		}

		fuel := callbackForText(preview, "Топливо")
		if fuel == "" {
			t.Fatalf("QR preview must offer categories directly: %+v", preview)
		}
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, fuel))
		if items, err := db.Expenses(ctx, "2026-12"); err != nil || len(items) != 0 {
			t.Fatalf("category selection must not auto-save: %+v, %v", items, err)
		}

		save := callbackForText(msg.lastMessage(), "Сохранить")
		if save == "" {
			t.Fatalf("expected save button after category selection: %+v", msg.lastMessage().Buttons)
		}
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, save))

		items, err := db.Expenses(ctx, "2026-12")
		if err != nil || len(items) != 1 {
			t.Fatalf("expected 1 persisted expense, got %+v, %v", items, err)
		}
		got := items[0]
		if got.Amount != 123456 || got.Date != "2026-12-10" || got.Category != domain.Fuel ||
			got.Source != domain.QR || got.AttachmentCount != 1 {
			t.Fatalf("persisted QR expense = %+v", got)
		}
		atts, err := db.AttachmentsForExpense(ctx, got.ID)
		if err != nil || len(atts) != 1 {
			t.Fatalf("attachments = %+v, %v", atts, err)
		}
		savedBytes, err := os.ReadFile(filepath.Join(uploadDir, filepath.FromSlash(atts[0].FilePath)))
		if err != nil || len(savedBytes) != int(atts[0].SizeBytes) {
			t.Fatalf("saved attachment bytes mismatch, err=%v", err)
		}
	})

	t.Run("template application preserves QR provenance", func(t *testing.T) {
		t.Parallel()
		for _, photoFirst := range []bool{true, false} {
			name := "template first"
			if photoFirst {
				name = "photo first"
			}
			t.Run(name, func(t *testing.T) {
				t.Parallel()
				ctx := t.Context()
				svc, db, msg, _ := setupBotTest(t)
				svc.receipts = receipts.NewScanner(nil)
				msg.files["qr-photo"] = qrPNG

				tplAmt := domain.Kopecks(180000)
				_, _, err := db.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
					Name: "АЗС", Category: domain.Fuel, Amount: &tplAmt, Comment: "АИ-95",
				}, "")
				if err != nil {
					t.Fatal(err)
				}
				photo := textUpdate(777, 777, "")
				photo.Message.Photo = []models.PhotoSize{{FileID: "qr-photo"}}
				pick := func() {
					svc.HandleUpdate(ctx, textUpdate(777, 777, "/templates"))
					button := callbackForText(msg.lastMessage(), "Топливо · АЗС · 1 800 ₽")
					if button == "" {
						t.Fatalf("expected template picker: %+v", msg.lastMessage())
					}
					svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
				}

				if photoFirst {
					svc.HandleUpdate(ctx, photo)
					pick()
				} else {
					pick()
					svc.HandleUpdate(ctx, photo)
				}

				preview := msg.lastMessage()
				if !strings.Contains(preview.Text, "1 234,56 ₽") || !strings.Contains(preview.Text, "10 декабря 2026") {
					t.Fatalf("expected QR amount and date in template preview: %q", preview.Text)
				}
				svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(preview, "Сохранить")))
				items, err := db.Expenses(ctx, "2026-12")
				if err != nil || len(items) != 1 || items[0].Source != domain.QR || items[0].Amount != 123456 || items[0].AttachmentCount != 1 {
					t.Fatalf("saved template+QR expense = %+v, %v", items, err)
				}
			})
		}
	})

	t.Run("caption precedence and complete-draft no-recognition path", func(t *testing.T) {
		t.Parallel()
		ctx := t.Context()
		svc, db, msg, _ := setupBotTest(t)
		svc.receipts = receipts.NewScanner(nil)
		msg.files["qr-photo"] = qrPNG

		complete := textUpdate(777, 777, "")
		complete.Message.ID = 310
		complete.Message.Caption = "мойка 900 2026-12-09"
		complete.Message.Photo = []models.PhotoSize{{FileID: "qr-photo"}}
		svc.HandleUpdate(ctx, complete)
		items, err := db.Expenses(ctx, "2026-12")
		if err != nil || len(items) != 1 || items[0].Amount != 90000 || items[0].Date != "2026-12-09" || items[0].Source != domain.Photo {
			t.Fatalf("complete-caption expense = %+v, %v", items, err)
		}

		filledByCaption := textUpdate(777, 777, "")
		filledByCaption.Message.ID = 311
		filledByCaption.Message.Caption = "2000 2026-12-08"
		filledByCaption.Message.Photo = []models.PhotoSize{{FileID: "qr-photo"}}
		svc.HandleUpdate(ctx, filledByCaption)
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Мойка")))
		items, err = db.Expenses(ctx, "2026-12")
		if err != nil || len(items) != 2 || items[1].Amount != 200000 || items[1].Date != "2026-12-08" || items[1].Source != domain.Photo {
			t.Fatalf("caption-precedence expense = %+v, %v", items, err)
		}

		partial := textUpdate(777, 777, "")
		partial.Message.ID = 312
		partial.Message.Caption = "бензин 2026-12-07"
		partial.Message.Photo = []models.PhotoSize{{FileID: "qr-photo"}}
		svc.HandleUpdate(ctx, partial)
		preview := msg.lastMessage()
		if !strings.Contains(preview.Text, "<b>1 234,56 ₽</b>") || !strings.Contains(preview.Text, "7 декабря 2026") {
			t.Fatalf("unexpected partial-caption QR preview: %q", preview.Text)
		}
		svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(preview, "Сохранить")))
		items, err = db.Expenses(ctx, "2026-12")
		if err != nil || len(items) != 3 || items[2].Amount != 123456 || items[2].Date != "2026-12-07" || items[2].Source != domain.QR {
			t.Fatalf("partial-caption QR expense = %+v, %v", items, err)
		}
	})

	t.Run("non-QR photo with absent OCR falls back to manual prompt", func(t *testing.T) {
		t.Parallel()
		ctx := t.Context()
		svc, _, msg, _ := setupBotTest(t)
		svc.receipts = receipts.NewScanner(nil)
		msg.files["plain"] = plainPNG

		plain := textUpdate(777, 777, "")
		plain.Message.ID = 320
		plain.Message.Photo = []models.PhotoSize{{FileID: "plain"}}
		svc.HandleUpdate(ctx, plain)
		if !strings.Contains(msg.lastMessage().Text, "Напишите сумму") {
			t.Fatalf("expected manual photo prompt when OCR unavailable, got %q", msg.lastMessage().Text)
		}
	})
}

func TestStartDeepLinksAndOnboardingOverviewCTA(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)

	// New account's default car starts with OnboardingPending = true, so /start prepends "Настроить машину".
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	overviewMsg := msg.lastMessage()
	if len(overviewMsg.Buttons) == 0 || len(overviewMsg.Buttons[0]) == 0 ||
		overviewMsg.Buttons[0][0].Text != "Настроить машину" ||
		!strings.Contains(overviewMsg.Buttons[0][0].WebAppURL, fmt.Sprintf("action=setup&car=%d", db.scope.CarID)) {
		t.Fatalf("expected onboarding CTA button first in overview, got %+v", overviewMsg.Buttons)
	}

	// Deep-link /start args: receipt, order, bank, setup.
	for _, tc := range []struct {
		arg      string
		wantText string
		btnText  string
		wantPart string
	}{
		{"receipt", "чек", "Открыть чек в гараже", fmt.Sprintf("action=receipt&car=%d", db.scope.CarID)},
		{"order", "заказ-наряд", "Загрузить заказ-наряд", fmt.Sprintf("action=order&car=%d", db.scope.CarID)},
		{"bank", "банк", "Открыть выписку", fmt.Sprintf("bank=1&car=%d&tab=expenses", db.scope.CarID)},
		{"setup", "Настройка", "Настроить машину", fmt.Sprintf("action=setup&car=%d", db.scope.CarID)},
	} {
		svc.HandleUpdate(ctx, textUpdate(777, 777, "/start "+tc.arg))
		got := msg.lastMessage()
		if !strings.Contains(strings.ToLower(got.Text), strings.ToLower(tc.wantText)) {
			t.Fatalf("/start %s text = %q, want substring %q", tc.arg, got.Text, tc.wantText)
		}
		if len(got.Buttons) != 1 || len(got.Buttons[0]) != 1 ||
			got.Buttons[0][0].Text != tc.btnText || !strings.Contains(got.Buttons[0][0].WebAppURL, tc.wantPart) {
			t.Fatalf("/start %s buttons = %+v, want %q containing %q", tc.arg, got.Buttons, tc.btnText, tc.wantPart)
		}
	}

	// Unknown /start payload falls back to overview card.
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start unknown_payload"))
	if !strings.Contains(msg.lastMessage().Text, "<b>🚘 Чек-ин</b>") {
		t.Fatalf("unknown /start payload did not show overview: %q", msg.lastMessage().Text)
	}

	// Once onboarding is completed, "Настроить машину" disappears from overviewCard.
	if err := db.FinishOnboarding(ctx, domain.OnboardingInput{Skip: true}, "2026-12-12", "2026-12-12"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	after := msg.lastMessage()
	for _, row := range after.Buttons {
		for _, btn := range row {
			if btn.Text == "Настроить машину" {
				t.Fatalf("onboarding CTA still present after finishing onboarding: %+v", after.Buttons)
			}
		}
	}
}

func TestStartReceiptSelectsOnlyAnAccessibleCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	car, err := db.account.CreateCar(ctx, db.scope.UserID, "Second car")
	if err != nil {
		t.Fatal(err)
	}
	other, err := db.account.EnsureUserWithDefaultCar(ctx, 888, "Other driver")
	if err != nil {
		t.Fatal(err)
	}
	otherCars, err := db.account.Cars(ctx, other.ID)
	if err != nil || len(otherCars) != 1 {
		t.Fatalf("other cars = %v, %v", otherCars, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/start"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, fmt.Sprintf("/start car_%d_receipt", car.ID)))
	prompt := msg.lastMessage()
	if !strings.Contains(prompt.Text, "Пришлите фото чека") || len(prompt.Buttons) != 1 ||
		!strings.Contains(prompt.Buttons[0][0].WebAppURL, fmt.Sprintf("action=receipt&car=%d", car.ID)) {
		t.Fatalf("wrong receipt prompt: %+v", prompt)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, fmt.Sprintf("/start car_%d_receipt", otherCars[0].ID)))
	if reply := msg.lastMessage(); !strings.Contains(reply.Text, "недоступна") || len(reply.Buttons) != 0 {
		t.Fatalf("unexpected receipt prompt for a foreign car: %+v", reply)
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.ActiveCarID != car.ID || state.UserID != db.scope.UserID {
		t.Fatalf("wrong Telegram car after receipt links: %+v, %v", state, err)
	}
}
