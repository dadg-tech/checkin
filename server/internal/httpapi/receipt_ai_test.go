package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/receipts"
)

const receiptAIJSON = `{"text":"АЗС 95 35 л Итого 2030,00", "consent":true}`

func TestReceiptAIRecognition(t *testing.T) {
	t.Parallel()
	var calls atomic.Int32
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var input ai.ReceiptAIInput
		content := readDocumentAIProviderRequest(t, r)
		if err := json.Unmarshal([]byte(content), &input); err != nil || input.Text != "АЗС 95 35 л Итого 2030,00" {
			t.Errorf("unexpected receipt input: %q, %v", content, err)
		}
		switch calls.Add(1) {
		case 1:
			http.Error(w, "private-upstream-body", 503)
		case 2:
			writeDocumentAIResult(w, `{"category":"fuel","amountKopecks":203000,"comment":"client@example.org"}`)
		default:
			writeDocumentAIResult(w, `{"category":"fuel","amountKopecks":203000,"litersMl":35000,"odometerKm":52000,"date":"`+domain.Today()+`","comment":"Бензин АИ-95","warnings":[]}`)
		}
	}))
	defer provider.Close()
	settings := assistantSettings(provider.URL)
	settings["AI_TEXT_MONTHLY_LIMIT"] = "1"
	f := openOpenAIGarage(t, settings)
	api := f.handler
	owner, editor := loginAs(t, api, 701), loginAs(t, api, 702)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/receipts/recognize-ai"
	requireErrorCode(t, request(api, "POST", path, receiptAIJSON, owner), 403, "club_required", "")
	requireClubAccount(t, f, 701)
	grantCarEditor(t, f, carID, 701, 702)
	requireErrorCode(t, request(api, "POST", path, receiptAIJSON, editor), 403, "club_required", "")
	requireClubAccount(t, f, 702)

	requireErrorCode(t, request(api, "POST", path, `{"text":"+7 (999) 555-55-55", "consent":true}`, editor), 400, "validation_error", "text")
	requireErrorCode(t, request(api, "POST", path, `{"text":"АЗС Итого 200"}`, editor), 400, "validation_error", "text")
	for range 2 {
		failed := request(api, "POST", path, receiptAIJSON, editor)
		requireErrorCode(t, failed, 502, "ai_unavailable", "")
		if strings.Contains(failed.Body.String(), "private-upstream-body") || strings.Contains(failed.Body.String(), "client@example.org") {
			t.Fatal("provider body leaked")
		}
	}
	result := response[struct {
		ai.ReceiptAIResult
		Parser     string
		AIMetricID int64
	}](t, request(api, "POST", path, receiptAIJSON, editor), 200)
	if result.Parser != "ai" || result.AIMetricID <= 0 || result.Category != domain.Fuel ||
		result.AmountKopecks == nil || *result.AmountKopecks != 203000 || result.LitersML == nil || *result.LitersML != 35000 {
		t.Fatalf("unexpected draft: %+v", result)
	}
	requireErrorCode(t, request(api, "POST", path, receiptAIJSON, editor), 429, "ai_quota_exceeded", "")
	if got := calls.Load(); got != 3 {
		t.Fatalf("provider called %d times, want 3", got)
	}
	rows, err := f.db.AIModelMetrics(t.Context(), "2000-01-01", "2100-01-01")
	if err != nil || len(rows) != 1 || rows[0].Feature != "receipt_parse" || rows[0].FallbackCalls != 2 || rows[0].OkCalls != 1 {
		t.Fatalf("unexpected metrics: %+v, %v", rows, err)
	}
	var count int
	if err = f.db.DB.QueryRowContext(t.Context(), "SELECT count(*) FROM expenses WHERE car_id=?", carID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("recognition left %d expense records, err: %v", count, err)
	}
	if err = f.db.SetWhitelist(t.Context(), memberID(t, f.db, 702), false, nil); err != nil {
		t.Fatal(err)
	}
	if _, err = f.db.DB.ExecContext(t.Context(), "DELETE FROM beta_invites WHERE redeemed_by = (SELECT id FROM users WHERE telegram_id = 702)"); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", path, receiptAIJSON, editor), 403, "READ_ONLY", "")
}

func TestReceiptAIEligibleOCRText(t *testing.T) {
	t.Parallel()
	var qr atomic.Bool
	settings := assistantSettings("http://127.0.0.1:1")
	f := openGarageWithConfig(t, devConfig(), httpapi.Config{
		DataDir: t.TempDir(), OpenAIEnv: openAIEnv(settings),
		ReceiptRecognizer: receiptRecognizerFunc(func(_ context.Context, _ []byte) (receipts.Draft, error) {
			draft := receipts.Draft{OCRText: "АЗС Итого 200 руб.\nclient@example.org"}
			if qr.Load() {
				draft.Source = domain.QR
			}
			return draft, nil
		}),
	})
	owner := loginAs(t, f.handler, 703)
	path := carPath(listCars(t, f.handler, owner)[0].ID) + "/receipts/recognize"
	upload := func(includeOCR bool) string {
		t.Helper()
		var fields map[string]string
		if includeOCR {
			fields = map[string]string{"includeOcrText": "true"}
		}
		out := multipartRequest(t, f.handler, path, owner, "file", "receipt.jpg", []byte{0xff, 0xd8, 0xff, 0xe0}, fields)
		return response[struct{ OCRText string }](t, out, 200).OCRText
	}

	if upload(true) != "" {
		t.Fatal("offered OCR text to a guest")
	}
	requireClubAccount(t, f, 703)
	if upload(false) != "" {
		t.Fatal("returned OCR text without opting in")
	}
	if text := upload(true); !strings.Contains(text, "Итого 200") || strings.Contains(text, "client@example.org") {
		t.Fatalf("OCR text was missing or unredacted: %q", text)
	}
	qr.Store(true)
	if upload(true) != "" {
		t.Fatal("offered AI OCR fallback for a QR receipt")
	}
}
