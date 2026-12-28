package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/receipts"
)

type receiptErrorEnvelope struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
		Field   string `json:"field"`
	} `json:"error"`
}

type receiptRecognizerFunc func(context.Context, []byte) (receipts.Draft, error)

func (f receiptRecognizerFunc) Recognize(ctx context.Context, data []byte) (receipts.Draft, error) {
	return f(ctx, data)
}

func TestReceiptRecognitionReturnsPrivateUnsavedDraft(t *testing.T) {
	t.Parallel()
	const path = "/api/v1/cars/1/receipts/recognize"
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	identity := auth.New(garage.db, devConfig())
	t.Cleanup(identity.Close)
	image := []byte{0xff, 0xd8, 0xff, 0xe0}
	amount, date := domain.Kopecks(123450), "2026-12-11"
	calls := 0
	handler := httpapi.New(garage.db, identity, httpapi.Config{
		DataDir: dir,
		ReceiptRecognizer: receiptRecognizerFunc(func(_ context.Context, data []byte) (receipts.Draft, error) {
			calls++
			if !bytes.Equal(data, image) {
				return receipts.Draft{}, receipts.ErrInvalidImage
			}
			return receipts.Draft{AmountKopecks: &amount, Date: &date}, nil
		}),
	})

	requireStatus(t, multipartRequest(t, handler, path, nil, "file", "receipt.jpg", image, nil), http.StatusUnauthorized)
	if calls != 0 {
		t.Fatalf("recognizer accepted an unauthenticated request")
	}

	cookie := devLogin(t, handler)
	recorder := multipartRequest(t, handler, path, cookie, "file", "receipt.jpg", image, nil)
	draft := response[receipts.Draft](t, recorder, http.StatusOK)
	if calls != 1 || draft.AmountKopecks == nil || *draft.AmountKopecks != amount || draft.Date == nil || *draft.Date != date {
		t.Fatalf("recognition response = %+v, recognizer calls = %d", draft, calls)
	}
	if got := recorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	items := response[expensesList](t, request(handler, "GET", "/api/v1/cars/1/expenses?month=2026-12", "", cookie), http.StatusOK)
	if len(items.Items) != 0 {
		t.Fatalf("recognition persisted a draft: %+v", items.Items)
	}
	if _, err := os.Stat(filepath.Join(dir, "uploads")); !os.IsNotExist(err) {
		t.Fatalf("recognition created uploads folder or could not check it: %v", err)
	}

	requireStatus(t, multipartRequest(t, handler, path, cookie, "file", "invalid.jpg", []byte("invalid"), nil), http.StatusUnprocessableEntity)
	requireStatus(t, multipartRequest(t, handler, path, cookie, "file", "large.jpg", make([]byte, domain.MaxAttachmentBytes+1), nil), http.StatusRequestEntityTooLarge)
	requireStatus(t, multipartRequest(t, garage.handler, path, cookie, "file", "receipt.jpg", image, nil), http.StatusServiceUnavailable)
}

func TestReceiptRecognitionRejectsBankStatementPDF(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	document := []byte("%PDF-1.4\n1 0 obj\nstream\nBT (Выписка по счёту) Tj (Дата 15.10.2026) Tj (Итого 2900,50) Tj ET\nendstream\nendobj\n%%EOF")
	w := multipartRequest(t, api, "/api/v1/cars/1/receipts/recognize", cookie, "file", "document.pdf", document, nil)
	requireErrorCode(t, w, 422, "bank_statement", "file")
}

func TestReceiptRecognitionAcceptsSingleBankReceiptAndOFDPDF(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	receipt := []byte("%PDF-1.4\n1 0 obj\nstream\nBT\n" +
		"(Квитанция) Tj\n(Т-Банк) Tj\n(Дата операции: 10.12.2026 12:34) Tj\n" +
		"(Сумма операции: 2 350,40 ₽) Tj\n(Получатель: TATNEFT AZS 147) Tj\nET\nendstream\nendobj\n%%EOF")
	w := multipartRequest(t, api, "/api/v1/cars/1/receipts/recognize", cookie, "file", "tinkoff_receipt.pdf", receipt, nil)
	draft := response[receipts.Draft](t, w, http.StatusOK)
	if draft.AmountKopecks == nil || *draft.AmountKopecks != 235040 || draft.Date == nil || *draft.Date != "2026-12-10" {
		t.Fatalf("single bank receipt draft = %+v", draft)
	}
	ofd := []byte("%PDF-1.4\n1 0 obj\nstream\nBT\n" +
		"(Кассовый чек) Tj\n(Платформа ОФД) Tj\n(Дата чека: 10.12.2026 14:32) Tj\n" +
		"(АИ-95-К5 ЕВРО) Tj\n(42.50 л x 58.20 = 2 473.50) Tj\n(ИТОГ = 2 473.50) Tj\nET\nendstream\nendobj\n%%EOF")
	w = multipartRequest(t, api, "/api/v1/cars/1/receipts/recognize", cookie, "file", "ofd_cheque.pdf", ofd, nil)
	draft = response[receipts.Draft](t, w, http.StatusOK)
	if draft.AmountKopecks == nil || *draft.AmountKopecks != 247350 || len(draft.Items) != 1 ||
		draft.Items[0].Category != domain.Fuel || draft.Items[0].LitersML == nil || *draft.Items[0].LitersML != 42500 {
		t.Fatalf("OFD receipt draft = %+v", draft)
	}
}

func TestParseReceiptQR(t *testing.T) {
	t.Parallel()
	const path = "/api/v1/cars/1/receipts/parse-qr"
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	api := garage.handler

	requireStatus(t, request(api, http.MethodPost, path, `{"text":"t=20261210T1734&s=1234.56&n=1"}`, nil), http.StatusUnauthorized)

	cookie := devLogin(t, api)
	requireStatus(t, request(api, http.MethodGet, path, "", cookie), http.StatusMethodNotAllowed)
	requireStatus(t, request(api, http.MethodPost, path, `{"text":"t=20261210T1734&s=1234.56&n=1"}`, cookie, "Origin", "https://other.example"), http.StatusForbidden)

	okRecorder := request(api, http.MethodPost, path, `{"text":"t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1"}`, cookie)
	requireStatus(t, okRecorder, http.StatusOK)
	if got := okRecorder.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
	var gotBody map[string]any
	if err := json.Unmarshal(okRecorder.Body.Bytes(), &gotBody); err != nil {
		t.Fatalf("decode ok response: %v", err)
	}
	if gotBody["amountKopecks"] != float64(123456) || gotBody["date"] != "2026-12-10" || gotBody["source"] != "qr" ||
		gotBody["ofdFiscalKey"] != "9960440300123456:12345:987654321" || len(gotBody) != 4 {
		t.Fatalf("unexpected parse-qr body: %s", okRecorder.Body.String())
	}

	items := response[expensesList](t, request(api, http.MethodGet, "/api/v1/cars/1/expenses?month=2026-12", "", cookie), http.StatusOK)
	if len(items.Items) != 0 {
		t.Fatalf("parse-qr persisted an expense: %+v", items.Items)
	}
	if _, err := os.Stat(filepath.Join(dir, "uploads")); !os.IsNotExist(err) {
		t.Fatalf("parse-qr created uploads dir: %v", err)
	}

	invalidCases := []struct {
		name string
		body string
	}{
		{name: "empty text", body: `{"text":""}`},
		{name: "missing text field", body: `{}`},
		{name: "unrelated url", body: `{"text":"https://example.com/?t=20261210T1734&s=100"}`},
		{name: "refund operation n=2", body: `{"text":"t=20261210T1734&s=100.00&n=2"}`},
		{name: "duplicate t", body: `{"text":"t=20261210T1734&t=20261211T1734&s=100.00"}`},
		{name: "zero amount", body: `{"text":"t=20261210T1734&s=0.00"}`},
		{name: "invalid date", body: `{"text":"t=20260229T1734&s=100.00"}`},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			rec := request(api, http.MethodPost, path, tc.body, cookie)
			errBody := response[receiptErrorEnvelope](t, rec, http.StatusUnprocessableEntity)
			if errBody.Error.Code != "invalid_receipt_qr" || errBody.Error.Field != "text" {
				t.Fatalf("unexpected 422 body: %+v", errBody)
			}
		})
	}

	jsonErrors := []struct {
		name string
		body string
		want int
		code string
	}{
		{name: "malformed json", body: `{bad`, want: http.StatusBadRequest, code: "invalid_json"},
		{name: "unknown field", body: `{"text":"t=20261210T1734&s=100","extra":1}`, want: http.StatusBadRequest, code: "invalid_json"},
		{name: "null text", body: `{"text":null}`, want: http.StatusBadRequest, code: "validation_error"},
		{name: "non-string text", body: `{"text":123}`, want: http.StatusBadRequest, code: "validation_error"},
		{name: "oversize json body", body: `{"text":"` + strings.Repeat("a", 65<<10) + `"}`, want: http.StatusRequestEntityTooLarge, code: "body_too_large"},
	}
	for _, tc := range jsonErrors {
		t.Run(tc.name, func(t *testing.T) {
			rec := request(api, http.MethodPost, path, tc.body, cookie)
			errBody := response[receiptErrorEnvelope](t, rec, tc.want)
			if errBody.Error.Code != tc.code {
				t.Fatalf("error code = %q, want %q (%s)", errBody.Error.Code, tc.code, rec.Body.String())
			}
		})
	}
}

func TestParseReceiptQRDeduplicatesFiscalKey(t *testing.T) {
	t.Parallel()
	const expensesPath = "/api/v1/cars/1/expenses"
	const qrPath = "/api/v1/cars/1/receipts/parse-qr"
	const qr = "t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1"
	const key = "9960440300123456:12345:987654321"
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)

	first := request(api, http.MethodPost, expensesPath,
		`{"category":"other","amountKopecks":123456,"date":"2026-12-10","source":"qr","ofdFiscalKey":"`+key+`"}`, cookie)
	requireStatus(t, first, http.StatusCreated)
	var created struct {
		ID           int64  `json:"id"`
		OFDFiscalKey string `json:"ofdFiscalKey"`
	}
	if err := json.Unmarshal(first.Body.Bytes(), &created); err != nil {
		t.Fatal(err)
	}
	if created.ID <= 0 || created.OFDFiscalKey != key {
		t.Fatalf("created expense = %+v body=%s", created, first.Body.String())
	}

	parsed := request(api, http.MethodPost, qrPath, `{"text":"`+qr+`"}`, cookie)
	requireStatus(t, parsed, http.StatusOK)
	var parsedBody map[string]any
	if err := json.Unmarshal(parsed.Body.Bytes(), &parsedBody); err != nil {
		t.Fatal(err)
	}
	if parsedBody["ofdFiscalKey"] != key || parsedBody["duplicateExpenseId"] != float64(created.ID) {
		t.Fatalf("parse-qr duplicate body = %s", parsed.Body.String())
	}

	replay := request(api, http.MethodPost, expensesPath,
		`{"category":"other","amountKopecks":123456,"date":"2026-12-10","source":"qr","ofdFiscalKey":"`+key+`"}`, cookie)
	requireStatus(t, replay, http.StatusOK)
	var replayed struct {
		ID int64 `json:"id"`
	}
	if err := json.Unmarshal(replay.Body.Bytes(), &replayed); err != nil {
		t.Fatal(err)
	}
	if replayed.ID != created.ID {
		t.Fatalf("replayed id = %d, want %d", replayed.ID, created.ID)
	}

	conflict := request(api, http.MethodPost, expensesPath,
		`{"category":"other","amountKopecks":999900,"date":"2026-12-10","source":"qr","ofdFiscalKey":"`+key+`"}`, cookie)
	errBody := response[receiptErrorEnvelope](t, conflict, http.StatusBadRequest)
	if errBody.Error.Code != "validation_error" || errBody.Error.Field != "ofdFiscalKey" {
		t.Fatalf("conflict body = %+v", errBody)
	}
}

func TestRecognizeReceiptQRWithoutOCR(t *testing.T) {
	t.Parallel()
	const path = "/api/v1/cars/1/receipts/recognize"
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	identity := auth.New(garage.db, devConfig())
	t.Cleanup(identity.Close)

	handler := httpapi.New(garage.db, identity, httpapi.Config{
		DataDir:           dir,
		ReceiptRecognizer: receipts.NewScanner(nil),
	})
	cookie := devLogin(t, handler)

	for _, fixture := range []string{"qr_receipt.png", "qr_receipt.jpg"} {
		photo, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", fixture))
		if err != nil {
			t.Fatal(err)
		}
		rec := multipartRequest(t, handler, path, cookie, "file", fixture, photo, nil)
		draft := response[receipts.Draft](t, rec, http.StatusOK)
		if draft.AmountKopecks == nil || *draft.AmountKopecks != 123456 ||
			draft.Date == nil || *draft.Date != "2026-12-10" || draft.Source != domain.QR {
			t.Fatalf("%s draft = %+v", fixture, draft)
		}
	}

	plain, err := os.ReadFile(filepath.Join("..", "receipts", "testdata", "receipt.png"))
	if err != nil {
		t.Fatal(err)
	}
	noQR := multipartRequest(t, handler, path, cookie, "file", "receipt.png", plain, nil)
	errBody := response[receiptErrorEnvelope](t, noQR, http.StatusServiceUnavailable)
	if errBody.Error.Code != "receipt_ocr_unavailable" {
		t.Fatalf("no-QR without OCR code = %q, want receipt_ocr_unavailable", errBody.Error.Code)
	}

	corrupt := multipartRequest(t, handler, path, cookie, "file", "bad.jpg", []byte("not-an-image"), nil)
	corruptBody := response[receiptErrorEnvelope](t, corrupt, http.StatusUnprocessableEntity)
	if corruptBody.Error.Code != "invalid_image" {
		t.Fatalf("corrupt image code = %q, want invalid_image", corruptBody.Error.Code)
	}
}
