package httpapi_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
)

func TestAssistantHistoryAndActionDrafts(t *testing.T) {
	t.Parallel()
	history := []ai.AssistantTurn{
		{Question: "Когда проверяли тормоза?", Answer: "Проверка была весной."},
		{Question: "Что именно делали?", Answer: "Проверяли колодки."},
		{Question: "Что сказал мастер?", Answer: "Нужно следить за шумом."},
		{Question: "Шум появился снова.", Answer: "Запишите, когда он возникает."},
	}
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		var payload struct {
			Messages []struct{ Content string }
		}
		var input ai.AssistantRequest
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Messages) != 2 ||
			json.Unmarshal([]byte(payload.Messages[1].Content), &input) != nil {
			t.Error("could not decode assistant input")
		} else if len(input.History) != 4 || input.History[0] != history[0] ||
			input.History[3] != history[3] || input.Consent {
			t.Errorf("unexpected assistant input: %+v", input)
		}
		content := `{"answer":"Попросите мастера проверить колодки.","actions":[
			{"kind":"delete","label":"Удалить","title":"Записи"},
			{"kind":"reminder","label":"Напомнить","title":"Контакт","note":"test@example.org"},
			{"kind":"symptom","label":"Лишний узел","title":"Запись","zone":"unknown"},
			{"kind":"reminder","label":" Подготовить напоминание ","title":" Проверить колодки ","zone":"brakes"},
			{"kind":"symptom","label":"Подготовить наблюдение","title":"Шум при торможении"},
			{"kind":"part_plan","label":"Подготовить план покупки","title":"Сверить колодки по каталогу"},
			{"kind":"part_plan","label":"Лишний черновик","title":"Ещё один"}]}`
		json.NewEncoder(w).Encode(map[string]any{
			"choices": []any{map[string]any{"message": map[string]string{"content": content}}},
		})
	}))
	defer upstream.Close()
	garage := openOpenAIGarage(t, assistantSettings(upstream.URL))
	owner := devLogin(t, garage.handler)
	path := carPath(listCars(t, garage.handler, owner)[0].ID) + "/assistant"
	body := func(turns []ai.AssistantTurn) string {
		t.Helper()
		encoded, err := json.Marshal(ai.AssistantRequest{Consent: true, Question: "Что делать дальше?", History: turns})
		if err != nil {
			t.Fatal(err)
		}
		return string(encoded)
	}
	for _, invalid := range [][]ai.AssistantTurn{
		append(append([]ai.AssistantTurn(nil), history...), history[0]),
		{{Question: "Вопрос", Answer: strings.Repeat("я", 1201)}},
		{{Question: strings.Repeat("я", 1201), Answer: "Ответ"}},
		{{Question: " ", Answer: "Ответ"}},
		{{Question: "Вопрос", Answer: ""}},
		{{Question: "VIN: WBA5V71000A123456", Answer: "Ответ"}},
		{{Question: "Вопрос", Answer: "Адрес: личные данные"}},
	} {
		requireStatus(t, request(garage.handler, "POST", path, body(invalid), owner), http.StatusBadRequest)
	}
	if calls.Load() != 0 {
		t.Fatal("invalid history reached the provider")
	}
	result := response[ai.AssistantResponse](t, request(garage.handler, "POST", path, body(history), owner), http.StatusOK)
	if calls.Load() != 1 || result.Answer == "" || len(result.Actions) != 3 ||
		result.Actions[0] != (ai.AssistantActionDraft{Kind: "reminder", Label: "Подготовить напоминание", Title: "Проверить колодки", Zone: "brakes"}) ||
		result.Actions[1].Kind != "symptom" || result.Actions[2].Kind != "part_plan" {
		t.Fatalf("assistant response: %+v", result)
	}
}

func TestAIInsightsNotificationPreference(t *testing.T) {
	t.Parallel()
	garage := openOpenAIGarage(t, assistantSettings("http://localhost:1"))
	api := garage.handler
	owner := devLogin(t, api)
	getSession := func() httpapi.SessionResponse {
		return response[httpapi.SessionResponse](t, request(api, "GET", "/api/v1/auth/session", "", owner), http.StatusOK)
	}
	guest := getSession()
	if guest.AIInsightsAvailable {
		t.Fatal("AI insights offered to a guest")
	}
	if err := garage.db.SetWhitelist(t.Context(), guest.User.ID, true, nil); err != nil {
		t.Fatal(err)
	}
	if session := getSession(); !session.AIInsightsAvailable || session.User.Notifications.AIInsights {
		t.Fatalf("expected available and off by default: %+v", session)
	}
	for _, body := range []string{`{"aiInsights":null}`, `{"aiInsights":1}`} {
		requireStatus(t, request(api, "PATCH", notificationsPath, body, owner), http.StatusBadRequest)
	}
	for _, want := range []bool{true, false} {
		body := `{"aiInsights":false}`
		if want {
			body = `{"aiInsights":true}`
		}
		settings := response[domain.NotificationSettings](t, request(api, "PATCH", notificationsPath, body, owner), http.StatusOK)
		if settings.AIInsights != want || getSession().User.Notifications.AIInsights != want {
			t.Fatalf("AI insights preference did not persist: %+v", settings)
		}
	}
}
