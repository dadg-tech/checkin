package httpapi_test

import (
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const retrofitPlan = `{"title":"Камера заднего вида","status":"planned","budgetKopecks":1200050,"notes":"Штатное место",
	"items":[{"kind":"part","title":"Камера","sku":"C-42","plannedKopecks":900025,"done":false},
	         {"kind":"work","title":"Установка","sku":"","plannedKopecks":null,"done":false}],"expenseIds":[]}`

func retrofitWithExpense(id int64) string {
	return strings.Replace(retrofitPlan, "[]", fmt.Sprintf("[%d]", id), 1)
}

func retrofitV1(plan string) string {
	return strings.Replace(plan, "{", `{"version":1,`, 1)
}

func TestRetrofitProjectLifecycle(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/retrofit-projects"
	list := func() []store.RetrofitProject {
		t.Helper()
		return response[itemsResponse[store.RetrofitProject]](t, request(api, "GET", path, "", owner), 200).Items
	}
	created := response[store.RetrofitProject](t, request(api, "POST", path, retrofitPlan, owner, "Idempotency-Key", "camera"), 201)
	if created.ID == 0 || created.Version != 1 || created.CreatedBy == nil || created.BudgetKopecks == nil || *created.BudgetKopecks != 1200050 ||
		len(created.Items) != 2 || created.Items[0].SKU != "C-42" || created.Expenses == nil || len(created.Expenses) != 0 {
		t.Fatalf("new project = %+v", created)
	}
	replayed := response[store.RetrofitProject](t, request(api, "POST", path, retrofitPlan, owner, "Idempotency-Key", "camera"), 200)
	if !reflect.DeepEqual(replayed, created) || !reflect.DeepEqual(list(), []store.RetrofitProject{created}) {
		t.Fatalf("replayed project = %+v", replayed)
	}
	changed := strings.Replace(retrofitPlan, "planned", "completed", 1)
	requireErrorCode(t, request(api, "POST", path, changed, owner, "Idempotency-Key", "camera"), 400, "validation_error", "Idempotency-Key")
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 0, 0, 0, 0)

	expense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"other","amountKopecks":940025}`, owner), 201)
	projectURL := fmt.Sprintf("%s/%d", path, created.ID)
	expenseURL := fmt.Sprintf("%s/expenses/%d", car, expense.ID)
	body := strings.Replace(retrofitV1(retrofitWithExpense(expense.ID)), "planned", "in_progress", 1)
	body = strings.Replace(body, `"done":false`, `"done":true`, 1)
	updated := response[store.RetrofitProject](t, request(api, "PUT", projectURL, body, owner), 200)
	if updated.Version != 2 || updated.Status != "in_progress" || len(updated.Items) != 2 || !updated.Items[0].Done ||
		len(updated.Expenses) != 1 || updated.Expenses[0].ID != expense.ID {
		t.Fatalf("updated project = %+v", updated)
	}
	requireErrorCode(t, request(api, "PUT", projectURL, retrofitV1(changed), owner), 409, "retrofit_conflict", "version")
	requireErrorCode(t, request(api, "POST", path, retrofitWithExpense(expense.ID), owner, "Idempotency-Key", "second"), 409, "retrofit_expense_taken", "expenseIds")
	requireStatus(t, request(api, "PATCH", expenseURL, `{"amountKopecks":950026}`, owner), 200)
	if got := list(); len(got) != 1 || got[0].Status != "in_progress" || len(got[0].Expenses) != 1 || got[0].Expenses[0].Amount != 950026 {
		t.Fatalf("projects after correcting payment = %+v", got)
	}
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 950026, 1, 0, 0)
	requireStatus(t, request(api, "DELETE", projectURL, "", owner), 204)
	requireErrorCode(t, request(api, "POST", path, retrofitPlan, owner, "Idempotency-Key", "camera"), 400, "validation_error", "Idempotency-Key")
	requireStatus(t, request(api, "GET", expenseURL, "", owner), 200)
	requireStatus(t, request(api, "POST", path, retrofitWithExpense(expense.ID), owner, "Idempotency-Key", "second"), 201)
	requireStatus(t, request(api, "DELETE", expenseURL, "", owner), 204)
	if got := list(); len(got) != 1 || got[0].Version != 2 || got[0].Expenses == nil || len(got[0].Expenses) != 0 {
		t.Fatalf("projects after deleting payment = %+v", got)
	}
}

func TestRetrofitProjectValidationAndScope(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 421), loginAs(t, api, 422)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/retrofit-projects"
	second := carPath(listCars(t, api, other)[0].ID) + "/retrofit-projects"
	for _, endpoint := range []struct{ method, suffix string }{
		{"GET", ""}, {"POST", ""}, {"PUT", "/1"}, {"DELETE", "/1"},
	} {
		requireStatus(t, request(api, endpoint.method, path+endpoint.suffix, "", nil), 401)
		requireStatus(t, request(api, endpoint.method, path+endpoint.suffix, "", other), 404)
	}
	requireErrorCode(t, request(api, "POST", path, retrofitPlan, owner), 400, "validation_error", "Idempotency-Key")
	for _, change := range [][2]string{
		{"Камера заднего вида", " "}, {"planned", "unknown"}, {"1200050", "0"}, {"900025", "3.5"},
		{"part", "other"}, {"C-42", strings.Repeat("Б", 81)}, {"[]", "[1,1]"}, {`,"expenseIds":[]`, ""},
	} {
		body := strings.Replace(retrofitPlan, change[0], change[1], 1)
		requireStatus(t, request(api, "POST", path, body, owner, "Idempotency-Key", "check"), 400)
	}
	expense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":10000}`, owner), 201)
	requireStatus(t, request(api, "POST", second, retrofitWithExpense(expense.ID), other, "Idempotency-Key", "check"), 404)
	project := response[store.RetrofitProject](t, request(api, "POST", path, retrofitPlan, owner, "Idempotency-Key", "check"), 201)
	requireStatus(t, request(api, "POST", second, `{"title":"Свет","status":"planned","budgetKopecks":null,"items":[],"expenseIds":[]}`, other, "Idempotency-Key", "check"), 201)
	suffix := fmt.Sprintf("/%d", project.ID)
	requireErrorCode(t, request(api, "PUT", path+suffix, retrofitPlan, owner), 400, "validation_error", "version")
	requireStatus(t, request(api, "PUT", second+suffix, retrofitV1(retrofitPlan), other), 404)
	requireStatus(t, request(api, "DELETE", second+suffix, "", other), 404)
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), 204)
	requireStatus(t, request(api, "GET", path, "", owner), 200)
	requireStatus(t, request(api, "DELETE", path+suffix, "", owner), 404)

	// A replacement car under the same account has its own projects and retry keys.
	next := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Новая машина"}`, owner), 201)
	nextPath := carPath(next.Car.ID) + "/retrofit-projects"
	if got := response[itemsResponse[store.RetrofitProject]](t, request(api, "GET", nextPath, "", owner), 200); len(got.Items) != 0 {
		t.Fatal("projects leaked from the archived car")
	}
	requireStatus(t, request(api, "POST", nextPath, retrofitWithExpense(expense.ID), owner, "Idempotency-Key", "check"), 404)
	requireStatus(t, request(api, "POST", nextPath, retrofitPlan, owner, "Idempotency-Key", "check"), 201)
}

func TestRetrofitProjectFamilyPermissions(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 423), loginAs(t, api, 424)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	path := car + "/retrofit-projects"
	grantCarEditor(t, f, carID, 423, 424)
	pay := func(cookie *http.Cookie) domain.Expense {
		t.Helper()
		return response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"other","amountKopecks":500000}`, cookie), 201)
	}
	ownerPayment, editorPayment := pay(owner), pay(editor)
	requireStatus(t, request(api, "POST", path, retrofitWithExpense(ownerPayment.ID), editor, "Idempotency-Key", "editor"), 403)
	own := response[store.RetrofitProject](t, request(api, "POST", path, retrofitWithExpense(editorPayment.ID), editor, "Idempotency-Key", "editor"), 201)
	if own.CreatedBy == nil || own.CreatedBy.ID != memberID(t, f.db, 424) {
		t.Fatalf("editor project author = %+v", own.CreatedBy)
	}
	requireErrorCode(t, request(api, "POST", path, retrofitWithExpense(editorPayment.ID), owner, "Idempotency-Key", "editor"), 400, "validation_error", "Idempotency-Key")
	ownURL := fmt.Sprintf("%s/%d", path, own.ID)
	requireStatus(t, request(api, "PUT", ownURL, retrofitV1(retrofitWithExpense(ownerPayment.ID)), editor), 403)
	requireStatus(t, request(api, "PUT", ownURL, retrofitV1(retrofitPlan), editor), 200)
	requireStatus(t, request(api, "DELETE", ownURL, "", editor), 204)

	project := response[store.RetrofitProject](t, request(api, "POST", path, retrofitWithExpense(editorPayment.ID), owner, "Idempotency-Key", "owner"), 201)
	projectURL := fmt.Sprintf("%s/%d", path, project.ID)
	expenseURL := fmt.Sprintf("%s/expenses/%d", car, editorPayment.ID)
	requireStatus(t, request(api, "GET", path, "", editor), 200)
	requireStatus(t, request(api, "PUT", projectURL, retrofitV1(retrofitPlan), editor), 403)
	requireStatus(t, request(api, "DELETE", projectURL, "", editor), 403)
	requireStatus(t, request(api, "PATCH", expenseURL, `{"amountKopecks":1}`, editor), 403)
	requireStatus(t, request(api, "DELETE", expenseURL, "", editor), 403)
}
