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
)

func mockBotAI(t *testing.T, svc *Service, db botTestGarage, result any, inspect func(string)) *atomic.Int32 {
	t.Helper()
	return mockBotAIProvider(t, svc, db, result, func(content json.RawMessage) {
		var payload string
		if err := json.Unmarshal(content, &payload); err != nil {
			t.Error(err)
			return
		}
		inspect(payload)
	})
}

func mockBotAIProvider(t *testing.T, svc *Service, db botTestGarage, result any, inspect func(json.RawMessage)) *atomic.Int32 {
	t.Helper()
	calls := &atomic.Int32{}
	provider := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var request struct {
			Messages []struct{ Content json.RawMessage } `json:"messages"`
		}
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil || len(request.Messages) != 2 ||
			r.URL.Path != "/v1/chat/completions" {
			t.Errorf("unexpected request %s: %v", r.URL.Path, err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		inspect(request.Messages[1].Content)
		content, err := json.Marshal(result)
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{"message": map[string]string{"content": string(content)}}},
		})
	}))
	t.Cleanup(provider.Close)
	svc.ai = ai.New(ai.Config{
		BaseURL: provider.URL + "/v1", HTTPClient: provider.Client(), AssistantModel: "assistant-test", VisionModel: "vision-test",
		TextMonthlyLimit: 1, Now: svc.clock,
	}, db.account, db.account)
	return calls
}

func TestAskAssistantInTelegram(t *testing.T) {
	for _, tc := range []struct {
		name, question, reply string
		guest, exhausted      bool
		wantCalls             int32
	}{
		{name: "club owner", question: "Когда менять масло?", reply: "Проверьте &lt;регламент&gt; &amp; пробег", wantCalls: 1},
		{name: "guest", question: "Когда менять масло?", reply: "доступом в клуб", guest: true},
		{name: "PII", question: "Проверь VIN WBA12345678901234", reply: "Удалите VIN"},
		{name: "quota", question: "Когда менять масло?", reply: "Месячный лимит", exhausted: true},
		{name: "empty", reply: "до 1200 символов"},
		{name: "too long", question: strings.Repeat("а", 1201), reply: "до 1200 символов"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := t.Context()
			svc, db, msg, _ := setupBotTest(t)
			if tc.guest {
				_, err := db.account.DB.ExecContext(ctx, "UPDATE users SET history_guest_at = ? WHERE id = ?", domain.Timestamp(), db.scope.UserID)
				if err != nil {
					t.Fatal(err)
				}
				user, err := db.account.User(ctx, db.scope.UserID)
				if err != nil || user.Access.Tier != domain.TierGuest {
					t.Fatalf("guest setup: %+v, %v", user.Access, err)
				}
			} else if err := db.account.GrantWhitelist(ctx, 777); err != nil {
				t.Fatal(err)
			}
			calls := mockBotAI(t, svc, db, ai.AssistantResponse{Answer: "Проверьте <регламент> & пробег"}, func(payload string) {
				var input ai.AssistantRequest
				if err := json.Unmarshal([]byte(payload), &input); err != nil || input.Question != tc.question ||
					!strings.Contains(input.Facts, "Пробег:") || !strings.Contains(input.Facts, "Запланировано работ:") {
					t.Errorf("unexpected assistant context: %+v, %v", input, err)
				}
			})
			if tc.exhausted {
				ok, err := db.account.ReserveAIQuota(ctx, db.scope.UserID, db.scope.CarID, domain.AIQuotaText, "2026-12", 1, domain.Timestamp())
				if err != nil || !ok {
					t.Fatalf("reserve quota: %v, %v", ok, err)
				}
			}
			update := textUpdate(777, 777, "/ask "+tc.question)
			update.Message.ID = 56
			svc.HandleUpdate(ctx, update)
			reply := msg.lastMessage()
			if !strings.Contains(reply.Text, tc.reply) || calls.Load() != tc.wantCalls || (tc.wantCalls > 0 && !reply.HTML) {
				t.Fatalf("unexpected reply: %+v, provider calls: %d", reply, calls.Load())
			}
			if tc.wantCalls > 0 {
				svc.HandleUpdate(ctx, update)
				if calls.Load() != 1 || len(msg.sent) != 1 {
					t.Fatal("duplicate Telegram update repeated the assistant command")
				}
			}
		})
	}
}

func TestEstimateAuditInTelegramRequiresButtonTap(t *testing.T) {
	ctx := t.Context()
	svc, db, msg, _ := setupBotTest(t)
	if err := db.account.GrantWhitelist(ctx, 777); err != nil {
		t.Fatal(err)
	}
	quote := "Замена масла 1500"
	calls := mockBotAI(t, svc, db, ai.EstimateAuditResult{
		Summary:            "Проверьте <масло>.",
		Duplicates:         []ai.EstimateAuditFlag{{Item: "Масло", Reason: "Возможна гарантия", Severity: "low"}},
		PriceAndScopeFlags: []ai.EstimateAuditFlag{{Item: "Работа", Reason: "Уточните объём", Severity: "low"}},
		QuestionsForMaster: []string{"Какое масло?", "Какой объём?", "Какая гарантия?"},
	}, func(payload string) {
		var input ai.EstimateAuditInput
		if err := json.Unmarshal([]byte(payload), &input); err != nil || input.EstimateText != quote || input.CarName == "" || input.Today != "2026-12-11" {
			t.Errorf("unexpected audit context: %+v, %v", input, err)
		}
	})
	svc.HandleUpdate(ctx, textUpdate(777, 777, "/estimate "+quote))
	button := callbackForText(msg.lastMessage(), "Аудит через ИИ")
	if button == "" || calls.Load() != 0 {
		t.Fatalf("estimate should offer audit without a call: %+v", msg.lastMessage())
	}
	if err := db.account.GrantWhitelist(ctx, 778); err != nil {
		t.Fatal(err)
	}
	svc.HandleUpdate(ctx, callbackUpdate(778, 778, button))
	if calls.Load() != 0 {
		t.Fatal("another user triggered the audit")
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
	reply := msg.lastMessage()
	if calls.Load() != 1 || !reply.HTML || !strings.Contains(reply.Text, "Проверьте &lt;масло&gt;") ||
		!strings.Contains(reply.Text, "Возможна гарантия") || !strings.Contains(reply.Text, "Уточните объём") ||
		!strings.Contains(reply.Text, "Какое масло?") {
		t.Fatalf("unexpected audit response: %+v, calls: %d", reply, calls.Load())
	}
	svc.HandleUpdate(ctx, callbackUpdate(777, 777, button))
	if calls.Load() != 1 || len(readBotExpenses(t, db.CarStore)) != 0 {
		t.Fatal("audit replay repeated provider call or wrote an expense")
	}
}
