package httpapi_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseAndWorkOrderFileSavedOnce(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	api := openGarage(t, dir, devConfig(), "").handler
	cookie := devLogin(t, api)
	const url = "/api/v1/cars/1/expenses"
	post := func(key, payload string) *httptest.ResponseRecorder {
		return multipartCompleteRequest(t, api, url, cookie,
			[]struct{ k, v string }{{"payload", payload}},
			[]multipartFile{{"file", "order.pdf", []byte("%PDF-1.4\nreceipt")}}, "Idempotency-Key", key)
	}
	const payload = `{"amountKopecks":3456700,"category":"service","source":"photo"}`
	requireStatus(t, post("visit", `{"amountKopecks":0,"category":"service"}`), http.StatusBadRequest)
	requireStatus(t, post("", payload), http.StatusBadRequest)
	if countAttachmentFiles(t, dir) != 0 {
		t.Fatal("invalid expense left a staged file")
	}
	first := response[domain.Expense](t, post("visit", payload), http.StatusCreated)
	second := response[domain.Expense](t, post("visit", payload), http.StatusOK)
	if first.ID != second.ID || first.AttachmentCount != 1 || second.AttachmentCount != 1 || countAttachmentFiles(t, dir) != 1 {
		t.Fatalf("unexpected payment or file on replay: %+v, %+v", first, second)
	}
	statusURL := url + "/creation/status"
	status := request(api, "GET", statusURL, "", cookie, "Idempotency-Key", "visit")
	recovered := response[domain.Expense](t, status, http.StatusOK)
	if recovered.ID != first.ID || recovered.AttachmentCount != 1 || status.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("unexpected recovery result: %+v", recovered)
	}
	requireStatus(t, request(api, "GET", statusURL, "", cookie, "Idempotency-Key", "unknown"), http.StatusNotFound)
	requireStatus(t, request(api, "GET", statusURL, "", cookie), http.StatusBadRequest)
	other := loginAs(t, api, 9881)
	requireStatus(t, request(api, "GET", statusURL, "", other, "Idempotency-Key", "visit"), http.StatusNotFound)
}
