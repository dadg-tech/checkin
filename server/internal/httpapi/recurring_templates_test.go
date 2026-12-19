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
