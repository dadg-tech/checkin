package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const bankItem = `{"fingerprint":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef","bank":"tbank","date":"2026-11-07","time":"13:47:55","amountKopecks":285050,"merchant":"Татнефть","category":"fuel","remember":true}`
const bankBody = `{"items":[` + bankItem + `]}`

func TestBankImportHistoryReplayAndUndo(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/bank-imports"
	post := func(body string) *httptest.ResponseRecorder {
		return request(api, "POST", path, body, cookie, "Idempotency-Key", "november")
	}
	history := func(query string) domain.BankHistory {
		t.Helper()
		w := request(api, "GET", path+query, "", cookie)
		if w.Header().Get("Cache-Control") != "no-store" {
			t.Fatal("bank history is cacheable")
		}
		return response[domain.BankHistory](t, w, 200)
	}
	before := history("")
	if before.Entries == nil || before.Rules == nil || before.Last != nil {
		t.Fatalf("invalid initial history: %+v", before)
	}
	saved := response[domain.BankResult](t, post(bankBody), 200)
	if saved.Batch.ID <= 0 || saved.Batch.Imported != 1 || saved.Batch.Linked != 0 || saved.Skipped != 0 {
		t.Fatalf("unexpected import: %+v", saved)
	}
	if retry := response[domain.BankResult](t, post(bankBody), 200); retry != saved {
		t.Fatalf("replay changed the result: %+v", retry)
	}
	duplicate := response[domain.BankResult](t, request(api, "POST", path, bankBody, cookie, "Idempotency-Key", "another-file"), 200)
	if duplicate.Skipped != 1 || duplicate.Batch.Imported != 0 || duplicate.Batch.Linked != 0 {
		t.Fatalf("same operation in a different file: %+v", duplicate)
	}
	requireErrorCode(t, post(strings.Replace(bankBody, "285050", "285051", 1)), 400, "validation_error", "Idempotency-Key")
	requireErrorCode(t, request(api, "POST", "/api/v1/cars/1/expenses", fuelExpense, cookie, "Idempotency-Key", "november"), 400, "validation_error", "Idempotency-Key")

	for _, q := range []string{"", "?from=2026-12-01&to=2026-12-31"} {
		h := history(q)
		if h.Last == nil || h.Last.ID != saved.Batch.ID || len(h.Entries) != 0 || len(h.Rules) != 1 {
			t.Fatalf("expected metadata only, got %+v", h)
		}
	}
	const rangeQuery = "?from=2026-11-07&to=2026-11-07"
	h := history(rangeQuery)
	if len(h.Entries) != 1 || h.Entries[0].ExpenseID <= 0 || h.Entries[0].Merchant != "Татнефть" ||
		h.Entries[0].Time != "13:47:55" || h.Entries[0].AmountKopecks != 285050 || h.Entries[0].Category != domain.Fuel {
		t.Fatalf("wrong reconciliation rows: %+v", h)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-11", "", cookie), 285050, 1, 1, 0)
	undo := fmt.Sprintf("%s/%d", path, saved.Batch.ID)
	requireStatus(t, request(api, "DELETE", undo, "", cookie), 204)
	requireErrorCode(t, post(bankBody), 400, "validation_error", "Idempotency-Key")
	if h := history(rangeQuery); h.Last != nil || len(h.Entries) != 0 {
		t.Fatalf("undo left a current batch or expense: %+v", h)
	}
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-11", "", cookie), 0, 0, 0, 0)
}

func TestBankImportSupportsNewStatementBanks(t *testing.T) {
	t.Parallel()
	for i, bank := range []string{"vtb", "ozon", "yandex_pay", "raiffeisen"} {
		t.Run(bank, func(t *testing.T) {
			t.Parallel()
			api := openGarage(t, t.TempDir(), devConfig(), "").handler
			cookie := devLogin(t, api)
			const path = "/api/v1/cars/1/bank-imports"
			const rangeQuery = "?from=2026-11-01&to=2026-11-30"
			fingerprint := fmt.Sprintf("%064x", i+1)
			item := fmt.Sprintf(`{"fingerprint":"%s","bank":"%s","date":"2026-11-07","time":"13:47:55","amountKopecks":285050,"merchant":"Татнефть","category":"fuel"}`, fingerprint, bank)
			body := `{"items":[` + item + `]}`
			post := func(key, input string) domain.BankResult {
				t.Helper()
				return response[domain.BankResult](t, request(api, "POST", path, input, cookie, "Idempotency-Key", key), 200)
			}
			first := post("first", `{"items":[`+item+`],"reconciliation":{"month":"2026-11","revision":0}}`)
			if first.Batch.Imported != 1 || first.Batch.Linked != 0 || first.Skipped != 0 || first.Batch.ReconciledMonth != "2026-11" {
				t.Fatalf("unexpected import: %+v", first)
			}
			duplicate := post("duplicate", body)
			if duplicate.Batch.Imported != 0 || duplicate.Skipped != 1 || duplicate.Batch.ID == first.Batch.ID {
				t.Fatalf("same operation in a different file: %+v", duplicate)
			}
			history := response[domain.BankHistory](t, request(api, "GET", path+rangeQuery, "", cookie), 200)
			if len(history.Entries) != 1 || history.Entries[0].Bank != bank || history.Entries[0].Fingerprint != fingerprint {
				t.Fatalf("wrong history: %+v", history)
			}
			if got := response[domain.Summary](t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-11", "", cookie), 200); got.ReconciledAt == "" {
				t.Fatalf("month was not marked reconciled: %+v", got)
			}
			requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, first.Batch.ID), "", cookie), 204)
			if got := response[domain.BankHistory](t, request(api, "GET", path+rangeQuery, "", cookie), 200); got.Last != nil || len(got.Entries) != 0 {
				t.Fatalf("undo left imported records: %+v", got)
			}
			if got := response[domain.Summary](t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-11", "", cookie), 200); got.ReconciledAt != "" {
				t.Fatalf("undo left reconciled month: %+v", got)
			}
		})
	}
}

func TestBankImportsRequireOwnedCarAndSameOrigin(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	other := loginAs(t, api, ownerID+1)
	for _, op := range []struct{ method, path string }{
		{"GET", "/api/v1/cars/1/bank-imports"},
		{"POST", "/api/v1/cars/1/bank-imports"},
		{"DELETE", "/api/v1/cars/1/bank-imports/1"},
	} {
		requireStatus(t, request(api, op.method, op.path, "", nil), http.StatusUnauthorized)
		requireStatus(t, request(api, op.method, op.path, "", other), http.StatusNotFound)
		if op.method != "GET" {
			requireErrorCode(t, request(api, op.method, op.path, "", owner, "Origin", "https://other.example", "Sec-Fetch-Site", "cross-site"), 403, "forbidden_origin", "")
		}
	}
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	second := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Вторая"}`, owner), 201)
	secondPath := fmt.Sprintf("%s/%d/bank-imports", carsPath, second.Car.ID)
	const firstPath = "/api/v1/cars/1/bank-imports"
	post := func(path string) domain.BankResult {
		return response[domain.BankResult](t, request(api, "POST", path, bankBody, owner, "Idempotency-Key", "same"), 200)
	}
	first := post(firstPath)
	const month = "?from=2026-11-01&to=2026-11-30"
	original := response[domain.BankHistory](t, request(api, "GET", firstPath+month, "", owner), 200)
	if len(original.Entries) != 1 {
		t.Fatalf("expected one expense: %+v", original)
	}
	// The first row is valid. The invalid link must roll back that row and its saved rule.
	mixed := fmt.Sprintf(`{"items":[%s,{"fingerprint":"%064x","bank":"notice","date":"2026-11-07","amountKopecks":285050,"merchant":"Татнефть","category":"fuel","linkExpenseId":%d}]}`, bankItem, 1, original.Entries[0].ExpenseID)
	requireErrorCode(t, request(api, "POST", secondPath, mixed, owner, "Idempotency-Key", "same"), 400, "validation_error", "linkExpenseId")
	if h := response[domain.BankHistory](t, request(api, "GET", secondPath+month, "", owner), 200); h.Last != nil || len(h.Entries) != 0 || len(h.Rules) != 0 {
		t.Fatalf("foreign or partially written batch: %+v", h)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", secondPath, first.Batch.ID), "", owner), 404)
	if got := post(secondPath); got.Batch.ID == first.Batch.ID || got.Batch.Imported != 1 {
		t.Fatalf("another car reused the same batch or fingerprint: %+v", got)
	}
}

func TestBankImportValidationAndLimits(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/bank-imports"
	for _, query := range []string{
		"from=&to=", "from=2026-01-01", "to=2026-01-01", "from=2026-02-29&to=2026-03-01",
		"from=2025-05-05&to=2025-05-04", "from=2024-01-01&to=2026-01-01",
		"from=2025-01-01&from=2025-02-01&to=2025-03-01",
	} {
		requireStatus(t, request(api, "GET", path+"?"+query, "", cookie), 400)
	}
	requireStatus(t, request(api, "GET", path+"?from=2024-01-01&to=2025-12-31", "", cookie), 200)
	requireStatus(t, request(api, "DELETE", path+"/0", "", cookie), 400)
	post := func(key, body string) *httptest.ResponseRecorder {
		return request(api, "POST", path, body, cookie, "Idempotency-Key", key)
	}
	for _, key := range []string{"", "  ", strings.Repeat("x", 129)} {
		requireErrorCode(t, post(key, bankBody), 400, "validation_error", "Idempotency-Key")
	}
	for _, invalid := range []string{
		`{"items":[]}`, `{"items":[null]}`, `{"items":[` + bankItem + `],"statement":"raw"}`,
		strings.Replace(bankBody, `"remember":true`, `"card":"*0000"`, 1),
		strings.Replace(bankBody, `"remember":true`, `"linkExpenseId":null`, 1),
		strings.Replace(bankBody, "Татнефть", "Мир *1234 Баланс 1482 ₽", 1),
		strings.Replace(bankBody, "285050", "2850.5", 1),
		strings.Replace(bankBody, "tbank", "unknown", 1),
		strings.Replace(bankBody, "0123456789abcdef", "broken", 1),
		`{"items":[` + bankItem + `,` + strings.Replace(bankItem, "285050", "-20", 1) + `]}`,
	} {
		requireStatus(t, post("batch", invalid), 400)
	}
	requireErrorCode(t, post("batch", bankBody+strings.Repeat(" ", 1<<20)), 413, "body_too_large", "")
	requireSummary(t, request(api, "GET", "/api/v1/cars/1/summary?month=2026-11", "", cookie), 0, 0, 0, 0)

	items := make([]string, 501)
	for i := range items {
		items[i] = fmt.Sprintf(`{"bank":"alfa","fingerprint":"%064x","date":"2026-11-07","amountKopecks":%d,"merchant":"Паркинг","category":"parking"}`, i+1, i+1)
	}
	requireErrorCode(t, post("batch", `{"items":[`+strings.Join(items, ",")+`]}`), 400, "validation_error", "items")
	result := response[domain.BankResult](t, post("batch", `{"items":[`+strings.Join(items[:500], ",")+`]}`), 200)
	if result.Batch.Imported != 500 {
		t.Fatalf("a full batch should fit in one request: %+v", result)
	}
}

func TestBankImportMileageAndUndo(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/bank-imports"
	withMileage := strings.Replace(bankBody, `"remember":true`, `"remember":true,"odometerKm":78500`, 1)
	result := response[domain.BankResult](t, request(api, "POST", path, withMileage, cookie,
		"Idempotency-Key", "mileage"), http.StatusOK)
	history := response[domain.BankHistory](t, request(api, "GET", path+"?from=2026-11-07&to=2026-11-07", "", cookie), http.StatusOK)
	if len(history.Entries) != 1 {
		t.Fatalf("missing expense: %+v", history)
	}
	expensePath := fmt.Sprintf("/api/v1/cars/1/expenses/%d", history.Entries[0].ExpenseID)
	expense := response[testExpense](t, request(api, "GET", expensePath, "", cookie), http.StatusOK)
	if expense.OdometerKm == nil || *expense.OdometerKm != 78500 {
		t.Fatalf("incorrect mileage: %+v", expense)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, result.Batch.ID), "", cookie), http.StatusNoContent)
	requireStatus(t, request(api, "GET", expensePath, "", cookie), http.StatusNotFound)
}

func TestBankImportLinksNextDayInboundEmailReceiptAfterArchive(t *testing.T) {
	t.Parallel()
	garage, db := openInboundGarage(t, nil)
	api := garage.handler
	owner := devLogin(t, api)
	if err := db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	user, err := db.UserByTelegram(t.Context(), ownerID)
	if err != nil {
		t.Fatal(err)
	}
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	inboundPath := path + "/inbound-email"
	now := time.Now()
	scope := domain.CarScope{CarID: carID, UserID: user.ID, ActorID: user.ID}
	const alias = "chk-bank"
	if _, err := db.IssueInboundEmailAlias(t.Context(), scope, alias, now); err != nil {
		t.Fatal(err)
	}
	input := store.InboundEmailDraftInput{
		CarID: carID, UserID: user.ID, LocalPart: alias, Fingerprint: "email", Date: "2026-11-06",
		AmountKopecks: 285050, Merchant: "Татнефть", Category: domain.Fuel, SourceLabel: "ОФД",
	}
	newEmail := func(input store.InboundEmailDraftInput) store.InboundEmailDraft {
		t.Helper()
		draft, created, err := db.CreateInboundEmailDraft(t.Context(), input, now)
		if err != nil || !created {
			t.Fatalf("create email draft %s: created=%t, err=%v", input.Fingerprint, created, err)
		}
		return draft
	}
	email := newEmail(input)
	input.Fingerprint = "linked-email"
	linked := newEmail(input)
	input.Fingerprint = "notice"
	notice, _, err := db.CreateBankNoticeDraft(t.Context(), input, now)
	if err != nil {
		t.Fatal(err)
	}
	confirm := func(draft store.InboundEmailDraft, body string, status int) int64 {
		t.Helper()
		url := fmt.Sprintf("%s/drafts/%d/confirm", inboundPath, draft.ID)
		return response[testExpense](t, request(api, "POST", url, body, owner), status).ID
	}
	const manualBody = `{"date":"2026-11-06","amountKopecks":285050,"category":"fuel"}`
	linkedExpense := response[testExpense](t, request(api, "POST", path+"/expenses", manualBody, owner), http.StatusCreated).ID
	if got := confirm(linked, fmt.Sprintf(`{"linkExpenseId":%d}`, linkedExpense), http.StatusOK); got != linkedExpense {
		t.Fatalf("confirmed expense = %d, want %d", got, linkedExpense)
	}
	emailExpense := confirm(email, "", http.StatusCreated)
	noticeExpense := confirm(notice, "", http.StatusCreated)
	requireStatus(t, request(api, "POST", path+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", path+"/unarchive", "", owner), http.StatusNoContent)
	archived := response[inboundStatus](t, request(api, "GET", inboundPath, "", owner), http.StatusOK)
	if archived.Address != "" || len(archived.PendingDrafts) != 0 {
		t.Fatalf("inbound status after restore: %+v", archived)
	}
	address := response[inboundAddress](t, request(api, "POST", inboundPath, `{}`, owner), http.StatusCreated).Address
	input.LocalPart, _, _ = strings.Cut(address, "@")
	input.Fingerprint = "fresh-email"
	fresh := newEmail(input)
	forgedBody := strings.TrimSuffix(manualBody, "}") + fmt.Sprintf(`,"externalTransactionId":"email-receipt:%d"}`, fresh.ID)
	forgedExpense := response[testExpense](t, request(api, "POST", path+"/expenses", forgedBody, owner), http.StatusCreated).ID
	freshExpense := confirm(fresh, "", http.StatusCreated)

	bankPath := path + "/bank-imports"
	history := response[domain.BankHistory](t, request(api, "GET", bankPath+"?from=2026-11-06&to=2026-11-07", "", owner), http.StatusOK)
	wantReceipts := map[int64]bool{emailExpense: true, linkedExpense: true, noticeExpense: false, forgedExpense: false, freshExpense: true}
	if len(history.Entries) != 5 {
		t.Fatalf("incorrect receipt provenance: %+v", history.Entries)
	}
	for _, entry := range history.Entries {
		if want, ok := wantReceipts[entry.ExpenseID]; !ok || entry.Receipt != want {
			t.Fatalf("incorrect receipt provenance: %+v", entry)
		}
	}
	link := func(expenseID int64, key string) *httptest.ResponseRecorder {
		t.Helper()
		item := strings.Replace(bankItem, "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef", fmt.Sprintf("%064x", expenseID), 1)
		body := `{"items":[` + strings.TrimSuffix(item, "}") + fmt.Sprintf(`,"linkExpenseId":%d}]}`, expenseID)
		return request(api, "POST", bankPath, body, owner, "Idempotency-Key", key)
	}
	requireErrorCode(t, link(noticeExpense, "notice"), http.StatusBadRequest, "validation_error", "linkExpenseId")
	requireErrorCode(t, link(forgedExpense, "forged"), http.StatusBadRequest, "validation_error", "linkExpenseId")
	for _, expenseID := range []int64{emailExpense, linkedExpense} {
		result := response[domain.BankResult](t, link(expenseID, fmt.Sprint(expenseID)), http.StatusOK)
		if result.Batch.Linked != 1 || result.Batch.Imported != 0 {
			t.Fatalf("email receipt %d did not link: %+v", expenseID, result)
		}
	}
	requireSummary(t, request(api, "GET", path+"/summary?month=2026-11", "", owner), 1425250, 5, 5, 0)
}
