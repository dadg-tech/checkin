package botchat

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"github.com/go-telegram/bot/models"
)

func voiceConsentUpdate(t *testing.T, svc *Service, msg *fakeMessenger, fileID string) {
	t.Helper()
	update := textUpdate(777, 777, "")
	update.Message.ID = 91
	update.Message.Voice = &models.Voice{FileID: fileID, MimeType: "audio/ogg"}
	msg.files[fileID] = []byte("ogg-audio")
	svc.HandleUpdate(t.Context(), update)
	prompt := msg.lastMessage()
	button := callbackForText(prompt, "Отправить аудио")
	if button == "" || callbackForText(prompt, "Не отправлять") == "" {
		t.Fatalf("missing voice consent prompt: %+v", prompt)
	}
	cb := callbackUpdate(777, 777, button)
	p := cb.CallbackQuery.Message.Message
	p.ID, p.Date, p.ReplyToMessage = msg.nextID, int(svc.clock().Unix()), update.Message
	svc.HandleUpdate(t.Context(), cb)
}

func TestVoiceAIMultiFieldConfirmationCard(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	var chatCalls, transcribeCalls atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/audio/transcriptions":
			transcribeCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]string{
				"text": "Заправился на Лукойле на 3400, 52 литра, пробег 91 200, полный бак",
			})
		case "/v1/chat/completions":
			chatCalls.Add(1)
			var request struct {
				Messages []struct{ Content json.RawMessage } `json:"messages"`
			}
			if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 2 ||
				!strings.Contains(string(request.Messages[1].Content), "91 200") {
				t.Errorf("unexpected voice AI request: %+v, %v", request, err)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			content := `{"items":[{"category":"fuel","amountKopecks":340000,"litersMl":52000,"odometerKm":91200,"fullTank":true,"date":"2026-12-11","place":"Лукойл","comment":"заправка"}]}`
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []any{map[string]any{"message": map[string]string{"content": content}}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer provider.Close()
	svc.ai = ai.New(ai.Config{
		BaseURL: provider.URL + "/v1", APIKey: "test-key", AssistantModel: "fast-test", FastModel: "fast-test",
		HTTPClient: provider.Client(), TextMonthlyLimit: 5, Now: svc.clock,
	}, db.account, db.account)
	remote, err := intake.NewOpenAI(intake.OpenAIConfig{
		BaseURL: provider.URL + "/v1", TranscribeModel: "whisper-1", APIKey: "test-key", HTTPClient: provider.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(nil, nil, remote))

	voiceConsentUpdate(t, svc, messenger, "voice-ai")
	card := messenger.lastMessage()
	if chatCalls.Load() != 1 || transcribeCalls.Load() != 1 {
		t.Fatalf("calls chat=%d transcribe=%d", chatCalls.Load(), transcribeCalls.Load())
	}
	if !strings.Contains(card.Text, "Черновик расхода") || !strings.Contains(card.Text, "Лукойл") ||
		!strings.Contains(card.Text, "заправка") || !strings.Contains(card.Text, "52 л") ||
		!strings.Contains(card.Text, "91\u202f200 км") || !strings.Contains(card.Text, "3 400 ₽") ||
		callbackForText(card, "Сохранить") == "" || callbackForText(card, "Отмена") == "" {
		t.Fatalf("unexpected AI voice card: %+v", card)
	}
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 0 {
		t.Fatalf("AI voice draft saved before confirmation: %+v, %v", expenses, err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Сохранить")))
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 {
		t.Fatalf("saved AI voice expense = %+v, %v", expenses, err)
	}
	expense := expenses[0]
	if expense.Source != domain.Voice || expense.Category != domain.Fuel || expense.Amount != 340000 ||
		expense.LitersML == nil || *expense.LitersML != 52000 ||
		expense.OdometerKm == nil || *expense.OdometerKm != 91200 ||
		expense.Comment != "Лукойл · заправка" || expense.Date != "2026-12-11" {
		t.Fatalf("AI voice expense fields = %+v", expense)
	}
}

func TestVoicePIIFallbackStaysLocalAndCancelDiscards(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	var chatCalls atomic.Int32
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/audio/transcriptions":
			_ = json.NewEncoder(w).Encode(map[string]string{
				"text": "Заправка 3400, 52 литра, пробег 91200, телефон +79991234567",
			})
		case "/v1/chat/completions":
			chatCalls.Add(1)
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer provider.Close()
	svc.ai = ai.New(ai.Config{
		BaseURL: provider.URL + "/v1", APIKey: "test-key", AssistantModel: "fast-test", FastModel: "fast-test",
		HTTPClient: provider.Client(), TextMonthlyLimit: 5, Now: svc.clock,
	}, db.account, db.account)
	remote, err := intake.NewOpenAI(intake.OpenAIConfig{
		BaseURL: provider.URL + "/v1", TranscribeModel: "whisper-1", APIKey: "test-key", HTTPClient: provider.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(nil, nil, remote))

	voiceConsentUpdate(t, svc, messenger, "voice-pii")
	card := messenger.lastMessage()
	if chatCalls.Load() != 0 {
		t.Fatalf("PII transcript reached AI chat provider: %d calls", chatCalls.Load())
	}
	if callbackForText(card, "Сохранить") == "" || callbackForText(card, "Отмена") == "" {
		t.Fatalf("local fallback did not present a confirmation card: %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Отмена")))
	if expenses, err := db.Expenses(ctx, "2026-12"); err != nil || len(expenses) != 0 {
		t.Fatalf("cancelled voice draft persisted: %+v, %v", expenses, err)
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeIdle {
		t.Fatalf("cancelled voice state = %+v, %v", state, err)
	}
}
