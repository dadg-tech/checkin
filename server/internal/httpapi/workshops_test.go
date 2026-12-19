package httpapi_test

import (
	"strconv"
	"testing"

	"checkin/server/internal/domain"
)

func TestWorkshopsHTTP(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor, other := loginAs(t, api, 301), loginAs(t, api, 302), loginAs(t, api, 303)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, f, carID, 301, 302)
	path := carPath(carID) + "/workshops"
	requireStatus(t, request(api, "GET", path, "", other), 404)
	created := response[domain.WorkshopSummary](t, request(api, "POST", path, `{"name":"Авто Дом","rating":5}`, editor), 201)
	itemPath := path + "/" + strconv.FormatInt(created.ID, 10)
	patched := response[domain.WorkshopSummary](t, request(api, "PATCH", itemPath, `{"rating":null,"notes":"Диагностика"}`, editor), 200)
	if patched.Name != created.Name || patched.Rating != nil || patched.Notes != "Диагностика" {
		t.Fatalf("workshop after PATCH: %+v", patched)
	}
	items := response[itemsResponse[domain.WorkshopSummary]](t, request(api, "GET", path, "", owner), 200)
	if len(items.Items) != 1 || items.Items[0].ID != created.ID {
		t.Fatalf("list: %+v", items)
	}
	requireStatus(t, request(api, "POST", path, `{"name":"СТО","rating":6}`, owner), 400)
	requireStatus(t, request(api, "DELETE", itemPath, "", owner), 204)
	requireStatus(t, request(api, "DELETE", itemPath, "", editor), 204)
	if _, err := f.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by=(SELECT id FROM users WHERE telegram_id=301)`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", path, "", owner), 200)
	requireErrorCode(t, request(api, "POST", path, `{"name":"СТО"}`, owner), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "PATCH", itemPath, `{"name":"СТО"}`, owner), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "DELETE", itemPath, "", owner), 403, "READ_ONLY", "")
}
