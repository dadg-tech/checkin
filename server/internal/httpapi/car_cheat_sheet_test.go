package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestCarCheatSheetLifecycle(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	owner := loginAs(t, garage.handler, 7311)
	car := listCars(t, garage.handler, owner)[0]
	path := carPath(car.ID) + "/cheat-sheet"
	call := func(method, body string) *httptest.ResponseRecorder {
		return request(garage.handler, method, path, body, owner)
	}
	empty := response[domain.CarCheatSheet](t, call("GET", ""), http.StatusOK)
	if empty.UpdatedAt != nil || empty.Fluids.EngineOil != "" || empty.Wheels.PressureFront != "" || empty.Battery.Type != "" {
		t.Fatalf("empty cheat sheet = %+v", empty)
	}

	body := `{
		"fluids":{"engineOil":"  VW 504 00, 4,8 л  ","transmission":"ZF 8HP","coolant":"G12++","brakeFluid":"DOT 4"},
		"wheels":{"pressureFront":"2.4","pressureRear":"2.6","pressureLoaded":"2.9","lugTorqueNm":"140","fasteners":"M14x1.5"},
		"wipers":{"driver":"600","passenger":"600","rear":"350","mount":"hook"},
		"battery":{"capacityAh":"92","cca":"680","type":" agm ","polarity":"прямая","dimensions":"315x175x190"},
		"bulbs":{"lowBeam":"H7","highBeam":"H7","fog":"H11","turnSignal":"PY21W"}
	}`
	saved := response[domain.CarCheatSheet](t, call("PUT", body), http.StatusOK)
	if saved.UpdatedAt == nil {
		t.Fatal("saved cheat sheet is missing updatedAt")
	}
	if _, err := time.Parse(time.RFC3339, *saved.UpdatedAt); err != nil {
		t.Fatalf("updatedAt = %q: %v", *saved.UpdatedAt, err)
	}
	if saved.Fluids.EngineOil != "VW 504 00, 4,8 л" || saved.Battery.Type != "agm" ||
		saved.Wheels.LugTorqueNm != "140" || saved.Bulbs.TurnSignal != "PY21W" {
		t.Fatalf("saved cheat sheet = %+v", saved)
	}
	loaded := response[domain.CarCheatSheet](t, call("GET", ""), http.StatusOK)
	if loaded.Fluids.EngineOil != saved.Fluids.EngineOil || loaded.Battery.Type != "agm" ||
		loaded.UpdatedAt == nil || *loaded.UpdatedAt != *saved.UpdatedAt {
		t.Fatalf("loaded cheat sheet = %+v", loaded)
	}

	update := `{"fluids":{"engineOil":"0W-20","transmission":"","coolant":"","brakeFluid":""}}`
	updated := response[domain.CarCheatSheet](t, call("PUT", update), http.StatusOK)
	if updated.Fluids.EngineOil != "0W-20" || updated.Wheels.PressureFront != "" || updated.UpdatedAt == nil {
		t.Fatalf("updated cheat sheet = %+v", updated)
	}
	reloaded := response[domain.CarCheatSheet](t, call("GET", ""), http.StatusOK)
	if reloaded.Fluids.EngineOil != "0W-20" || reloaded.Wheels.PressureFront != "" {
		t.Fatalf("reloaded cheat sheet = %+v", reloaded)
	}

	garage.close()
	garage = openGarage(t, dir, devConfig(), "")
	reopened := response[domain.CarCheatSheet](t, request(garage.handler, "GET", path, "", owner), http.StatusOK)
	if reopened.Fluids.EngineOil != "0W-20" {
		t.Fatalf("reopened cheat sheet = %+v", reopened)
	}
}

func TestCarCheatSheetValidation(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	owner := loginAs(t, garage.handler, 7312)
	car := listCars(t, garage.handler, owner)[0]
	path := carPath(car.ID) + "/cheat-sheet"
	longValue := strings.Repeat("Я", 120) + "🚗"
	for _, tt := range []struct {
		name  string
		body  string
		field string
	}{
		{"long field", fmt.Sprintf(`{"fluids":{"engineOil":%q}}`, longValue), "fluids.engineOil"},
		{"newline", `{"fluids":{"coolant":"G12\nplus"}}`, "fluids.coolant"},
		{"control character", `{"wheels":{"fasteners":"M14\u0000"}}`, "wheels.fasteners"},
		{"invalid battery type", `{"battery":{"type":"lithium"}}`, "battery.type"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			w := request(garage.handler, "PUT", path, tt.body, owner)
			requireErrorCode(t, w, http.StatusBadRequest, "validation_error", tt.field)
		})
	}
	valid, err := json.Marshal(domain.CarCheatSheet{Fluids: domain.CarCheatSheetFluids{EngineOil: "5W-30"}})
	if err != nil {
		t.Fatal(err)
	}
	response[domain.CarCheatSheet](t, request(garage.handler, "PUT", path, string(valid), owner), http.StatusOK)
}

func TestCarCheatSheetAccess(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	owner := loginAs(t, garage.handler, 7313)
	editor := loginAs(t, garage.handler, 7314)
	other := loginAs(t, garage.handler, 7315)
	car := listCars(t, garage.handler, owner)[0]
	path := carPath(car.ID) + "/cheat-sheet"
	body := `{"fluids":{"engineOil":"5W-30"}}`

	requireStatus(t, request(garage.handler, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(garage.handler, "PUT", path, body, nil), http.StatusUnauthorized)
	for _, cookie := range []*http.Cookie{other} {
		requireStatus(t, request(garage.handler, "GET", path, "", cookie), http.StatusNotFound)
		requireStatus(t, request(garage.handler, "PUT", path, body, cookie), http.StatusNotFound)
	}

	response[domain.CarCheatSheet](t, request(garage.handler, "PUT", path, body, owner), http.StatusOK)
	grantCarEditor(t, garage, car.ID, 7313, 7314)
	editorView := response[domain.CarCheatSheet](t, request(garage.handler, "GET", path, "", editor), http.StatusOK)
	if editorView.Fluids.EngineOil != "5W-30" {
		t.Fatalf("editor view = %+v", editorView)
	}
	requireErrorCode(t, request(garage.handler, "PUT", path, body, editor), http.StatusForbidden, "forbidden", "")

	requireStatus(t, request(garage.handler, "POST", carPath(car.ID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(garage.handler, "PUT", path, body, owner), http.StatusNotFound)
}

func TestCarCheatSheetRevisionConflict(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	garage := openGarage(t, dir, devConfig(), "")
	owner := loginAs(t, garage.handler, 7316)
	car := listCars(t, garage.handler, owner)[0]
	path := carPath(car.ID) + "/cheat-sheet"

	first := response[domain.CarCheatSheet](t, request(garage.handler, "PUT", path, `{"fluids":{"engineOil":"5W-30"},"updatedAt":""}`, owner), http.StatusOK)
	if first.UpdatedAt == nil || *first.UpdatedAt == "" {
		t.Fatalf("expected updatedAt, got %+v", first)
	}
	// Stale empty revision must fail with 409 conflict instead of clobbering.
	requireErrorCode(t, request(garage.handler, "PUT", path, `{"fluids":{"engineOil":"0W-20"},"updatedAt":""}`, owner), http.StatusConflict, "cheat_sheet_conflict", "")

	// Matching revision succeeds and advances updatedAt.
	secondBody, err := json.Marshal(domain.CarCheatSheet{
		Fluids:    domain.CarCheatSheetFluids{EngineOil: "0W-20"},
		UpdatedAt: first.UpdatedAt,
	})
	if err != nil {
		t.Fatal(err)
	}
	second := response[domain.CarCheatSheet](t, request(garage.handler, "PUT", path, string(secondBody), owner), http.StatusOK)
	if second.UpdatedAt == nil || *second.UpdatedAt == *first.UpdatedAt {
		t.Fatalf("expected updatedAt to advance: first=%v second=%v", first.UpdatedAt, second.UpdatedAt)
	}

	// Previous revision is now stale and rejected.
	requireErrorCode(t, request(garage.handler, "PUT", path, string(secondBody), owner), http.StatusConflict, "cheat_sheet_conflict", "")
}
