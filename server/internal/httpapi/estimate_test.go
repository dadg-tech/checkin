package httpapi_test

import (
	"context"
	"fmt"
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

type quoteOCR struct {
	receiptRecognizerFunc
	text string
}

func (q quoteOCR) RecognizeText(_ context.Context, _ []byte) (string, error) {
	return q.text, nil
}

func TestRecognizeEstimateFromSavedPayment(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 421), loginAs(t, api, 422)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	other := carPath(listCars(t, api, editor)[0].ID)
	const endpoint = "/estimates/recognize"
	const payload = `{"amountKopecks":300000,"category":"service","source":"photo"}`
	pdf := []byte("%PDF-1.4\n1 0 obj\nstream\nBT (Ремонт 3000) Tj (Итого 3000) Tj ET\nendstream\nendobj\n%%EOF")
	pay := func(cookie *http.Cookie, key string) (int64, int64) {
		t.Helper()
		w := multipartCompleteRequest(t, api, car+"/expenses", cookie,
			[]struct{ k, v string }{{"payload", payload}},
			[]multipartFile{{"file", "order.pdf", pdf}}, "Idempotency-Key", key)
		expense := response[domain.Expense](t, w, 201)
		files := response[itemsResponse[domain.Attachment]](t,
			request(api, "GET", fmt.Sprintf("%s/attachments?expenseId=%d", car, expense.ID), "", cookie), 200)
		if len(files.Items) != 1 {
			t.Fatalf("unexpected attachments = %+v", files.Items)
		}
		return expense.ID, files.Items[0].ID
	}
	source := func(expenseID, attachmentID int64) string {
		return fmt.Sprintf(`{"expenseId":%d,"attachmentId":%d}`, expenseID, attachmentID)
	}
	expense, file := pay(owner, "first")
	body := source(expense, file)
	requireStatus(t, request(api, "POST", car+endpoint, body, nil), 401)
	requireStatus(t, request(api, "POST", car+endpoint, body, editor), 404)
	requireStatus(t, request(api, "POST", other+endpoint, body, editor), 404)
	requireStatus(t, request(api, "POST", car+endpoint, source(expense, 0), owner), 400)
	requireStatus(t, request(api, "POST", car+endpoint, `{"filePath":"order.pdf"}`, owner), 400)
	got := response[map[string]string](t, request(api, "POST", car+endpoint, body, owner), 200)
	if !strings.Contains(got["text"], "Ремонт 3000") {
		t.Fatalf("missing saved rows: %v", got)
	}
	grantCarEditor(t, f, carID, 421, 422)
	ownExpense, ownFile := pay(editor, "second")
	requireStatus(t, request(api, "POST", car+endpoint, body, editor), 403)
	requireStatus(t, request(api, "POST", car+endpoint, source(ownExpense, file), editor), 404)
	requireStatus(t, request(api, "POST", car+endpoint, source(ownExpense, ownFile), editor), 200)
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 600000, 2, 0, 0)
	if _, err := f.db.DB.ExecContext(t.Context(), "UPDATE attachments SET file_path = '../order.pdf' WHERE id = ?", file); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "POST", car+endpoint, body, owner), 404)
}

func TestEstimateRecognizesWorkRowsWithoutSaving(t *testing.T) {
	t.Parallel()
	const endpoint = "/api/v1/cars/1/estimates/recognize"
	const expected = "Замена масла 1 800\nИтого 1 800"
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	identity := auth.New(garage.db, devConfig())
	t.Cleanup(identity.Close)
	api := httpapi.New(garage.db, identity, httpapi.Config{
		DataDir: dir, ReceiptRecognizer: receipts.NewScanner(quoteOCR{text: expected}),
	})

	jpeg := []byte{0xff, 0xd8, 0xff, 0xe0}
	requireStatus(t, multipartRequest(t, api, endpoint, nil, "file", "a.jpg", jpeg, nil), http.StatusUnauthorized)
	cookie := devLogin(t, api)
	other := loginAs(t, api, 202)
	requireStatus(t, multipartRequest(t, api, endpoint, other, "file", "a.jpg", jpeg, nil), http.StatusNotFound)
	w := multipartRequest(t, api, endpoint, cookie, "file", "a.jpg", jpeg, nil)
	got := response[map[string]string](t, w, http.StatusOK)
	if got["text"] != expected || len(got) != 1 || w.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected estimate response %v", got)
	}
	pdf := []byte("%PDF-1.4\n1 0 obj\nstream\nBT (Ремонт 3000) Tj (Итого 3000) Tj ET\nendstream\nendobj\n%%EOF")
	w = multipartRequest(t, api, endpoint, cookie, "file", "смета.pdf", pdf, nil)
	if got := response[map[string]string](t, w, http.StatusOK); !strings.Contains(got["text"], "Ремонт 3000") {
		t.Fatalf("missing PDF rows %v", got)
	}
	w = multipartRequest(t, api, endpoint, cookie, "file", "a.pdf", []byte(strings.ReplaceAll(string(pdf), "Ремонт", "Выписка по счёту")), nil)
	requireErrorCode(t, w, 422, "bank_statement", "file")
	w = multipartRequest(t, api, endpoint, cookie, "file", "a.jpg", []byte("not an image"), nil)
	requireErrorCode(t, w, 422, "invalid_attachment", "file")

	items := response[expensesList](t, request(api, "GET", "/api/v1/cars/1/expenses?month=2026-12", "", cookie), http.StatusOK)
	if len(items.Items) != 0 {
		t.Fatal("estimate created an expense")
	}
	if _, err := os.Stat(filepath.Join(dir, "uploads")); !os.IsNotExist(err) {
		t.Fatalf("unexpected upload directory, error = %v", err)
	}
}
