package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"

	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
)

type fuelCheckoutOrdersResponse struct {
	Items []pilot.FuelCheckoutOrder `json:"items"`
}

func TestFuelCheckoutDisabledReturns503(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice := loginAs(t, api, 9831)
	car := carPath(listCars(t, api, alice)[0].ID)
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	requireStatus(t, request(api, "POST", car+"/fuel-checkout/init", body, nil), http.StatusUnauthorized)
	requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/init", body, alice, "Idempotency-Key", "fc-1"),
		http.StatusServiceUnavailable, "fuel_checkout_disabled", "")
	requireErrorCode(t, request(api, "GET", car+"/fuel-checkout/orders", "", alice),
		http.StatusServiceUnavailable, "fuel_checkout_disabled", "")
	requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/orders/1/reconcile", "{}", alice),
		http.StatusServiceUnavailable, "fuel_checkout_disabled", "")
}

func TestFuelCheckoutHTTPInitListReconcileAndIsolation(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice, bob := loginAs(t, api, 9832), loginAs(t, api, 9833)
	carID := listCars(t, api, alice)[0].ID
	car := carPath(carID)
	path := car + "/fuel-checkout"

	first := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init", `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, alice, "Idempotency-Key", "fc-1"), http.StatusCreated)
	if first.Status != pilot.FuelCheckoutStatusAuthorized || first.Provider != pilot.FuelCheckoutSandboxProvider || first.ExternalOrderID == "" {
		t.Fatalf("first order = %+v", first)
	}
	replay := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init", `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, alice, "Idempotency-Key", "fc-1"), http.StatusOK)
	if replay.ID != first.ID {
		t.Fatalf("replay = %+v, first = %+v", replay, first)
	}
	requireErrorCode(t, request(api, "POST", path+"/init", `{"stationName":"Other","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, alice, "Idempotency-Key", "fc-1"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, request(api, "POST", path+"/init", `{"stationName":"Benzuber","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, alice),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	requireErrorCode(t, request(api, "POST", path+"/init", `{"stationName":"Benzuber","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`, bob, "Idempotency-Key", "fc-1"),
		http.StatusNotFound, "not_found", "")

	list := response[fuelCheckoutOrdersResponse](t, request(api, "GET", path+"/orders", "", alice), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].ID != first.ID {
		t.Fatalf("orders = %+v", list.Items)
	}
	if foreign := response[fuelCheckoutOrdersResponse](t, request(api, "GET", carPath(listCars(t, api, bob)[0].ID)+"/fuel-checkout/orders", "", bob), http.StatusOK); len(foreign.Items) != 0 {
		t.Fatalf("foreign orders = %+v", foreign.Items)
	}

	reconcilePath := fmt.Sprintf("%s/orders/%d/reconcile", path, first.ID)
	completed := response[pilot.FuelCheckoutOrder](t, request(api, "POST", reconcilePath, "{}", alice), http.StatusOK)
	if completed.Status != pilot.FuelCheckoutStatusCompleted || completed.LinkedExpenseID == nil || completed.SettledMinor != 250000 || completed.VolumeML != 50000 || completed.OFDFiscalKey == "" {
		t.Fatalf("completed = %+v", completed)
	}
	expenseID := *completed.LinkedExpenseID
	replayCompleted := response[pilot.FuelCheckoutOrder](t, request(api, "POST", reconcilePath, "{}", alice), http.StatusOK)
	if replayCompleted.LinkedExpenseID == nil || *replayCompleted.LinkedExpenseID != expenseID {
		t.Fatalf("reconcile replay = %+v", replayCompleted)
	}
	requireErrorCode(t, request(api, "POST", reconcilePath, `{"status":"completed","settledMinor":1000,"volumeMl":1000}`, alice),
		http.StatusConflict, "fuel_checkout_conflict", "")

	partialOrder := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init",
		`{"stationName":"Partial","fuelGrade":"АИ-98","authorizedMinor":200000,"volumeMl":40000}`, alice, "Idempotency-Key", "fc-2"), http.StatusCreated)
	partial := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, partialOrder.ID),
		`{"status":"partial","settledMinor":100000,"volumeMl":20000}`, alice), http.StatusOK)
	if partial.Status != pilot.FuelCheckoutStatusPartial || partial.LinkedExpenseID == nil || partial.SettledMinor != 100000 || partial.VolumeML != 20000 {
		t.Fatalf("partial = %+v", partial)
	}
	cancelledOrder := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init",
		`{"stationName":"Cancelled","fuelGrade":"АИ-95","authorizedMinor":200000,"volumeMl":40000}`, alice, "Idempotency-Key", "fc-3"), http.StatusCreated)
	cancelled := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, cancelledOrder.ID),
		`{"status":"cancelled"}`, alice), http.StatusOK)
	if cancelled.Status != pilot.FuelCheckoutStatusCancelled || cancelled.LinkedExpenseID != nil {
		t.Fatalf("cancelled = %+v", cancelled)
	}
	failedOrder := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init",
		`{"stationName":"Failed","fuelGrade":"АИ-95","authorizedMinor":200000,"volumeMl":40000}`, alice, "Idempotency-Key", "fc-4"), http.StatusCreated)
	failed := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, failedOrder.ID),
		`{"status":"failed"}`, alice), http.StatusOK)
	if failed.Status != pilot.FuelCheckoutStatusFailed || failed.LinkedExpenseID != nil {
		t.Fatalf("failed = %+v", failed)
	}
	var expenseCount int
	if err := fixture.db.Database().QueryRowContext(t.Context(), `SELECT COUNT(*) FROM expenses WHERE car_id = ?`, carID).Scan(&expenseCount); err != nil || expenseCount != 2 {
		t.Fatalf("expense count = %d, %v; want 2", expenseCount, err)
	}
	requireErrorCode(t, request(api, "POST", reconcilePath, "{}", bob), http.StatusNotFound, "not_found", "")
}
