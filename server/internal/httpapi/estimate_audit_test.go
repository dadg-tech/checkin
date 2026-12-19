package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

const estimateAuditJSON = `{"estimateText":"Замена масла 8500 руб.", "consent":true}`

type documentAIProviderRequest struct {
	Store          *bool
	ResponseFormat struct{ Type string } `json:"response_format"`
	Messages       []struct{ Role, Content string }
}

func readDocumentAIProviderRequest(t *testing.T, r *http.Request) string {
	t.Helper()
	var body documentAIProviderRequest
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || r.URL.Path != "/v1/chat/completions" ||
		body.Store == nil || *body.Store || body.ResponseFormat.Type != "json_object" ||
		len(body.Messages) != 2 || body.Messages[1].Role != "user" {
		t.Errorf("invalid provider call: %+v, err: %v", body, err)
		return ""
	}
	return body.Messages[1].Content
}

func writeDocumentAIResult(w http.ResponseWriter, result string) {
	fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, result)
}

func requireClubAccount(t *testing.T, f fixture, telegramID int64) {
	t.Helper()
	if err := f.db.GrantWhitelist(t.Context(), telegramID); err != nil {
		t.Fatal(err)
	}
}

func TestEstimateAuditContextAndAccess(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		content := readDocumentAIProviderRequest(t, r)
		var input ai.EstimateAuditInput
		if err := json.Unmarshal([]byte(content), &input); err != nil || input.EstimateText != "Замена масла 8500 руб." ||
			input.CarName == "" || len(input.ServiceLogs) != 1 || !strings.Contains(input.ServiceLogs[0].Title, "Замена масла") ||
			len(input.Warranties) != 1 || input.Warranties[0].Title != "Гарантия на замену масла" {
			t.Errorf("unexpected audit input: %+v, %v", input, err)
		}
		if strings.Contains(content, "hidden@example.org") || strings.Contains(content, "private-note") || strings.Contains(content, "Истёкшая гарантия") {
			t.Errorf("private or expired context sent: %s", content)
		}
		if calls.Add(1) == 1 {
			http.Error(w, "private-upstream-body", 500)
			return
		}
		writeDocumentAIResult(w, `{"summary":"Уточните повторную замену масла.","duplicates":[{"item":"Масло","reason":"Недавно заменено","severity":"medium"}],"priceAndScopeFlags":[],"questionsForMaster":["Зачем менять масло сейчас?","Что входит в цену?","Есть ли гарантия?"]}`)
	}))
	defer provider.Close()

	settings := assistantSettings(provider.URL)
	settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
	f := openOpenAIGarage(t, settings)
	api := f.handler
	owner, editor := loginAs(t, api, 601), loginAs(t, api, 602)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/estimates/audit"
	requireErrorCode(t, request(api, "POST", path, estimateAuditJSON, owner), 403, "club_required", "")
	requireClubAccount(t, f, 601)
	requireClubAccount(t, f, 602)
	grantCarEditor(t, f, carID, 601, 602)
	requireErrorCode(t, request(api, "POST", path, estimateAuditJSON, editor), 403, "forbidden", "")
	requireErrorCode(t, request(api, "POST", path, `{"estimateText":"VIN WBA5V71000A123456", "consent":true}`, owner), 400, "validation_error", "estimateText")

	log := response[struct{ Log domain.ServiceLog }](t, request(api, "POST", carPath(carID)+"/service-logs",
		`{"title":"Замена масла hidden@example.org","comment":"private-note"}`, owner, "Idempotency-Key", "audit-log"), 201).Log
	for i, warranty := range []struct{ title, start string }{
		{"Гарантия на замену масла", domain.Today()},
		{"Истёкшая гарантия", "2020-01-01"},
	} {
		body := fmt.Sprintf(`{"serviceLogId":%d,"title":%q,"startDate":%q,"months":1}`, log.ID, warranty.title, warranty.start)
		target := fmt.Sprintf("%s/warranties/00000000-0000-4000-8000-00000000000%d", carPath(carID), i)
		requireStatus(t, request(api, "PUT", target, body, owner), 204)
	}

	failed := request(api, "POST", path, estimateAuditJSON, owner)
	requireErrorCode(t, failed, 502, "ai_unavailable", "")
	if strings.Contains(failed.Body.String(), "private-upstream-body") {
		t.Fatal("provider body leaked")
	}
	result := response[ai.EstimateAuditResult](t, request(api, "POST", path, estimateAuditJSON, owner), 200)
	if len(result.Duplicates) != 1 || len(result.QuestionsForMaster) != 3 {
		t.Fatalf("unexpected response: %+v", result)
	}
	requireErrorCode(t, request(api, "POST", path, estimateAuditJSON, owner), 429, "ai_quota_exceeded", "")
	if got := calls.Load(); got != 2 {
		t.Fatalf("provider called %d times, want 2", got)
	}
	metrics, err := f.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
	if err != nil || len(metrics) != 1 || metrics[0].Feature != "estimate_audit" || metrics[0].ErrorCalls != 1 || metrics[0].OkCalls != 1 {
		t.Fatalf("unexpected metrics: %+v, %v", metrics, err)
	}

	if err = f.db.SetWhitelist(t.Context(), memberID(t, f.db, 601), false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 601)"); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", path, estimateAuditJSON, owner), 403, "READ_ONLY", "")
}

func TestEstimateAuditRequiresConsentAndLength(t *testing.T) {
	t.Parallel()
	f := openOpenAIGarage(t, assistantSettings("http://127.0.0.1:1"))
	owner := loginAs(t, f.handler, 603)
	requireClubAccount(t, f, 603)
	path := carPath(listCars(t, f.handler, owner)[0].ID) + "/estimates/audit"
	for _, text := range []string{"", " ", strings.Repeat("ё", 8001)} {
		body, _ := json.Marshal(map[string]any{"consent": true, "estimateText": text})
		requireErrorCode(t, request(f.handler, "POST", path, string(body), owner), 400, "validation_error", "estimateText")
	}
	requireErrorCode(t, request(f.handler, "POST", path, `{"estimateText":"ТО"}`, owner), 400, "validation_error", "estimateText")
}
