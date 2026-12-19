package httpapi_test

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

type templatePayload struct {
	ID            int64           `json:"id"`
	Name          string          `json:"name"`
	Category      domain.Category `json:"category"`
	AmountKopecks *domain.Kopecks `json:"amountKopecks"`
	Liters        *float64        `json:"liters"`
	Comment       string          `json:"comment"`
	UseCount      int64           `json:"useCount"`
	LastUsedAt    *string         `json:"lastUsedAt"`
	CreatedAt     string          `json:"createdAt"`
	UpdatedAt     string          `json:"updatedAt"`
}

type templateListPayload struct {
	Items []templatePayload `json:"items"`
}

func TestStage5TemplatesRequiresSession(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	for _, ep := range []struct{ method, path string }{
		{"GET", "/templates"},
		{"POST", "/templates"},
		{"PATCH", "/templates/1"},
		{"DELETE", "/templates/1"},
	} {
		t.Run(ep.method+ep.path, func(t *testing.T) {
			requireStatus(t, request(api, ep.method, "/api/v1/cars/1"+ep.path, "", nil), http.StatusUnauthorized)
		})
	}
}

func TestStage5CreateTemplateWithSameKeyConverges(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const key = "template-create-attempt"
	responses := make(chan *httptest.ResponseRecorder, 2)
	for range 2 {
		go func() {
			responses <- request(api, http.MethodPost, "/api/v1/cars/1/templates",
				`{"name":"Парковка у дома","category":"parking"}`, cookie, "Idempotency-Key", key)
		}()
	}

	created := 0
	for range 2 {
		w := <-responses
		switch w.Code {
		case http.StatusCreated:
			created++
		case http.StatusOK:
		default:
			t.Fatalf("unexpected response %d: %s", w.Code, w.Body)
		}
	}
	list := response[templateListPayload](t, request(api, http.MethodGet, "/api/v1/cars/1/templates", "", cookie), http.StatusOK)
	retry := response[templatePayload](t, request(api, http.MethodPost, "/api/v1/cars/1/templates", "{}",
		cookie, "Idempotency-Key", key), http.StatusOK)
	if created != 1 || len(list.Items) != 1 || list.Items[0].ID != retry.ID {
		t.Fatalf("expected one template after simultaneous requests and retry, got %d creations, %+v, retry=%+v", created, list.Items, retry)
	}
}

func TestStage5TemplatesCRUDAndValidation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1"+path, body, cookie)
	}

	empty := response[templateListPayload](t, call("GET", "/templates", ""), http.StatusOK)
	if len(empty.Items) != 0 {
		t.Fatalf("expected empty templates list, got %+v", empty.Items)
	}

	created := response[templatePayload](t, call("POST", "/templates", `{
		"name": "  АЗС Лукойл 95  ",
		"category": "fuel",
		"amountKopecks": 320000,
		"liters": 42.5,
		"comment": "  Лукойл АИ-95  "
	}`), http.StatusCreated)
	if created.ID <= 0 || created.Name != "АЗС Лукойл 95" || created.Category != domain.Fuel ||
		created.AmountKopecks == nil || *created.AmountKopecks != 320000 ||
		created.Liters == nil || *created.Liters != 42.5 ||
		created.Comment != "Лукойл АИ-95" || created.UseCount != 0 || created.LastUsedAt != nil {
		t.Fatalf("unexpected created template: %+v", created)
	}

	minimal := response[templatePayload](t, call("POST", "/templates", `{
		"name": "Мойка кузова",
		"category": "wash",
		"amountKopecks": null,
		"liters": null
	}`), http.StatusCreated)
	if minimal.AmountKopecks != nil || minimal.Liters != nil || minimal.Comment != "" {
		t.Fatalf("unexpected minimal template: %+v", minimal)
	}

	for _, tc := range []struct {
		name string
		body string
	}{
		{"empty name", `{"name":"   ","category":"fuel"}`},
		{"null name", `{"name":null,"category":"fuel"}`},
		{"bad category", `{"name":"Тест","category":"flying"}`},
		{"excessive liters", `{"name":"Тест","category":"fuel","liters":1001}`},
		{"unknown field", `{"name":"Тест","category":"fuel","extra":1}`},
	} {
		t.Run("invalid_"+tc.name, func(t *testing.T) {
			requireStatus(t, call("POST", "/templates", tc.body), http.StatusBadRequest)
		})
	}

	updated := response[templatePayload](t, call("PATCH", fmt.Sprintf("/templates/%d", created.ID), `{
		"name": "Лукойл ЭКТО",
		"amountKopecks": null,
		"liters": null,
		"comment": "Без фиксированной суммы"
	}`), http.StatusOK)
	if updated.Name != "Лукойл ЭКТО" || updated.AmountKopecks != nil || updated.Liters != nil || updated.Comment != "Без фиксированной суммы" {
		t.Fatalf("unexpected updated template: %+v", updated)
	}

	requireStatus(t, call("PATCH", "/templates/99999", `{"name":"Нет"}`), http.StatusNotFound)
	requireStatus(t, call("PATCH", "/templates/0", `{"name":"Нет"}`), http.StatusBadRequest)
	requireStatus(t, call("DELETE", "/templates/99999", ""), http.StatusNotFound)
	requireStatus(t, call("DELETE", "/templates/abc", ""), http.StatusBadRequest)

	exp := response[domain.Expense](t, call("POST", "/expenses", fmt.Sprintf(`{
		"category": "fuel",
		"amountKopecks": 310000,
		"templateId": %d
	}`, created.ID)), http.StatusCreated)
	requireStatus(t, call("DELETE", fmt.Sprintf("/templates/%d", created.ID), ""), http.StatusNoContent)

	expenses := response[struct {
		Items []domain.Expense `json:"items"`
	}](t, call("GET", "/expenses", ""), http.StatusOK)
	if len(expenses.Items) != 1 || expenses.Items[0].ID != exp.ID {
		t.Fatalf("deleting template must not delete expenses, got %+v", expenses.Items)
	}
}

func TestStage5ExpenseTemplateUsageOrderingAndIdempotency(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	cookie := devLogin(t, garage.handler)
	call := func(method, path, body string) *httptest.ResponseRecorder {
		return request(garage.handler, method, "/api/v1/cars/1"+path, body, cookie)
	}

	tplA := response[templatePayload](t, call("POST", "/templates", `{"name":"Шаблон A","category":"fuel","amountKopecks":300000}`), http.StatusCreated)
	tplB := response[templatePayload](t, call("POST", "/templates", `{"name":"Шаблон B","category":"wash","amountKopecks":90000}`), http.StatusCreated)

	postWithKey := func(body, key string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodPost, "/api/v1/cars/1/expenses", strings.NewReader(body))
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", key)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		garage.handler.ServeHTTP(w, r)
		return w
	}

	bodyA := fmt.Sprintf(`{"category":"fuel","amountKopecks":300000,"templateId":%d}`, tplA.ID)
	first := response[domain.Expense](t, postWithKey(bodyA, "tpl-idem-1"), http.StatusCreated)
	replay := response[domain.Expense](t, postWithKey(bodyA, "tpl-idem-1"), http.StatusOK)
	if first.ID != replay.ID {
		t.Fatalf("idempotency replay returned different expense IDs: %d vs %d", first.ID, replay.ID)
	}

	bodyB := fmt.Sprintf(`{"category":"wash","amountKopecks":90000,"templateId":%d}`, tplB.ID)
	requireStatus(t, call("POST", "/expenses", bodyB), http.StatusCreated)
	requireStatus(t, call("POST", "/expenses", bodyB), http.StatusCreated)

	list := response[templateListPayload](t, call("GET", "/templates", ""), http.StatusOK)
	if len(list.Items) != 2 {
		t.Fatalf("expected 2 templates, got %+v", list.Items)
	}
	if list.Items[0].ID != tplB.ID || list.Items[0].UseCount != 2 || list.Items[0].LastUsedAt == nil {
		t.Fatalf("expected template B first with useCount=2, got %+v", list.Items[0])
	}
	if list.Items[1].ID != tplA.ID || list.Items[1].UseCount != 1 || list.Items[1].LastUsedAt == nil {
		t.Fatalf("expected template A second with useCount=1 (not double-counted on replay), got %+v", list.Items[1])
	}

	requireStatus(t, call("POST", "/expenses", `{"category":"other","amountKopecks":50000,"templateId":999999}`), http.StatusCreated)
	requireStatus(t, call("POST", "/expenses", `{"category":"other","amountKopecks":50000,"templateId":null}`), http.StatusCreated)
	requireStatus(t, call("POST", "/expenses", `{"category":"other","amountKopecks":50000,"templateId":0}`), http.StatusBadRequest)
	requireStatus(t, call("POST", "/expenses", `{"category":"other","amountKopecks":50000,"templateId":-5}`), http.StatusBadRequest)
}
