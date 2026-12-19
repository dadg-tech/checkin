package httpapi_test

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/httpapi"
)

func openAIEnv(settings map[string]string) func(string) string {
	return func(key string) string { return settings[key] }
}

func assistantSettings(url string) map[string]string {
	return map[string]string{
		"OPENAI_BASE_URL":        url + "/v1/",
		"OPENAI_API_KEY":         "test-key",
		"OPENAI_ASSISTANT_MODEL": "test-model",
	}
}

func openOpenAIGarage(t *testing.T, settings map[string]string) fixture {
	t.Helper()
	return openGarageWithConfig(t, devConfig(), httpapi.Config{
		DataDir: t.TempDir(), OpenAIEnv: openAIEnv(settings),
	})
}

const questionJSON = `{"question":"Что запланировано?", "facts":"ТО в марте", "consent":true}`

func TestAssistantRequiresConfigurationAndOwnerConsent(t *testing.T) {
	t.Parallel()
	api := openOpenAIGarage(t, nil).handler
	owner := devLogin(t, api)
	path := fmt.Sprintf("%s/%d/assistant", carsPath, listCars(t, api, owner)[0].ID)
	status := response[struct{ Available bool }](t, request(api, "GET", path, "", owner), 200)
	if status.Available {
		t.Fatal("enabled without model")
	}
	requireStatus(t, request(api, "POST", path, questionJSON, owner), 503)
}

func TestAssistantOnlySendsReviewedExcerpt(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		calls.Add(1)
		if r.URL.Path != "/v1/chat/completions" || r.Method != "POST" || r.Header.Get("Authorization") != "Bearer test-key" || r.Header.Get("Cookie") != "" {
			t.Error("provider request or authorization mismatch")
		}
		raw, _ := io.ReadAll(r.Body)
		var payload struct {
			Model    string
			Store    *bool
			Messages []struct{ Role, Content string }
		}
		if err := json.Unmarshal(raw, &payload); err != nil || payload.Model != "test-model" || payload.Store == nil || *payload.Store || len(payload.Messages) != 2 || payload.Messages[1].Role != "user" || payload.Messages[1].Content != `{"facts":"ТО в марте","question":"Что запланировано?"}` {
			t.Errorf("unexpected payload: %s", raw)
		}
		if calls.Load() == 1 {
			http.Error(w, "test-key should not leak", 500)
			return
		}
		fmt.Fprint(w, `{"choices":[{"message":{"content":"{\"answer\":\"Плановое ТО в марте\"}"}}]}`)
	}))
	defer service.Close()
	garage := openOpenAIGarage(t, assistantSettings(service.URL))
	api := garage.handler
	owner, other := loginAs(t, api, 111), loginAs(t, api, 222)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/assistant"
	status := response[struct {
		Available bool
		Provider  string
	}](t, request(api, "GET", path, "", owner), 200)
	if !status.Available || status.Provider != strings.TrimPrefix(service.URL, "http://") {
		t.Fatalf("status: %+v", status)
	}
	requireStatus(t, request(api, "POST", path, questionJSON, nil), 401)
	requireStatus(t, request(api, "POST", path, questionJSON, other), 404)
	grantCarEditor(t, garage, carID, 111, 222)
	requireStatus(t, request(api, "POST", path, questionJSON, other), 403)
	if response[struct{ Available bool }](t, request(api, "GET", path, "", other), 200).Available {
		t.Fatal("editor offered owner-only assistant")
	}
	for _, bad := range []string{
		`{"question":"Стоимость?"}`,
		`{"question":"Стоимость?", "consent":false}`,
		`{"question":"   ", "consent":true}`,
		`{"question":"Стоимость?", "consent":true, "vin":"X"}`,
		strings.Replace(questionJSON, "ТО в марте", strings.Repeat("ё", 3201), 1),
		strings.Replace(questionJSON, "ТО в марте", "WBA5V71000A123456", 1),
		strings.Replace(questionJSON, "ТО в марте", "А123МТ116", 1),
		strings.Replace(questionJSON, "ТО в марте", "+7 (999) 555-55-55", 1),
		strings.Replace(questionJSON, "ТО в марте", "example@example.org", 1),
	} {
		requireStatus(t, request(api, "POST", path, bad, owner), 400)
	}
	if calls.Load() != 0 {
		t.Fatal("sent before validation")
	}
	fail := request(api, "POST", path, questionJSON, owner)
	requireStatus(t, fail, 502)
	if strings.Contains(fail.Body.String(), "test-key") {
		t.Fatal("provider secret exposed")
	}
	for range 5 {
		reply := response[struct{ Answer string }](t, request(api, "POST", path, questionJSON, owner), 200)
		if reply.Answer != "Плановое ТО в марте" {
			t.Fatalf("answer: %+v", reply)
		}
	}
	requireStatus(t, request(api, "POST", path, questionJSON, owner), 429)
	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 111)`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", path, questionJSON, owner), 403)
	if calls.Load() != 6 {
		t.Fatalf("calls=%d", calls.Load())
	}
}

func TestAssistantQuotaRefundAndMetrics(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		switch calls.Add(1) {
		case 1:
			w.WriteHeader(http.StatusServiceUnavailable)
		case 2:
			fmt.Fprint(w, `{"choices":`)
		default:
			fmt.Fprint(w, `{"choices":[{"message":{"content":"{\"answer\":\"Плановое ТО в марте\"}"}}],"usage":{"prompt_tokens":30,"completion_tokens":7}}`)
		}
	}))
	defer service.Close()
	settings := assistantSettings(service.URL)
	settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
	garage := openOpenAIGarage(t, settings)
	owner := devLogin(t, garage.handler)
	path := carPath(listCars(t, garage.handler, owner)[0].ID) + "/assistant"
	for _, status := range []int{502, 502, 200, 429} {
		w := request(garage.handler, "POST", path, questionJSON, owner)
		requireStatus(t, w, status)
		if status == 429 && !strings.Contains(w.Body.String(), "ai_quota_exceeded") {
			t.Fatalf("response: %s", w.Body.String())
		}
	}
	if got := calls.Load(); got != 3 {
		t.Fatalf("provider calls = %d, want 3", got)
	}
	rows, err := garage.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
	if err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0].Feature != "assistant" || rows[0].Model != "test-model" ||
		rows[0].Calls != 3 || rows[0].OkCalls != 1 || rows[0].ErrorCalls != 2 ||
		rows[0].PromptTokens != 30 || rows[0].CompletionTokens != 7 {
		t.Fatalf("unexpected metrics: %+v", rows)
	}
}
