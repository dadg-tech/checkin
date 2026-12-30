package httpapi_test

import (
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestCarRoutePermissionMatrix(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	ownerUser := memberID(t, garage.db, ownerID)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID)
	seedScenarioData(t, garage, int64(carID))

	grant := func(chat int64, key, role string) {
		t.Helper()
		invite, _, err := garage.db.CreateFamilyInviteRole(t.Context(), ownerUser, carID, key, role)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := garage.db.AdmitGarageMember(t.Context(), chat, "", inviteCode(t, invite)); err != nil {
			t.Fatal(err)
		}
	}
	grant(7401, "perm:editor", string(domain.RoleEditor))
	grant(7402, "perm:fuel", string(domain.RoleFuelOnly))
	grant(7403, "perm:viewer", string(domain.RoleViewer))
	editor := loginAs(t, api, 7401)
	fuelOnly := loginAs(t, api, 7402)
	viewer := loginAs(t, api, 7403)

	// fuel_only: fuel routes allowed, record routes denied.
	requireStatus(t, request(api, "POST", path+"/expenses", `{"category":"fuel","amountKopecks":6000,"date":"2026-12-01"}`,
		fuelOnly, "Idempotency-Key", "perm-fuel-expense"), http.StatusCreated)
	requireStatus(t, request(api, "PUT", path+"/saved-places", `{"places":[]}`, fuelOnly), http.StatusOK)
	requireErrorCode(t, request(api, "POST", path+"/odometer", `{"odometerKm":95000,"recordedDate":"2026-12-01"}`,
		fuelOnly, "Idempotency-Key", "perm-fuel-odo"), http.StatusForbidden, "forbidden", "")

	// editor: record and read-scenario routes allowed, manage routes denied.
	requireStatus(t, request(api, "POST", path+"/odometer", `{"odometerKm":95000,"recordedDate":"2026-12-01"}`,
		editor, "Idempotency-Key", "perm-editor-odo"), http.StatusCreated)
	requireStatus(t, request(api, "POST", path+"/assistant/scenarios/trip_prep/run", "", editor), http.StatusOK)
	requireErrorCode(t, request(api, "PATCH", path, `{"name":"Forbidden"}`, editor), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PUT", path+"/family/budget", `{"monthlyLimitMinor":100000,"splitMode":"equal"}`, editor),
		http.StatusForbidden, "forbidden", "")

	// viewer: reads allowed, non-GET denied even on revocation routes.
	requireStatus(t, request(api, "GET", path, "", viewer), http.StatusOK)
	requireErrorCode(t, request(api, "DELETE", path+"/benchmarks", "", viewer), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "POST", path+"/odometer", `{"odometerKm":96000,"recordedDate":"2026-12-02"}`,
		viewer, "Idempotency-Key", "perm-viewer-odo"), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PUT", path+"/saved-places", `{"places":[]}`, viewer), http.StatusForbidden, "forbidden", "")

	// Bank history is a read, so every member can open it.
	for role, cookie := range map[string]*http.Cookie{"editor": editor, "fuel_only": fuelOnly, "viewer": viewer} {
		if w := request(api, "GET", path+"/bank-imports", "", cookie); w.Code != http.StatusOK {
			t.Errorf("%s bank history status = %d, want 200", role, w.Code)
		}
	}

	// Read-only owner: reads and revocation deletes allowed, record writes rejected.
	requireStatus(t, request(api, "PUT", path+"/benchmarks", `{"consent":true,"make":"BMW","model":"3 Series"}`, owner), http.StatusNoContent)
	if _, err := garage.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", path, "", owner), http.StatusOK)
	requireStatus(t, request(api, "DELETE", path+"/benchmarks", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", path+"/service-book/share", "", owner), http.StatusNoContent)
	requireErrorCode(t, request(api, "POST", path+"/odometer", `{"odometerKm":97000,"recordedDate":"2026-12-03"}`,
		owner, "Idempotency-Key", "perm-ro-odo"), http.StatusForbidden, "READ_ONLY", "")
}
