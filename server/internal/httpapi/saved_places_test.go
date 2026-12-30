package httpapi_test

import (
	"net/http"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/storetest"
)

const (
	savedPlaceOwnerJSON  = `{"id":"11111111-1111-4111-8111-111111111111","name":"Лукойл на Ленина","category":"fuel","address":"Ленина, 1","note":"","latitude":55.75123,"longitude":37.61857,"favorite":true,"expenseIds":[1],"serviceLogIds":[],"createdAt":1000,"updatedAt":1000}`
	savedPlaceEditorJSON = `{"id":"22222222-2222-4222-8222-222222222222","name":"Парковка у дома","category":"parking","address":"","note":"P2","latitude":55.76,"longitude":37.62,"favorite":false,"expenseIds":[],"serviceLogIds":[],"parking":{"cityCode":"msk","zoneCode":"1001","hourlyRateKopecks":15000},"createdAt":1000,"updatedAt":1000}`
)

func TestSavedPlacesArePrivatePerAccountAndCar(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner, editor, outsider := devLogin(t, api), loginAs(t, api, 501), loginAs(t, api, 502)
	fuelOnly := loginAs(t, api, 503)
	carID := listCars(t, api, owner)[0].ID
	grantCarEditor(t, garage, carID, ownerID, 501)
	invite, _, err := garage.db.CreateFamilyInviteRole(t.Context(), memberID(t, garage.db, ownerID), carID, "saved-places:fuel", string(domain.RoleFuelOnly))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.AdmitGarageMember(t.Context(), 503, "", inviteCode(t, invite)); err != nil {
		t.Fatal(err)
	}
	path := carPath(carID) + "/saved-places"

	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	empty := request(api, "GET", path, "", owner)
	initial := response[domain.SavedPlaces](t, empty, http.StatusOK)
	if empty.Header().Get("Cache-Control") != "private, no-store" || initial.UpdatedAt != nil || initial.Places == nil || len(initial.Places) != 0 {
		t.Fatalf("initial saved places = %s", empty.Body.String())
	}

	ownerSaved := response[domain.SavedPlaces](t, request(api, "PUT", path, `{"places":[`+savedPlaceOwnerJSON+`]}`, owner), http.StatusOK)
	if ownerSaved.UpdatedAt == nil || len(ownerSaved.Places) != 1 || ownerSaved.Places[0].Name != "Лукойл на Ленина" {
		t.Fatalf("owner saved places = %+v", ownerSaved)
	}
	ownerRead := response[domain.SavedPlaces](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(ownerRead.Places) != 1 || ownerRead.Places[0].ID != "11111111-1111-4111-8111-111111111111" {
		t.Fatalf("owner saved places read = %+v", ownerRead)
	}
	editorBefore := response[domain.SavedPlaces](t, request(api, "GET", path, "", editor), http.StatusOK)
	if len(editorBefore.Places) != 0 {
		t.Fatalf("editor saw owner places: %+v", editorBefore)
	}
	editorSaved := response[domain.SavedPlaces](t, request(api, "PUT", path, `{"places":[`+savedPlaceEditorJSON+`]}`, editor), http.StatusOK)
	if len(editorSaved.Places) != 1 || editorSaved.Places[0].Parking == nil ||
		editorSaved.Places[0].Parking.CityCode != "msk" || editorSaved.Places[0].Parking.ZoneCode != "1001" ||
		editorSaved.Places[0].Parking.HourlyRateKopecks == nil || *editorSaved.Places[0].Parking.HourlyRateKopecks != 15000 {
		t.Fatalf("editor saved parking metadata = %+v", editorSaved)
	}
	fuelBefore := response[domain.SavedPlaces](t, request(api, "GET", path, "", fuelOnly), http.StatusOK)
	if len(fuelBefore.Places) != 0 {
		t.Fatalf("fuel-only member saw foreign places: %+v", fuelBefore)
	}
	fuelJSON := strings.Replace(savedPlaceEditorJSON, "22222222-2222-4222-8222-222222222222", "55555555-5555-4555-8555-555555555555", 1)
	requireStatus(t, request(api, "PUT", path, `{"places":[`+fuelJSON+`]}`, fuelOnly), http.StatusOK)
	fuelRead := response[domain.SavedPlaces](t, request(api, "GET", path, "", fuelOnly), http.StatusOK)
	if len(fuelRead.Places) != 1 || fuelRead.Places[0].ID != "55555555-5555-4555-8555-555555555555" {
		t.Fatalf("fuel-only saved places = %+v", fuelRead)
	}
	requireStatus(t, request(api, "GET", path+"/history", "", fuelOnly), http.StatusOK)
	requireErrorCode(t, request(api, "POST", carPath(carID)+"/parking", "{}", fuelOnly), http.StatusForbidden, "forbidden", "")
	ownerStill := response[domain.SavedPlaces](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(ownerStill.Places) != 1 || ownerStill.Places[0].ID != "11111111-1111-4111-8111-111111111111" {
		t.Fatalf("editor overwrote owner places: %+v", ownerStill)
	}
	editorRead := response[domain.SavedPlaces](t, request(api, "GET", path, "", editor), http.StatusOK)
	if len(editorRead.Places) != 1 || editorRead.Places[0].ID != "22222222-2222-4222-8222-222222222222" {
		t.Fatalf("editor saved places read = %+v", editorRead)
	}

	requireErrorCode(t, request(api, "PUT", path, `{"places":[`+savedPlaceOwnerJSON+`, `+savedPlaceOwnerJSON+`]}`, owner), 400, "validation_error", "places")
	requireErrorCode(t, request(api, "PUT", path, `{"places":[{"id":"33333333-3333-4333-8333-333333333333","name":"Bad","category":"fuel","address":"","note":"","latitude":91,"longitude":0,"favorite":false,"expenseIds":[],"serviceLogIds":[],"createdAt":1,"updatedAt":1}]}`, owner), 400, "validation_error", "latitude")
	requireErrorCode(t, request(api, "PUT", path, `{"places":[`+savedPlaceEditorJSON+`]}`, outsider), 404, "not_found", "")
	requireStatus(t, request(api, "GET", path, "", outsider), http.StatusNotFound)
	requireStatus(t, request(api, "GET", path+"/history", "", outsider), http.StatusNotFound)
	requireStatus(t, request(api, "PUT", path, `{"places":[{"id":"33333333-3333-4333-8333-333333333333","name":"Owner only","category":"fuel","address":"","note":"","latitude":55.75,"longitude":37.61,"favorite":false,"expenseIds":[],"serviceLogIds":[],"createdAt":1,"updatedAt":1}]}`, editor), http.StatusOK)

	requireStatus(t, request(api, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "GET", path, "", owner), http.StatusOK)
	requireStatus(t, request(api, "PUT", path, `{"places":[]}`, owner), http.StatusNotFound)
	requireStatus(t, request(api, "PUT", path, `{"places":[]}`, editor), http.StatusNotFound)
}

func TestSavedPlacesWorkOnNormalSessionWithoutFreshReauth(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	authService := auth.New(db, auth.Config{DevBypass: true, OwnerTelegramID: ownerID})
	defer authService.Close()
	api := httpapi.New(db, authService, httpapi.Config{DataDir: dir})
	cookie := devLogin(t, api)
	car := carPath(listCars(t, api, cookie)[0].ID)
	requireStatus(t, request(api, "POST", car+"/expenses", `{"date":"2026-01-01","category":"fuel","amountKopecks":250000,"liters":40}`, cookie), http.StatusCreated)

	ctx, err := authService.Sessions.Load(t.Context(), cookie.Value)
	if err != nil {
		t.Fatal(err)
	}
	stale := time.Now().Add(-16 * time.Minute).Unix()
	authService.Sessions.Put(ctx, "auth.at", stale)
	authService.Sessions.Put(ctx, "auth.freshAt", stale)
	if _, _, err := authService.Sessions.Commit(ctx); err != nil {
		t.Fatal(err)
	}

	requireStatus(t, request(api, "GET", car+"/expenses", "", cookie), http.StatusOK)
	requireStatus(t, request(api, "GET", car+"/saved-places", "", cookie), http.StatusOK)
	historyResponse := request(api, "GET", car+"/saved-places/history", "", cookie)
	history := response[struct {
		Expenses    []struct{ Liters *float64 } `json:"expenses"`
		ServiceLogs []domain.ServiceLog         `json:"serviceLogs"`
	}](t, historyResponse, http.StatusOK)
	if historyResponse.Header().Get("Cache-Control") != "private, no-store" || history.ServiceLogs == nil ||
		len(history.Expenses) != 1 || history.Expenses[0].Liters == nil || *history.Expenses[0].Liters != 40 {
		t.Fatalf("normal session history = %+v, headers = %v", history, historyResponse.Header())
	}
	requireStatus(t, request(api, "PUT", car+"/saved-places", "{\"places\":["+savedPlaceOwnerJSON+"]}", cookie), http.StatusOK)
	requireErrorCode(t, request(api, "GET", car+"/expenses/export/all", "", cookie), http.StatusForbidden, "reauth_required", "")
}

func TestSavedPlacesMergeEndpointPreservesIndependentChangesAndReportsConflict(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/saved-places"
	editedOwner := strings.Replace(savedPlaceOwnerJSON, `"Лукойл на Ленина"`, `"Лукойл на Ленина — правка"`, 1)
	second := `{"id":"44444444-4444-4444-8444-444444444444","name":"Новая точка","category":"service","address":"","note":"","latitude":55.77,"longitude":37.63,"favorite":false,"expenseIds":[],"serviceLogIds":[],"createdAt":1000,"updatedAt":1000}`
	editedSecond := strings.Replace(second, `"Новая точка"`, `"Новая точка — правка"`, 1)

	requireStatus(t, request(api, "PUT", path, `{"places":[`+savedPlaceOwnerJSON+`]}`, owner), http.StatusOK)
	edited := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+editedOwner+`],"basePlaces":[`+savedPlaceOwnerJSON+`]}`, owner), http.StatusOK)
	if len(edited.Places) != 1 || edited.Places[0].Name != "Лукойл на Ленина — правка" {
		t.Fatalf("server edit = %+v", edited)
	}

	merged := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+savedPlaceOwnerJSON+`,`+second+`],"basePlaces":[`+savedPlaceOwnerJSON+`]}`, owner), http.StatusOK)
	if len(merged.Conflicts) != 0 || len(merged.Places) != 2 || merged.Places[0].Name != "Лукойл на Ленина — правка" || merged.Places[1].Name != "Новая точка" {
		t.Fatalf("independent stale merge = %+v", merged)
	}

	serverEdited := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+editedOwner+`,`+editedSecond+`],"basePlaces":[`+editedOwner+`,`+second+`]}`, owner), http.StatusOK)
	if len(serverEdited.Places) != 2 || serverEdited.Places[1].Name != "Новая точка — правка" {
		t.Fatalf("server edit second = %+v", serverEdited)
	}

	conflicted := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+editedOwner+`],"basePlaces":[`+editedOwner+`,`+second+`]}`, owner), http.StatusOK)
	if len(conflicted.Conflicts) != 1 || conflicted.Conflicts[0].Reason != "deleted_locally_edited_server" ||
		conflicted.Conflicts[0].Local != nil || conflicted.Conflicts[0].Server == nil ||
		len(conflicted.Places) != 2 || conflicted.Places[1].Name != "Новая точка — правка" {
		t.Fatalf("conflicted merge = %+v", conflicted)
	}
}

func TestSavedPlacesEndpointMovesConflictingLinksOnlyAfterResolution(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	firstDevice, secondDevice := devLogin(t, api), devLogin(t, api)
	path := carPath(listCars(t, api, firstDevice)[0].ID) + "/saved-places"
	first := strings.Replace(savedPlaceOwnerJSON, `"expenseIds":[1]`, `"expenseIds":[]`, 1)
	second := savedPlaceEditorJSON
	linkRecords := strings.NewReplacer(`"expenseIds":[]`, `"expenseIds":[42]`, `"serviceLogIds":[]`, `"serviceLogIds":[7]`)
	firstLinked, secondLinked := linkRecords.Replace(first), linkRecords.Replace(second)
	base := `[` + first + `,` + second + `]`
	requireStatus(t, request(api, "PUT", path, `{"places":`+base+`}`, firstDevice), http.StatusOK)
	requireStatus(t, request(api, "PUT", path,
		`{"places":[`+firstLinked+`,`+second+`],"basePlaces":`+base+`}`, firstDevice), http.StatusOK)
	requireErrorCode(t, request(api, "PUT", path,
		`{"places":[`+firstLinked+`,`+secondLinked+`]}`, secondDevice), http.StatusBadRequest, "validation_error", "places")

	merged := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+first+`,`+secondLinked+`],"basePlaces":`+base+`}`, secondDevice), http.StatusOK)
	assertLinks := func(saved domain.SavedPlaces, ownerIndex int) {
		t.Helper()
		if len(saved.Places) != 2 ||
			!slices.Equal(saved.Places[ownerIndex].ExpenseIDs, []int64{42}) ||
			!slices.Equal(saved.Places[ownerIndex].ServiceLogIDs, []int64{7}) ||
			len(saved.Places[1-ownerIndex].ExpenseIDs) != 0 || len(saved.Places[1-ownerIndex].ServiceLogIDs) != 0 {
			t.Fatalf("saved places with link owner at index %d = %+v", ownerIndex, saved)
		}
	}
	assertLinks(merged, 0)
	if len(merged.Conflicts) != 1 || merged.Conflicts[0].ID != merged.Places[1].ID ||
		merged.Conflicts[0].Local == nil || merged.Conflicts[0].Server == nil ||
		!slices.Equal(merged.Conflicts[0].Local.ExpenseIDs, []int64{42}) ||
		!slices.Equal(merged.Conflicts[0].Local.ServiceLogIDs, []int64{7}) {
		t.Fatalf("merge conflicts = %+v", merged.Conflicts)
	}
	assertLinks(response[domain.SavedPlaces](t, request(api, "GET", path, "", firstDevice), http.StatusOK), 0)

	resolved := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":[`+first+`,`+secondLinked+`],"basePlaces":[`+firstLinked+`,`+second+`]}`, secondDevice), http.StatusOK)
	assertLinks(resolved, 1)
	if len(resolved.Conflicts) != 0 {
		t.Fatalf("conflicts after resolution = %+v", resolved.Conflicts)
	}
	assertLinks(response[domain.SavedPlaces](t, request(api, "GET", path, "", firstDevice), http.StatusOK), 1)
}

func TestSavedPlacesEndpointEditsUnrelatedPinWithLegacyDuplicates(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	firstDevice, secondDevice := devLogin(t, api), devLogin(t, api)
	carID := listCars(t, api, firstDevice)[0].ID
	path := carPath(carID) + "/saved-places"
	first := savedPlaceOwnerJSON
	second := strings.Replace(savedPlaceEditorJSON, `"expenseIds":[]`, `"expenseIds":[1]`, 1)
	third := strings.NewReplacer(
		"22222222-2222-4222-8222-222222222222", "33333333-3333-4333-8333-333333333333",
		"Парковка у дома", "Третье место",
	).Replace(savedPlaceEditorJSON)
	list := func(a, b, c string) string { return "[" + a + "," + b + "," + c + "]" }
	if _, err := garage.db.DB.ExecContext(t.Context(),
		`INSERT INTO saved_places (user_id, car_id, places_json, updated_at) VALUES (?, ?, ?, ?)`,
		memberID(t, garage.db, ownerID), carID, list(first, second, third), "2026-11-01T00:00:00Z"); err != nil {
		t.Fatal(err)
	}
	third = strings.Replace(third, `"favorite":false`, `"favorite":true`, 1)
	base := list(first, second, third)
	saved := response[domain.SavedPlaces](t, request(api, "PUT", path, `{"places":`+base+`}`, firstDevice), http.StatusOK)
	if len(saved.Places) != 3 || !saved.Places[2].Favorite {
		t.Fatalf("favorite unrelated pin = %+v", saved)
	}

	firstLinked := strings.Replace(first, `"expenseIds":[1]`, `"expenseIds":[1,42]`, 1)
	secondLinked := strings.Replace(second, `"expenseIds":[1]`, `"expenseIds":[1,42]`, 1)
	requireErrorCode(t, request(api, "PUT", path,
		`{"places":`+list(firstLinked, secondLinked, third)+`,"basePlaces":`+base+`}`, firstDevice),
		http.StatusBadRequest, "validation_error", "places")
	requireStatus(t, request(api, "PUT", path,
		`{"places":`+list(firstLinked, second, third)+`,"basePlaces":`+base+`}`, firstDevice), http.StatusOK)
	merged := response[domain.SavedPlaces](t, request(api, "PUT", path,
		`{"places":`+list(first, secondLinked, third)+`,"basePlaces":`+base+`}`, secondDevice), http.StatusOK)
	if len(merged.Places) != 3 || len(merged.Conflicts) != 1 || merged.Conflicts[0].ID != merged.Places[1].ID ||
		!slices.Equal(merged.Places[0].ExpenseIDs, []int64{1, 42}) || !slices.Equal(merged.Places[1].ExpenseIDs, []int64{1}) {
		t.Fatalf("new cross-pin conflict with legacy links = %+v", merged)
	}
}

func TestSavedPlacesAllowAddressInsteadOfCoordinatePair(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	path := carPath(listCars(t, api, owner)[0].ID) + "/saved-places"
	body := `{"places":[` + strings.Replace(savedPlaceOwnerJSON, `"latitude":55.75123,"longitude":37.61857`, `"latitude":null,"longitude":null`, 1) + `]}`
	requireStatus(t, request(api, "PUT", path, body, owner), http.StatusOK)
	requireErrorCode(t, request(api, "PUT", path, strings.Replace(body, `"latitude":null`, `"latitude":0`, 1), owner), http.StatusBadRequest, "validation_error", "latitude")
	requireErrorCode(t, request(api, "PUT", path, strings.Replace(body, "Ленина, 1", " ", 1), owner), http.StatusBadRequest, "validation_error", "address")
	got := response[domain.SavedPlaces](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(got.Places) != 1 || got.Places[0].Address != "Ленина, 1" || got.Places[0].Latitude != nil || got.Places[0].Longitude != nil {
		t.Fatalf("address-only place = %+v", got)
	}
}
