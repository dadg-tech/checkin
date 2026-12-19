package httpapi_test

import (
	"net/http"
	"testing"

	"checkin/server/internal/store"
)

func TestBMWClubOwnerOnlyAndWithdrawal(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner := loginAs(t, api, 501)
	other := loginAs(t, api, 502)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/bmw-club"
	const body = `{"consent":true,"variant":"G28/320LI/B48","city":"Казань"}`
	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", path, body, other), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", path, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "PUT", path, `{"variant":"G28/320LI/B48"}`, owner), http.StatusBadRequest)
	requireStatus(t, request(api, "PUT", path, body, owner), http.StatusNoContent)
	get := func() store.BMWClubReport {
		return response[store.BMWClubReport](t, request(api, "GET", path, "", owner), http.StatusOK)
	}
	if got := get(); got.Variant != "G28/320LI/B48" || got.Monthly != nil {
		t.Fatal(got)
	}
	grantCarEditor(t, g, carID, 501, 502)
	requireStatus(t, request(api, "PUT", path, body, other), http.StatusForbidden)
	requireStatus(t, request(api, "GET", path, "", other), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", path, "", other), http.StatusNotFound)
	if _, err := g.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by=(SELECT id FROM users WHERE telegram_id=501)`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "PUT", path, body, owner), http.StatusForbidden, "READ_ONLY", "")
	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNoContent)
	if got := get(); got.Variant != "" {
		t.Fatal("not revoked")
	}
}

func TestBMWClubMileageConsent(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner := loginAs(t, api, 501)
	editor := loginAs(t, api, 502)
	id := listCars(t, api, owner)[0].ID
	path := carPath(id) + "/bmw-club"
	mileage := path + "/issue-mileage"
	const body = `{"consent":true,"variant":"G28/320LI/B48"}`
	requireStatus(t, request(api, "PUT", mileage, body, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", mileage, body, owner), http.StatusNotFound)
	requireStatus(t, request(api, "PUT", path, body, owner), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", mileage, `{"variant":"G28/320LI/B48"}`, owner), http.StatusBadRequest)
	requireStatus(t, request(api, "PUT", mileage, `{"consent":true,"variant":"G28/325LI/B48"}`, owner), http.StatusNotFound)
	grantCarEditor(t, g, id, 501, 502)
	requireStatus(t, request(api, "PUT", mileage, body, editor), http.StatusForbidden)
	requireStatus(t, request(api, "DELETE", mileage, "", editor), http.StatusNotFound)
	get := func() store.BMWClubReport {
		return response[store.BMWClubReport](t, request(api, "GET", path, "", owner), http.StatusOK)
	}
	for range 2 {
		requireStatus(t, request(api, "PUT", mileage, body, owner), http.StatusNoContent)
		if !get().ShareIssueMileage {
			t.Fatal("consent missing")
		}
	}
	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", path, body, owner), http.StatusNoContent)
	if get().ShareIssueMileage {
		t.Fatal("rejoining restored consent")
	}
	requireStatus(t, request(api, "PUT", mileage, body, owner), http.StatusNoContent)
	if _, err := g.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by=(SELECT id FROM users WHERE telegram_id=501)`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "PUT", mileage, body, owner), http.StatusForbidden)
	for range 2 {
		requireStatus(t, request(api, "DELETE", mileage, "", owner), http.StatusNoContent)
		if r := get(); r.ShareIssueMileage || r.Variant == "" {
			t.Fatalf("withdrawal failed: %+v", r)
		}
	}
}
