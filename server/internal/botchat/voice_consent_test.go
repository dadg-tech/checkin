package botchat

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func TestExternalVoiceConsentBindsOneRecordingToProvider(t *testing.T) {
	t.Parallel()
	svc, db, msg, _ := setupBotTest(t)
	svc.ai = ai.New(ai.Config{Now: svc.clock}, db.account, db.account)
	const audio = "synthetic-audio"
	const private = "PERSONAL-MARKER"
	var calls atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/v1/audio/transcriptions" ||
			r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("Cookie") != "" {
			t.Errorf("unexpected provider request")
		}
		if err := r.ParseMultipartForm(1024); err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		form := r.MultipartForm
		if len(form.Value) != 2 || r.FormValue("model") != "whisper-1" || r.FormValue("language") != "ru" || len(form.File) != 1 {
			t.Errorf("unexpected multipart fields: %+v", form.Value)
		}
		f, header, err := r.FormFile("file")
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		defer f.Close()
		contents, err := io.ReadAll(f)
		if err != nil || string(contents) != audio || header.Filename != "voice.ogg" ||
			header.Header.Get("Content-Type") != "audio/ogg" {
			t.Errorf("unexpected multipart audio: %q, %+v, %v", contents, header, err)
		}
		_, _ = w.Write([]byte(`{"text":"мойка 900"}`))
	}))
	defer provider.Close()
	remote, err := intake.NewOpenAI(intake.OpenAIConfig{
		BaseURL: provider.URL + "/v1", TranscribeModel: "whisper-1", APIKey: "test-key", HTTPClient: provider.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(transcript("КАССОВЫЙ ЧЕК\nМойка 900\nИтого 900"), nil, remote))
	msg.files[private] = []byte(audio)
	msg.fileNames[private] = private + ".ogg"
	msg.files["photo"] = []byte{0xff, 0xd8, 0xff, 0xe0}
	photo := textUpdate(777, 777, "")
	photo.Message.ID = 80
	photo.Message.Photo = []models.PhotoSize{{FileID: "photo"}}
	svc.HandleUpdate(t.Context(), photo)
	if calls.Load() != 0 {
		t.Fatal("OCR text left the server")
	}

	prompt := func(id int) (*models.Message, OutgoingMessage, int) {
		t.Helper()
		update := textUpdate(777, 777, "")
		update.Message.ID = id
		update.Message.Caption = private
		update.Message.Audio = &models.Audio{FileID: private, FileName: private, MimeType: "audio/ogg; marker=" + private}
		svc.HandleUpdate(t.Context(), update)
		reply := msg.lastMessage()
		if reply.ReplyTo != id || !strings.Contains(reply.Text, strings.TrimPrefix(provider.URL, "https://")) ||
			!strings.Contains(reply.Text, "весь аудиофайл") || strings.Contains(reply.Text, private) {
			t.Fatalf("unexpected consent prompt: %+v", reply)
		}
		return update.Message, reply, msg.nextID
	}
	tap := func(source *models.Message, reply OutgoingMessage, id int, action string, age time.Duration) {
		t.Helper()
		button := callbackForText(reply, action)
		if button == "" {
			t.Fatalf("missing button %q", action)
		}
		update := callbackUpdate(777, 777, button)
		p := update.CallbackQuery.Message.Message
		p.ID, p.Date, p.ReplyToMessage = id, int(svc.clock().Add(-age).Unix()), source
		svc.HandleUpdate(t.Context(), update)
	}

	source, reply, promptID := prompt(81)
	tap(source, reply, promptID, "Отправить аудио", 16*time.Minute)
	tap(source, reply, promptID, "Не отправлять", 0)
	tap(source, reply, promptID, "Отправить аудио", 0)
	if calls.Load() != 0 {
		t.Fatal("provider called without valid consent")
	}
	source, reply, promptID = prompt(82)
	tap(source, reply, promptID, "Отправить аудио", 0)
	tap(source, reply, promptID, "Отправить аудио", 0)
	if calls.Load() != 1 || !strings.Contains(msg.lastMessage().Text, "Мойка") {
		t.Fatalf("expected one transfer and a recognized category, transfers=%d, messages=%+v", calls.Load(), msg.sent)
	}
	host, _, err := net.SplitHostPort(provider.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	var count int
	err = db.account.DB.QueryRowContext(t.Context(), `
		SELECT COUNT(*) FROM ai_call_metrics
		WHERE feature = 'voice_transcribe' AND model = 'whisper-1' AND provider_host = ? AND status = ?`,
		host, domain.AIStatusOK).Scan(&count)
	if err != nil || count != 1 {
		t.Fatalf("external voice metrics = %d, %v", count, err)
	}
}
