package httpapi_test

import (
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestBankMonthRequiresMatchingStatementAndCurrentRevision(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/bank-imports"
	const summaryPath = "/api/v1/cars/1/summary?month=2026-11"
	const reconciliation = `{"month":"2026-11","revision":0}`
	const body = `{"items":[` + bankItem + `],"reconciliation":` + reconciliation + `}`
	post := func(key, input string) *httptest.ResponseRecorder {
		return request(api, "POST", path, input, cookie, "Idempotency-Key", key)
	}
	summary := func() domain.Summary {
		t.Helper()
		return response[domain.Summary](t, request(api, "GET", summaryPath, "", cookie), 200)
	}
	history := func() domain.BankHistory {
		t.Helper()
		return response[domain.BankHistory](t, request(api, "GET", path+"?from=2026-11-01&to=2026-11-30", "", cookie), 200)
	}
	for _, bad := range []string{
		strings.Replace(body, "tbank", "notice", 1),
		strings.Replace(body, "2026-11-07", "2026-10-07", 1),
		strings.Replace(body, `"revision":0`, `"revision":-1`, 1),
		strings.Replace(body, `,"revision":0`, "", 1),
		strings.Replace(body, reconciliation, `{"month":"2026-13","revision":0}`, 1),
		strings.Replace(body, reconciliation, `{"month":"9999-01","revision":0}`, 1),
		strings.Replace(body, bankItem, "", 1),
	} {
		requireStatus(t, post("check", bad), 400)
	}
	if got := summary(); got.EntryCount != 0 || got.ReconciledAt != "" {
		t.Fatalf("invalid request changed month: %+v", got)
	}

	result := response[domain.BankResult](t, post("check", body), 200)
	if got := summary(); result.Batch.ReconciledMonth != "2026-11" || got.ReconciledAt == "" || got.ReconciledAt != result.Batch.CreatedAt {
		t.Fatalf("missing mark: %+v, %+v", got, result)
	}
	if replay := response[domain.BankResult](t, post("check", body), 200); replay != result {
		t.Fatalf("different result on replay: %+v", replay)
	}
	requireErrorCode(t, post("check", bankBody), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, post("stale", body), 400, "validation_error", "revision")
	h := history()
	if h.Last == nil || *h.Last != result.Batch || h.MonthRevisions["2026-11"] <= 0 || len(h.Entries) != 1 {
		t.Fatalf("incorrect history: %+v", h)
	}
	markOnly := func(fingerprint string) string {
		return fmt.Sprintf(`{"items":[],"reconciliation":{"month":"2026-11","revision":%d,"existingFingerprint":%q}}`,
			h.MonthRevisions["2026-11"], fingerprint)
	}
	requireErrorCode(t, post("again", markOnly(strings.Repeat("f", 64))), 400, "validation_error", "existingFingerprint")
	again := response[domain.BankResult](t, post("again", markOnly(h.Entries[0].Fingerprint)), 200)
	if again.Batch.ReconciledMonth != "2026-11" || again.Batch.Imported != 0 || again.Batch.Linked != 0 {
		t.Fatalf("duplicated purchase: %+v", again)
	}
	undo := fmt.Sprintf("%s/%d", path, again.Batch.ID)
	requireStatus(t, request(api, "DELETE", undo, "", cookie), 204)
	requireStatus(t, request(api, "DELETE", undo, "", cookie), 204)
	if got := summary(); got.EntryCount != 1 || got.ReconciledAt != "" {
		t.Fatalf("undo lost original purchase or resurrected an old mark: %+v", got)
	}
	requireStatus(t, post("check", body), 400)
	requireStatus(t, post("again", markOnly(h.Entries[0].Fingerprint)), 400)
	if got := summary(); got.EntryCount != 1 || got.ReconciledAt != "" {
		t.Fatalf("retry restored canceled reconciliation: %+v", got)
	}
}
