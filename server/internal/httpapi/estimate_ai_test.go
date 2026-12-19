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
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
)

type estimateAIResponse struct {
	Text           string
	Parser         string
	AIItems        []ai.EstimateParsedLine
	AITotalKopecks *int64
	AIOdometerKm   *int64
	AIDate         string
	AIWarnings     []string
	AIMetricID     int64
}

func TestEstimateAIRecognitionAndConfirmation(t *testing.T) {
	t.Parallel()
	const source = "Заказчик: Иван Петров\nWBA5V71000A123456 А123МТ116\nГосномер: М912СО\n+7 (999) 555-55-55\nclient@example.org\nhttps://example.org/personal\nЗамена масла 3 500"
	const parsed = `{"date":"2025-05-26","odometerKm":110200,"totalKopecks":350000,
		"items":[{"kind":"work","name":"Замена масла","quantity":1.5,"amountKopecks":150000,"operationCode":"engine_oil","zone":"engine"},
		{"kind":"part","name":"Фильтр","sku":"HU 816 X","amountKopecks":200000,"operationCode":"unknown","zone":"unknown"}]}`
	var calls atomic.Int32
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			Store    *bool
			Messages []struct{ Role, Content string }
		}
		if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || payload.Store == nil ||
			*payload.Store || len(payload.Messages) != 2 || r.URL.Path != "/v1/chat/completions" {
			t.Error("expected a non-stored chat request with two messages")
			w.WriteHeader(400)
			return
		}
		var input struct {
			OCRText    string
			Operations map[string]string
		}
		if err := json.Unmarshal([]byte(payload.Messages[1].Content), &input); err != nil ||
			!strings.Contains(input.OCRText, "Замена масла 3 500") || len(input.Operations) != len(domain.Operations()) {
			t.Error("provider did not receive document rows and the operation catalogue")
		}
		for _, personal := range []string{
			"Иван Петров", "WBA5V71000A123456", "А123МТ116", "М912СО", "999", "client@example.org", "example.org/personal",
		} {
			if strings.Contains(input.OCRText, personal) {
				t.Error("personal data reached the provider")
			}
		}
		content := parsed
		switch calls.Add(1) {
		case 1:
			w.WriteHeader(http.StatusBadGateway)
			return
		case 2:
			content = strings.Replace(content, "150000", "-150000", 1)
		}
		fmt.Fprintf(w, `{"choices":[{"message":{"content":%q}}]}`, content)
	}))
	defer upstream.Close()
	settings := assistantSettings(upstream.URL)
	settings["AI_TEXT_MONTHLY_LIMIT"] = "2"
	f := openGarageWithConfig(t, auth.Config{DevBypass: true, OwnerTelegramID: ownerID}, httpapi.Config{
		DataDir: t.TempDir(), OpenAIEnv: openAIEnv(settings), ReceiptRecognizer: receipts.NewScanner(quoteOCR{text: source}),
	})
	api := f.handler
	owner, guest := devLogin(t, api), loginAs(t, api, 78902)
	carID := listCars(t, api, owner)[0].ID
	car, guestCar := carPath(carID), carPath(listCars(t, api, guest)[0].ID)
	grantCarEditor(t, f, carID, ownerID, 78902)
	raw, err := json.Marshal(map[string]any{"text": source, "useAi": true})
	if err != nil {
		t.Fatal(err)
	}
	path, body := car+"/estimates/recognize", string(raw)
	requireErrorCode(t, request(api, "POST", path, body, guest), 403, "club_required", "")
	requireErrorCode(t, request(api, "POST", guestCar+"/estimates/recognize", body, guest), 403, "club_required", "")
	for range 2 {
		fallback := response[estimateAIResponse](t, request(api, "POST", path, body, owner), 200)
		if fallback.Parser != "local" || fallback.Text != source || len(fallback.AIWarnings) != 1 ||
			len(fallback.AIItems) != 0 || fallback.AIMetricID != 0 {
			t.Fatalf("expected local fallback, got %+v", fallback)
		}
	}
	draft := response[estimateAIResponse](t, request(api, "POST", path, body, owner), 200)
	if draft.Parser != "ai" || draft.Text != source || draft.AIMetricID <= 0 ||
		draft.AITotalKopecks == nil || *draft.AITotalKopecks != 350000 || draft.AIOdometerKm == nil ||
		*draft.AIOdometerKm != 110200 || draft.AIDate != "2025-05-26" || len(draft.AIItems) != 2 {
		t.Fatalf("unexpected structured draft: %+v", draft)
	}
	work, part := draft.AIItems[0], draft.AIItems[1]
	if work.Kind != "work" || work.Zone != "engine" || work.OperationCode != "engine_oil" ||
		work.AmountKopecks == nil || *work.AmountKopecks != 150000 || work.Quantity == nil || *work.Quantity != 1.5 ||
		part.Kind != "part" || part.SKU != "HU 816 X" || part.Zone != "" || part.OperationCode != "" {
		t.Fatalf("unexpected items: %+v", draft.AIItems)
	}
	multipart := multipartCompleteRequest(t, api, path, owner,
		[]struct{ k, v string }{{"useAi", "1"}},
		[]multipartFile{{"file", "estimate.jpg", []byte{0xff, 0xd8, 0xff, 0xe0}}})
	second := response[estimateAIResponse](t, multipart, 200)
	if second.Parser != "ai" || second.AIMetricID == 0 || second.AIMetricID == draft.AIMetricID {
		t.Fatalf("expected structured multipart draft, got %+v", second)
	}
	requireErrorCode(t, request(api, "POST", path, body, owner), 429, "ai_quota_exceeded", "")
	if calls.Load() != 4 {
		t.Fatalf("provider calls = %d, want 4", calls.Load())
	}

	analytics := func(want int) {
		t.Helper()
		report := response[store.ProductAnalyticsResponse](t, request(api, "GET", adminPath+"/analytics", "", owner), 200)
		if len(report.AIModels) != 1 || report.AIModels[0].Feature != "estimate_parse" ||
			report.AIModels[0].OkCalls != 2 || report.AIModels[0].FallbackCalls != 2 || report.AIModels[0].ConfirmedCount != want {
			t.Fatalf("unexpected analytics, want %d confirmations: %+v", want, report.AIModels)
		}
	}
	saveBody := fmt.Sprintf(`{"text":"Замена масла 3500","aiMetricId":%d}`, draft.AIMetricID)
	requireStatus(t, request(api, "POST", guestCar+"/estimates", saveBody, guest, "Idempotency-Key", "other-car"), 201)
	requireStatus(t, request(api, "POST", car+"/estimates", saveBody, guest, "Idempotency-Key", "other-actor"), 201)
	analytics(0)
	requireStatus(t, request(api, "POST", car+"/estimates", saveBody, owner, "Idempotency-Key", "ai-estimate"), 201)
	requireStatus(t, request(api, "POST", car+"/estimates", saveBody, owner, "Idempotency-Key", "ai-estimate"), 200)
	analytics(1)
	expense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":350000}`, owner), 201)
	order := fmt.Sprintf(`{"expenseId":%d,"paidDate":%q,"paidKopecks":350000,"works":[{"title":"Замена масла"}],"aiMetricId":%d}`,
		expense.ID, expense.Date, second.AIMetricID)
	requireStatus(t, request(api, "POST", car+"/work-orders", order, owner, "Idempotency-Key", "ai-order"), 201)
	analytics(2)
}

func TestEstimateAIReadOnly(t *testing.T) {
	t.Parallel()
	f := openOpenAIGarage(t, nil)
	owner := devLogin(t, f.handler)
	path := carPath(listCars(t, f.handler, owner)[0].ID) + "/estimates/recognize"
	if _, err := f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites"); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(f.handler, "POST", path, `{"text":"Ремонт 500","useAi":true}`, owner), 403, "READ_ONLY", "")
}
