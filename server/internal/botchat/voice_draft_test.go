package botchat

import (
	"encoding/json"
	"fmt"
	"io"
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

func voiceConsentUpdate(t *testing.T, svc *Service, msg *fakeMessenger, fileID string, caption ...string) {
	t.Helper()
	update := textUpdate(777, 777, "")
	update.Message.ID = 91
	update.Message.Voice = &models.Voice{FileID: fileID, MimeType: "audio/ogg"}
	if len(caption) > 0 {
		update.Message.Caption = caption[0]
	}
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
	const storedOdometer = "654321"
	const localCaption = "Секретная подпись клиента"
	if _, _, err := db.CreateReading(ctx, 654321, "2026-12-01"); err != nil {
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
			body, readErr := io.ReadAll(r.Body)
			if readErr != nil || !strings.Contains(string(body), "91 200") ||
				strings.Contains(string(body), storedOdometer) || strings.Contains(string(body), localCaption) {
				t.Errorf("voice AI request leaked caption or stored odometer: body=%s err=%v", body, readErr)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			var request struct {
				Messages []struct{ Content json.RawMessage } `json:"messages"`
			}
			if err := json.Unmarshal(body, &request); err != nil || len(request.Messages) != 2 {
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
	remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{
		BaseURL: provider.URL + "/v1", TranscribeModel: "whisper-1", APIKey: "test-key", HTTPClient: provider.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(nil, nil, remote))

	voiceConsentUpdate(t, svc, messenger, "voice-ai", localCaption)
	card := messenger.lastMessage()
	if chatCalls.Load() != 1 || transcribeCalls.Load() != 1 {
		t.Fatalf("calls chat=%d transcribe=%d", chatCalls.Load(), transcribeCalls.Load())
	}
	if !strings.Contains(card.Text, "Черновик расхода") || !strings.Contains(card.Text, "Лукойл") ||
		!strings.Contains(card.Text, "заправка") || !strings.Contains(card.Text, "52 л") ||
		!strings.Contains(card.Text, "91\u202f200 км") || !strings.Contains(card.Text, "3 400 ₽") ||
		!strings.Contains(card.Text, "полный бак") ||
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
		!expense.IsFullTank || expense.TankStatus != domain.TankFull ||
		expense.Comment != "Лукойл · заправка · Секретная подпись клиента" || expense.Date != "2026-12-11" {
		t.Fatalf("AI voice expense fields = %+v", expense)
	}
}

func TestVoiceAICaptionReconciledLocally(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	const caption = "пробег 91200"
	var externalBody []byte
	voiceAITestProvider(t, svc, db,
		"Заправка 3400",
		`{"items":[{"category":"fuel","amountKopecks":340000,"date":"2026-12-11","comment":"АЗС"}]}`,
		func(body []byte) { externalBody = append([]byte(nil), body...) })

	voiceConsentUpdate(t, svc, messenger, "voice-caption", caption)
	if strings.Contains(string(externalBody), "91200") || strings.Contains(string(externalBody), caption) {
		t.Fatalf("caption leaked into external AI request: %s", externalBody)
	}
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "91\u202f200 км") {
		t.Fatalf("caption odometer was not reconciled onto confirmation card: %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Сохранить")))
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].OdometerKm == nil || *expenses[0].OdometerKm != 91200 {
		t.Fatalf("saved caption odometer = %+v, err = %v", expenses, err)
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
	remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{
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

func voiceAITestProvider(t *testing.T, svc *Service, db botTestGarage, transcript, content string, inspect func([]byte)) *atomic.Int32 {
	t.Helper()
	calls := &atomic.Int32{}
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/audio/transcriptions":
			_ = json.NewEncoder(w).Encode(map[string]string{"text": transcript})
		case "/v1/chat/completions":
			calls.Add(1)
			body, _ := io.ReadAll(r.Body)
			if inspect != nil {
				inspect(body)
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"choices": []any{map[string]any{"message": map[string]string{"content": content}}},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(provider.Close)
	svc.ai = ai.New(ai.Config{
		BaseURL: provider.URL + "/v1", APIKey: "test-key", AssistantModel: "fast-test", FastModel: "fast-test",
		HTTPClient: provider.Client(), TextMonthlyLimit: 5, Now: svc.clock,
	}, db.account, db.account)
	remote, err := ai.NewAudioTranscriber(ai.TranscribeConfig{
		BaseURL: provider.URL + "/v1", TranscribeModel: "whisper-1", APIKey: "test-key", HTTPClient: provider.Client(),
	})
	if err != nil {
		t.Fatal(err)
	}
	svc.SetIntake(intake.NewEngine(nil, nil, remote))
	return calls
}

func TestVoicePartialTankPersistsAndRenders(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	voiceAITestProvider(t, svc, db,
		"Заправился на 2000, 30 литров",
		`{"items":[{"category":"fuel","amountKopecks":200000,"litersMl":30000,"odometerKm":91200,"fullTank":false,"date":"2026-12-11","place":"АЗС","comment":"заправка"}]}`,
		nil)

	voiceConsentUpdate(t, svc, messenger, "voice-partial")
	card := messenger.lastMessage()
	if !strings.Contains(card.Text, "неполный бак") || !strings.Contains(card.Text, "частичная заправка") {
		t.Fatalf("partial tank status missing from confirmation card: %+v", card)
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(card, "Сохранить")))
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].IsFullTank || expenses[0].TankStatus != domain.TankPartial {
		t.Fatalf("partial tank expense = %+v, err = %v", expenses, err)
	}
}

func TestVoiceQueueAdvancePreservesUndo(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	svc, db, messenger, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	voiceAITestProvider(t, svc, db,
		"Мойка 900 и парковка 500",
		`{"items":[{"category":"wash","amountKopecks":90000,"date":"2026-12-11","comment":"мойка"},{"category":"parking","amountKopecks":50000,"date":"2026-12-11","comment":"парковка"}]}`,
		nil)

	voiceConsentUpdate(t, svc, messenger, "voice-queue")
	firstCard := messenger.lastMessage()
	type persistedBeforeSend struct {
		seen   bool
		mode   domain.TelegramChatMode
		amount domain.Kopecks
		last   int64
	}
	var observed persistedBeforeSend
	messenger.mu.Lock()
	messenger.onOutgoing = func(OutgoingMessage) {
		if observed.seen {
			return
		}
		st, err := db.account.TelegramState(ctx, 777)
		if err != nil {
			return
		}
		var pending ParsedExpense
		_ = json.Unmarshal([]byte(st.DraftJSON), &pending)
		observed.seen = true
		observed.mode = st.Mode
		observed.amount = pending.Amount
		if st.LastExpenseID != nil {
			observed.last = *st.LastExpenseID
		}
	}
	messenger.mu.Unlock()
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, callbackForText(firstCard, "Сохранить")))
	expenses, err := db.Expenses(ctx, "2026-12")
	if err != nil || len(expenses) != 1 || expenses[0].Amount != 90000 {
		t.Fatalf("first queued expense = %+v, err = %v", expenses, err)
	}
	if !observed.seen || observed.mode != domain.ChatModeConfirmTemplate || observed.amount != 50000 || observed.last != expenses[0].ID {
		t.Fatalf("next draft was not persisted before Telegram acknowledgment: %+v, expense=%+v", observed, expenses[0])
	}
	state, err := db.account.TelegramState(ctx, 777)
	if err != nil || state.Mode != domain.ChatModeConfirmTemplate || state.LastExpenseID == nil || *state.LastExpenseID != expenses[0].ID {
		t.Fatalf("queue advance lost undo pointer: state=%+v, err=%v", state, err)
	}
	var pending ParsedExpense
	if err := json.Unmarshal([]byte(state.DraftJSON), &pending); err != nil || pending.Amount != 50000 || pending.Comment != "парковка" {
		t.Fatalf("next queued draft = %+v, err=%v", pending, err)
	}

	svc.HandleUpdate(ctx, textUpdate(777, 777, "/undo"))
	prompt := messenger.lastMessage()
	if !strings.Contains(prompt.Text, "Отменить расход?") ||
		callbackForText(prompt, "Удалить расход") != fmt.Sprintf("%s:undo:exp:%d", callbackCarKey(db.scope.CarID), expenses[0].ID) {
		t.Fatalf("/undo did not target the saved first item: %+v", prompt)
	}
}

func TestVoiceAIBypassForWorkOrderAndItemizedReceipt(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name       string
		transcript string
	}{
		{name: "work order", transcript: "Ремонт: замена масла 5000"},
		{name: "itemized receipt", transcript: "Бензин 2400\nОмывайка 350"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx := t.Context()
			svc, db, messenger, _ := setupBotTest(t)
			if err := db.account.GrantWhitelist(ctx, 777); err != nil {
				t.Fatal(err)
			}
			calls := voiceAITestProvider(t, svc, db, tc.transcript,
				`{"items":[{"category":"service","amountKopecks":500000,"date":"2026-12-11","comment":"ремонт"}]}`, nil)

			voiceConsentUpdate(t, svc, messenger, "voice-local-"+tc.name)
			if calls.Load() != 0 {
				t.Fatalf("local intake pattern reached external AI: %d calls", calls.Load())
			}
			if strings.Contains(messenger.lastMessage().Text, "Черновик расхода") {
				t.Fatalf("local intake pattern produced an AI expense card: %+v", messenger.lastMessage())
			}
			if tc.name == "work order" {
				logs, err := db.ServiceLogs(ctx)
				if err != nil || len(logs) != 1 {
					t.Fatalf("work order service logs = %+v, err = %v", logs, err)
				}
			} else if expenses := readBotExpenses(t, db.CarStore); len(expenses) == 0 {
				t.Fatalf("itemized receipt saved no expenses")
			}
		})
	}
}
