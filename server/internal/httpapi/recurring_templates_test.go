package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestRecurringTemplateConfirmAndSkip(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}
	const body = `{"name":"Стоянка","category":"parking","amountKopecks":125000,"recurrenceKind":"monthly","recurrenceDay":31}`
	template := response[domain.ExpenseTemplate](t, call("POST", "/templates", body), http.StatusCreated)
	if template.NextDueDate == nil || *template.NextDueDate < domain.Today() {
		t.Fatalf("next due date = %v", template.NextDueDate)
	}
	ctx := t.Context()
	if _, err := garage.db.DB.ExecContext(ctx, "UPDATE expense_templates SET next_due_date = '2024-01-31' WHERE id = ?", template.ID); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/templates/%d", template.ID)
	const first = `{"dueDate":"2024-01-31"}`
	requireErrorCode(t, call("POST", path+"/confirm", first), 400, "validation_error", "Idempotency-Key")
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			responses <- call("POST", path+"/confirm", first, "Idempotency-Key", "confirm-parking")
		}()
	}
	a, b := <-responses, <-responses
	if a.Code == http.StatusOK {
		a, b = b, a
	}
	type confirmation struct {
		ExpenseID int64 `json:"expenseId"`
	}
	saved := response[confirmation](t, a, http.StatusCreated)
	replay := response[confirmation](t, b, http.StatusOK)
	if saved.ExpenseID == 0 || replay != saved {
		t.Fatalf("created = %+v, replay = %+v", saved, replay)
	}
	requireErrorCode(t, call("POST", path+"/confirm", first, "Idempotency-Key", "another-key"), 409, "template_occurrence_unavailable", "dueDate")
	requireErrorCode(t, call("POST", path+"/confirm", `{"dueDate":"2024-02-29"}`, "Idempotency-Key", "confirm-parking"), 409, "idempotency_conflict", "Idempotency-Key")
	for _, body := range []string{"", "{}", `{"dueDate":null}`, `{"dueDate":"2024-02-30"}`, `{"dueDate":"2024-03-31"}`} {
		requireErrorCode(t, call("POST", path+"/skip", body), 400, "validation_error", "dueDate")
	}
	stale := response[domain.ExpenseTemplate](t, call("POST", path+"/skip", first), http.StatusOK)
	if stale.NextDueDate == nil || *stale.NextDueDate != "2024-02-29" {
		t.Fatalf("stale skip advanced the schedule: %+v", stale)
	}
	updated := response[domain.ExpenseTemplate](t, call("POST", path+"/skip", `{"dueDate":"2024-02-29"}`), http.StatusOK)
	if updated.NextDueDate == nil || *updated.NextDueDate != "2024-03-31" ||
		updated.LastConfirmedDate == nil || *updated.LastConfirmedDate != domain.Today() || updated.UseCount != 1 {
		t.Fatalf("updated template = %+v", updated)
	}
	skipReplay := response[domain.ExpenseTemplate](t, call("POST", path+"/skip", `{"dueDate":"2024-02-29"}`), http.StatusOK)
	if skipReplay.NextDueDate == nil || *skipReplay.NextDueDate != *updated.NextDueDate {
		t.Fatalf("skip replay advanced the schedule: %+v", skipReplay)
	}
	var count int
	var amount domain.Kopecks
	var day string
	if err := garage.db.DB.QueryRowContext(ctx, `SELECT COUNT(*), SUM(amount_kopecks), MIN(entry_date)
		FROM expenses WHERE car_id = 1`).Scan(&count, &amount, &day); err != nil || count != 1 || amount != 125000 || day != "2024-01-31" {
		t.Fatalf("expenses = %d, %d, %q, %v", count, amount, day, err)
	}
}

func TestRecurringTemplateScheduleReenabledAfterProcessing(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	now := time.Now()
	for _, action := range []string{"confirm", "skip"} {
		t.Run(action, func(t *testing.T) {
			call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
				return request(garage.handler, method, "/api/v1/cars/1/templates"+path, body, cookie, headers...)
			}
			schedule := fmt.Sprintf(`{"recurrenceKind":"monthly","recurrenceDay":%d}`, now.Day())
			body := fmt.Sprintf(`{"name":"Стоянка","category":"parking","amountKopecks":50000,"recurrenceKind":"monthly","recurrenceDay":%d}`, now.Day())
			template := response[domain.ExpenseTemplate](t, call("POST", "", body), http.StatusCreated)
			path := fmt.Sprintf("/%d", template.ID)
			due := now.Format(time.DateOnly)
			status := http.StatusOK
			if action == "confirm" {
				status = http.StatusCreated
			}
			response[map[string]any](t, call("POST", path+"/"+action, fmt.Sprintf(`{"dueDate":%q}`, due), "Idempotency-Key", "process"), status)
			response[domain.ExpenseTemplate](t, call("PATCH", path, `{"recurrenceKind":""}`), http.StatusOK)
			reenabled := response[domain.ExpenseTemplate](t, call("PATCH", path, schedule), http.StatusOK)
			if reenabled.NextDueDate == nil || *reenabled.NextDueDate <= due {
				t.Fatalf("re-enabled schedule reopened processed date %s: %+v", due, reenabled)
			}
		})
	}
}

func TestRecurringTemplatePostponeKeepsSchedule(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1/templates"+path, body, cookie, headers...)
	}
	now := time.Now()
	due := now.AddDate(0, 0, -1)
	template := response[domain.ExpenseTemplate](t, call("POST", "", fmt.Sprintf(
		`{"name":"Policy","category":"insurance","amountKopecks":1000,"recurrenceKind":"yearly","recurrenceDay":%d,"recurrenceMonth":%d}`,
		due.Day(), due.Month())), http.StatusCreated)
	day := due.Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(),
		"UPDATE expense_templates SET next_due_date = ?, last_reminded_date = ? WHERE id = ?", day, day, template.ID); err != nil {
		t.Fatal(err)
	}
	path := fmt.Sprintf("/%d", template.ID)
	until := now.AddDate(0, 0, 1).Format(time.DateOnly)
	payload := fmt.Sprintf(`{"postpone":{"dueDate":%q,"until":%q}}`, day, until)
	next := response[domain.ExpenseTemplate](t, call("PATCH", path, payload), http.StatusOK)
	if next.NextDueDate == nil || *next.NextDueDate != until || next.LastRemindedDate != nil ||
		next.LastConfirmedDate != nil || *next.RecurrenceDay != due.Day() || *next.RecurrenceMonth != int(due.Month()) {
		t.Fatalf("postponed template: %+v", next)
	}
	requireErrorCode(t, call("PATCH", path, payload), 409, "template_occurrence_unavailable", "dueDate")
	requireErrorCode(t, call("POST", path+"/confirm", fmt.Sprintf(`{"dueDate":%q}`, day), "Idempotency-Key", "stale"), 409, "template_occurrence_unavailable", "dueDate")
	skipped := response[domain.ExpenseTemplate](t, call("POST", path+"/skip", fmt.Sprintf(`{"dueDate":%q}`, day)), http.StatusOK)
	if skipped.NextDueDate == nil || *skipped.NextDueDate != until {
		t.Fatalf("stale skip changed postponed date: %+v", skipped)
	}
}

func TestRecurringTemplateMatchRequiresExpenseAuthorPermission(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner, editor := loginAs(t, api, 73201), loginAs(t, api, 73202)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, garage, carID, 73201, 73202)
	car := carPath(carID)
	const due = "2024-01-15"
	const payment = `{"date":"2024-01-15","category":"insurance","amountKopecks":50000}`
	ownerExpense := response[domain.Expense](t, request(api, "POST", car+"/expenses", payment, owner), http.StatusCreated)
	template := response[domain.ExpenseTemplate](t, request(api, "POST", car+"/templates",
		`{"name":"Policy","category":"insurance","amountKopecks":50000,"recurrenceKind":"yearly","recurrenceDay":15,"recurrenceMonth":1}`, editor),
		http.StatusCreated)
	if _, err := garage.db.DB.ExecContext(t.Context(), "UPDATE expense_templates SET next_due_date = ? WHERE id = ?", due, template.ID); err != nil {
		t.Fatal(err)
	}
	confirm := func(expenseID int64) *httptest.ResponseRecorder {
		body := fmt.Sprintf(`{"dueDate":%q,"existingExpenseId":%d}`, due, expenseID)
		return request(api, "POST", fmt.Sprintf("%s/templates/%d/confirm", car, template.ID), body, editor, "Idempotency-Key", "policy")
	}

	requireErrorCode(t, confirm(ownerExpense.ID), http.StatusForbidden, "forbidden", "")
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/expenses/%d", car, ownerExpense.ID), "", owner), http.StatusNoContent)
	editorExpense := response[domain.Expense](t, request(api, "POST", car+"/expenses", payment, editor), http.StatusCreated)
	saved := response[struct {
		ExpenseID int64 `json:"expenseId"`
	}](t, confirm(editorExpense.ID), http.StatusOK)
	if saved.ExpenseID != editorExpense.ID {
		t.Fatalf("linked expense = %d, want editor expense %d", saved.ExpenseID, editorExpense.ID)
	}
}

func TestRecurringTemplateConfirmationReviewsOriginalDateAndProtectsBankUndo(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string, headers ...string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1"+path, body, cookie, headers...)
	}
	batch := response[domain.BankResult](t, call("POST", "/bank-imports", bankBody, "Idempotency-Key", "statement"), http.StatusOK)
	bank := response[domain.BankHistory](t, call("GET", "/bank-imports?from=2026-11-07&to=2026-11-07", ""), http.StatusOK)
	importedID := bank.Entries[0].ExpenseID
	newTemplatePath := func() string {
		t.Helper()
		template := response[domain.ExpenseTemplate](t, call("POST", "/templates",
			`{"name":"Fuel","category":"fuel","amountKopecks":285050,"recurrenceKind":"monthly","recurrenceDay":7}`), http.StatusCreated)
		if _, err := garage.db.DB.ExecContext(t.Context(),
			"UPDATE expense_templates SET next_due_date = '2026-11-09' WHERE id = ?", template.ID); err != nil {
			t.Fatal(err)
		}
		return fmt.Sprintf("/templates/%d/confirm", template.ID)
	}
	type confirmation struct {
		ExpenseID int64 `json:"expenseId"`
	}
	path := newTemplatePath()
	const due = `{"dueDate":"2026-11-09"}`
	w := call("POST", path, due, "Idempotency-Key", "review")
	review := response[struct {
		PaymentCandidates []struct {
			ID   int64  `json:"id"`
			Date string `json:"date"`
		} `json:"paymentCandidates"`
	}](t, w, http.StatusConflict)
	if len(review.PaymentCandidates) != 1 || review.PaymentCandidates[0].ID != importedID || review.PaymentCandidates[0].Date != "2026-11-07" {
		t.Fatalf("original candidate missing: %+v", review)
	}
	other := response[confirmation](t, call("POST", newTemplatePath(),
		`{"dueDate":"2026-11-09","existingExpenseId":0}`, "Idempotency-Key", "separate"), http.StatusCreated)
	if other.ExpenseID == importedID {
		t.Fatal("independent payment was merged into import")
	}
	choice := fmt.Sprintf(`{"dueDate":"2026-11-09","existingExpenseId":%d}`, importedID)
	for range 2 {
		result := response[confirmation](t, call("POST", path, choice, "Idempotency-Key", "review"), http.StatusOK)
		if result.ExpenseID != importedID {
			t.Fatalf("confirmation returned expense %d, want %d", result.ExpenseID, importedID)
		}
	}
	requireErrorCode(t, call("DELETE", fmt.Sprintf("/bank-imports/%d", batch.Batch.ID), ""), 400, "validation_error", "batchId")
	requireErrorCode(t, call("DELETE", fmt.Sprintf("/expenses/%d", importedID), ""), 400, "validation_error", "expenseId")
	replay := response[confirmation](t, call("POST", path, choice, "Idempotency-Key", "review"), http.StatusOK)
	if replay.ExpenseID != importedID {
		t.Fatalf("undo invalidated confirmation: %+v", replay)
	}
	var count int
	if err := garage.db.DB.QueryRowContext(t.Context(), "SELECT COUNT(*) FROM expenses WHERE car_id = 1").Scan(&count); err != nil || count != 2 {
		t.Fatalf("journal contains %d expenses, error %v", count, err)
	}
}
