package botchat

import (
	"bytes"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func TestSymptomVoiceSurvivesRestartAndStaysOutOfExpenses(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, dir := setupBotTest(t)
	svc.SetIntake(intake.NewEngine(nil, transcript("мойка 900"), nil))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 84 720"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom"))
	msg.files["noise"] = []byte("OggS\x00recording")
	audio := textUpdate(777, 777, "")
	audio.Message.ID = 10
	audio.Message.Voice = &models.Voice{FileID: "noise"}
	svc.HandleUpdate(ctx, audio)
	if !strings.Contains(msg.lastMessage().Text, "напишите") {
		t.Fatalf("missing note prompt: %+v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, audio)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/add мойка 100"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/sto"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/help"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "К черновику")))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackCarKey(db.scope.CarID)+":entry:add"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackCarKey(db.scope.CarID)+":tpl:pick:1"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 85 000"))
	if _, err := os.Stat(dir); !os.IsNotExist(err) {
		t.Fatalf("pending voice should not need a file on disk: %v", err)
	}

	restarted, err := New(db.account, dir, "https://garage.example", msg, func() time.Time { return svc.clock().AddDate(0, 0, 1) }, nil)
	if err != nil {
		t.Fatal(err)
	}
	note := textUpdate(777, 777, "Когда холодно, звон на 2–3 тыс. оборотов")
	note.Message.ID = 11
	restarted.HandleUpdate(ctx, note)
	restarted.HandleUpdate(ctx, note)
	restarted.HandleUpdate(ctx, audio)
	entries, err := db.Symptoms(ctx)
	if err != nil || len(entries) != 1 {
		t.Fatalf("expected a single saved symptom: %+v, %v, %v", entries, err, msg.lastMessage())
	}
	entry := entries[0]
	if entry.Note != note.Message.Text || entry.Date != "2026-12-11" || entry.OdometerKm == nil || *entry.OdometerKm != 84720 || entry.ContentType != "audio/ogg" {
		t.Fatalf("lost the original date, mileage, audio or note: %+v", entry)
	}
	wantDir := fmt.Sprintf("users/%d/cars/%d/symptoms", db.scope.UserID, db.scope.CarID)
	data, err := os.ReadFile(filepath.Join(dir, entry.FilePath))
	if filepath.Dir(entry.FilePath) != wantDir || err != nil || !bytes.Equal(data, msg.files["noise"]) {
		t.Fatalf("unexpected audio path or content: %q, %v", entry.FilePath, err)
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeIdle || state.DraftJSON != "{}" || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatalf("draft was lost, duplicated or treated as an expense: %+v, %v", state, err)
	}
}

func TestSymptomSummaryIncludesOnlyCurrentCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	video := textUpdate(777, 777, "")
	video.Message.VideoNote = &models.VideoNote{FileID: "video"}
	msg.files["video"] = []byte("\x00\x00\x00\x14ftypisom\x00\x00\x00\x00mp42")
	svc.HandleUpdate(ctx, video)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "пробег 12000"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "напомни завтра проверить шины"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "Стук слева"))
	entries, err := db.Symptoms(ctx)
	if err != nil || len(entries) != 1 || entries[0].OdometerKm != nil || entries[0].Note != "Стук слева" {
		t.Fatalf("video should keep its original unknown mileage and note: %+v, %v", entries, err)
	}
	msg.files["audio"] = []byte("ID3\x04recording")
	audio := textUpdate(777, 777, "")
	audio.Message.Audio = &models.Audio{FileID: "audio"}
	audio.Message.Caption = "/symptom Шум при торможении"
	svc.HandleUpdate(ctx, audio)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "симптом Запах <бензина> & дым"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "СТО"))
	card := msg.lastMessage()
	for _, marker := range []string{"data:audio/mpeg;base64,", "data:video/mp4;base64,", "Запах &lt;бензина&gt; &amp; дым"} {
		if !bytes.Contains(msg.report, []byte(marker)) {
			t.Fatalf("missing %q from report", marker)
		}
	}
	for _, part := range []string{"Стук слева", "Шум при торможении", "Запах &lt;бензина&gt; &amp; дым", "11 декабря 2026", "пробег не указан", "видео", "аудио", "Мой автомобиль"} {
		if !card.HTML || !strings.Contains(card.Text, part) {
			t.Fatalf("summary missing %q or has unescaped HTML: %+v", part, card)
		}
	}
	if len(card.Buttons) != 1 || len(card.Buttons[0]) != 1 {
		t.Fatalf("missing diary link: %+v", card)
	}
	link, err := url.Parse(card.Buttons[0][0].WebAppURL)
	if err != nil || link.Query().Get("car") != fmt.Sprint(db.scope.CarID) || link.Query().Get("tab") != "maintenance" || link.Query().Get("symptoms") != "1" {
		t.Fatalf("unexpected diary link: %v, %v", link, err)
	}
	svc.HandleUpdate(ctx, textUpdate(888, 888, "/sto"))
	if !strings.Contains(msg.lastMessage().Text, "пока нет") {
		t.Fatalf("other user saw entries: %+v", msg.lastMessage())
	}
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	if _, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, video)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(msg.lastMessage(), "Вторая")))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom Дрожит руль"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/sto"))
	if text := msg.lastMessage().Text; !strings.Contains(text, "Дрожит руль") || strings.Contains(text, "видео") || strings.Contains(text, "Стук слева") {
		t.Fatalf("switch leaked entries or pending video: %q", text)
	}
}

func TestSymptomDraftCancelInvalidMediaAndExpenseIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "мойка"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "500"))
	if len(readBotExpenses(t, db.CarStore)) != 1 {
		t.Fatal("opening diary erased the expense draft")
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "симптом"))
	audio := textUpdate(777, 777, "")
	audio.Message.Voice = &models.Voice{FileID: "bad", FileSize: domain.MaxAttachmentBytes + 1}
	audio.Message.Caption = "скрип"
	svc.HandleUpdate(ctx, audio)
	if !strings.Contains(msg.lastMessage().Text, "10 МБ") {
		t.Fatalf("no size hint: %v", msg.lastMessage())
	}
	audio.Message.Voice.FileSize = 0
	msg.files["bad"] = []byte("<html>")
	svc.HandleUpdate(ctx, audio)
	if !strings.Contains(msg.lastMessage().Text, "прочитать файл") {
		t.Fatalf("bad file accepted: %v", msg.lastMessage())
	}
	audio.Message.Caption = ""
	svc.HandleUpdate(ctx, audio)
	svc.HandleUpdate(ctx, textUpdate(777, 777, strings.Repeat("я", domain.MaxSymptomNote+1)))
	if !strings.Contains(msg.lastMessage().Text, "500") {
		t.Fatalf("no length hint: %v", msg.lastMessage())
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cancel"))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "бензин 3200"))
	if items, err := db.Symptoms(ctx); err != nil || len(items) != 0 || len(readBotExpenses(t, db.CarStore)) != 2 {
		t.Fatalf("cancellation or invalid file leaked a symptom: %+v, %v", items, err)
	}
}

func TestSymptomWriteFailureRemovesFileAndAllowsRetry(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, msg, dir := setupBotTest(t)
	msg.files["voice"] = []byte("OggS\x00recording")
	audio := textUpdate(777, 777, "")
	audio.Message.Voice = &models.Voice{FileID: "voice"}
	audio.Message.Caption = "/symptom Стук"
	audio.Message.ID = 13
	if _, err := db.DB.ExecContext(ctx, `CREATE TRIGGER fail_symptom BEFORE INSERT ON symptoms
		BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, audio)
	folder := filepath.Join(dir, "users", fmt.Sprint(db.scope.UserID), "cars", fmt.Sprint(db.scope.CarID), "symptoms")
	if files, err := os.ReadDir(folder); err != nil || len(files) != 0 {
		t.Fatalf("failed insert left an upload: %v, %v", files, err)
	}
	if _, err := db.DB.ExecContext(ctx, "DROP TRIGGER fail_symptom"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, audio)
	svc.HandleUpdate(ctx, audio)
	if files, err := os.ReadDir(folder); err != nil || len(files) != 1 {
		t.Fatalf("expected one upload after retry: %v, %v", files, err)
	}
	if items, err := db.Symptoms(ctx); err != nil || len(items) != 1 {
		t.Fatalf("expected one saved note after retry: %v, %v", items, err)
	}
}

func TestLongSymptomSummarySendsOneDocument(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)
	notes := make([]string, 10)
	for i := range notes {
		notes[i] = fmt.Sprintf("№%d %s", i, strings.Repeat("🚘", 490))
		svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom "+notes[i]))
	}
	before := len(msg.sent)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/sto"))
	if len(msg.sent)-before != 1 || len(utf16.Encode([]rune(msg.lastMessage().Text))) > 1024 {
		t.Fatalf("expected one short caption: %+v", msg.sent[before:])
	}
	for _, note := range notes {
		if bytes.Count(msg.report, []byte(note)) != 1 {
			t.Fatalf("note lost or duplicated: %q", note)
		}
	}
}

func TestSymptomSummaryVisibleLengthWithEscapedHTML(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, _, msg, _ := setupBotTest(t)
	// 250 "&" characters expand to 1,250 raw HTML bytes ("&amp;"), well over 1024 raw,
	// while the visible UTF-16 text is ~330 units and must stay inline with media caption preserved.
	note := "🔧 " + strings.Repeat("&", 250)
	msg.files["photo-esc"] = []byte{0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01}
	photo := &models.Update{Message: &models.Message{
		ID:      901,
		Chat:    models.Chat{ID: 777, Type: models.ChatTypePrivate},
		From:    &models.User{ID: 777},
		Caption: "/symptom " + note,
		Photo:   []models.PhotoSize{{FileID: "photo-esc", FileSize: 12}},
	}}
	svc.HandleUpdate(ctx, photo)
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/sto"))
	caption := msg.lastMessage()
	if !caption.HTML || !strings.Contains(caption.Text, "&amp;&amp;&amp;") {
		t.Fatalf("caption should preserve escaped note when visible length <= 1024: %+v", caption)
	}
	if strings.Contains(caption.Text, "Всего записей") {
		t.Fatalf("caption fell back to count despite short visible text: %q", caption.Text)
	}
}

func TestSymptomRecurrenceShowsWorkAndWarrantyForActiveCar(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	work, _, err := db.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogRepair, Title: "Замена колодок <перед>",
		WorkInput: domain.WorkInput{DoneDate: "2026-11-05", Amount: new(domain.Kopecks(850050))},
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	err = db.SaveWarranty(ctx, "ad5e2532-41d9-40b6-9c94-1aa8b14811a9", domain.WarrantyInput{
		ServiceLogID: &work.Log.ID, Title: "Гарантия & детали", StartDate: "2026-11-05", Months: 3,
	}, "2026-12-11")
	if err != nil {
		t.Fatal(err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom Стук колодки"))
	message := messenger.lastMessage()
	for _, want := range []string{
		"Симптом записан", "<b>Возможная повторная поломка</b>",
		"Замена колодок &lt;перед&gt;", dateLabel("2026-11-05"), "8 500,50 ₽",
		"Гарантия &amp; детали", dateLabel("2027-02-05"),
	} {
		if !message.HTML || !strings.Contains(message.Text, want) {
			t.Fatalf("expected %q in HTML reply, got %+v", want, message)
		}
	}

	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	if _, err := db.account.CreateCar(ctx, db.scope.UserID, "Вторая"); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/cars"))
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(messenger.lastMessage(), "Вторая")))
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/symptom Стук колодки"))
	second := messenger.lastMessage().Text
	if !strings.Contains(second, "Симптом записан") || !strings.Contains(second, "Вторая") ||
		strings.Contains(second, "Возможная повторная поломка") || strings.Contains(second, "Гарантия") {
		t.Fatalf("unexpected reply for second car: %s", second)
	}
}
