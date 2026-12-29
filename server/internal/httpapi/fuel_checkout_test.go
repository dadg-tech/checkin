package httpapi_test

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"checkin/server/internal/httpapi"
	"checkin/server/internal/pilot"
)

type fuelCheckoutOrdersResponse struct {
	Items []pilot.FuelCheckoutOrder `json:"items"`
}

type failingFuelCheckoutAdapter struct{}

func (failingFuelCheckoutAdapter) Provider() string { return pilot.FuelCheckoutSandboxProvider }

func (failingFuelCheckoutAdapter) Init(_ context.Context, _ string, _ pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
	return pilot.FuelCheckoutInitResult{ExternalOrderID: "fail-1", Status: pilot.FuelCheckoutStatusAuthorized}, nil
}

func (failingFuelCheckoutAdapter) Reconcile(_ context.Context, _ pilot.FuelCheckoutOrder, _ *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
	return pilot.FuelCheckoutObservation{}, errors.New("provider offline")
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

func TestFuelCheckoutReconcileEmptyBodiesAndProgression(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	alice := loginAs(t, api, 9841)
	car := carPath(listCars(t, api, alice)[0].ID)
	path := car + "/fuel-checkout"
	initBody := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	initOrder := func(key string) pilot.FuelCheckoutOrder {
		t.Helper()
		return response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init", initBody, alice, "Idempotency-Key", key), http.StatusCreated)
	}

	emptyOrder := initOrder("fc-empty")
	completed := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, emptyOrder.ID), "", alice), http.StatusOK)
	if completed.Status != pilot.FuelCheckoutStatusCompleted || completed.LinkedExpenseID == nil {
		t.Fatalf("empty body reconcile = %+v", completed)
	}

	chunkedOrder := initOrder("fc-chunked")
	r := httptest.NewRequest("POST", fmt.Sprintf("%s/orders/%d/reconcile", path, chunkedOrder.ID), strings.NewReader(""))
	r.ContentLength = -1
	r.Header.Set("Content-Type", "application/json; charset=utf-8")
	r.AddCookie(alice)
	w := httptest.NewRecorder()
	api.ServeHTTP(w, r)
	chunked := response[pilot.FuelCheckoutOrder](t, w, http.StatusOK)
	if chunked.Status != pilot.FuelCheckoutStatusCompleted || chunked.LinkedExpenseID == nil {
		t.Fatalf("chunked empty body reconcile = %+v", chunked)
	}

	progressOrder := initOrder("fc-progress")
	reconcilePath := fmt.Sprintf("%s/orders/%d/reconcile", path, progressOrder.ID)
	dispensing := response[pilot.FuelCheckoutOrder](t, request(api, "POST", reconcilePath, `{"status":"dispensing"}`, alice), http.StatusOK)
	if dispensing.Status != pilot.FuelCheckoutStatusDispensing || dispensing.LinkedExpenseID != nil {
		t.Fatalf("dispensing = %+v", dispensing)
	}
	finished := response[pilot.FuelCheckoutOrder](t, request(api, "POST", reconcilePath, `{"status":"completed","settledMinor":250000,"volumeMl":50000}`, alice), http.StatusOK)
	if finished.Status != pilot.FuelCheckoutStatusCompleted || finished.LinkedExpenseID == nil {
		t.Fatalf("completed after dispensing = %+v", finished)
	}
}

func TestFuelCheckoutFamilyRolesForbidden(t *testing.T) {
	ctx := t.Context()
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	owner, editor, fuel := loginAs(t, api, 9850), loginAs(t, api, 9851), loginAs(t, api, 9852)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	ownerUser := memberID(t, fixture.db, 9850)
	grant := func(telegramID int64, key, role string) {
		t.Helper()
		invite, _, err := fixture.db.CreateFamilyInviteRole(ctx, ownerUser, carID, key, role)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fixture.db.AdmitGarageMember(ctx, telegramID, "", inviteCode(t, invite)); err != nil {
			t.Fatal(err)
		}
	}
	grant(9851, "family:editor", "editor")
	grant(9852, "family:fuel", "fuel_only")
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	for _, tc := range []struct {
		name   string
		cookie *http.Cookie
	}{{"editor", editor}, {"fuel_only", fuel}} {
		t.Run(tc.name, func(t *testing.T) {
			requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/init", body, tc.cookie, "Idempotency-Key", "role-"+tc.name),
				http.StatusForbidden, "forbidden", "")
			requireErrorCode(t, request(api, "GET", car+"/fuel-checkout/orders", "", tc.cookie),
				http.StatusForbidden, "forbidden", "")
			requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/orders/1/reconcile", "{}", tc.cookie),
				http.StatusForbidden, "forbidden", "")
		})
	}
}

func TestFuelCheckoutReadOnlyOwner(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	owner := devLogin(t, api)
	carID := listCars(t, api, owner)[0].ID
	path := carPath(carID) + "/fuel-checkout"
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	created := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init", body, owner, "Idempotency-Key", "ro-existing"), http.StatusCreated)
	if _, err := fixture.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites`); err != nil {
		t.Fatal(err)
	}
	requireErrorCode(t, request(api, "POST", path+"/init", body, owner, "Idempotency-Key", "ro-new"),
		http.StatusForbidden, "READ_ONLY", "")
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, created.ID), "{}", owner),
		http.StatusForbidden, "READ_ONLY", "")
	list := response[fuelCheckoutOrdersResponse](t, request(api, "GET", path+"/orders", "", owner), http.StatusOK)
	if len(list.Items) != 1 || list.Items[0].ID != created.ID {
		t.Fatalf("read-only orders = %+v", list.Items)
	}
}

func TestFuelCheckoutArchivedCarNotFound(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: pilot.NewSandboxFuelCheckout()}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	owner := loginAs(t, api, 9860)
	car := carPath(listCars(t, api, owner)[0].ID)
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), http.StatusNoContent)
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	requireErrorCode(t, request(api, "GET", car+"/fuel-checkout/orders", "", owner), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/init", body, owner, "Idempotency-Key", "archived"),
		http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "POST", car+"/fuel-checkout/orders/1/reconcile", "{}", owner),
		http.StatusNotFound, "not_found", "")
}

func TestFuelCheckoutAdapterFailureReturns502(t *testing.T) {
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: failingFuelCheckoutAdapter{}}
	fixture := openGarageWithConfig(t, devConfig(), cfg)
	api := fixture.handler
	owner := loginAs(t, api, 9870)
	car := carPath(listCars(t, api, owner)[0].ID)
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`
	created := response[pilot.FuelCheckoutOrder](t, request(api, "POST", car+"/fuel-checkout/init", body, owner, "Idempotency-Key", "failed-provider"), http.StatusCreated)
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/fuel-checkout/orders/%d/reconcile", car, created.ID), "{}", owner),
		http.StatusBadGateway, "fuel_checkout_unavailable", "")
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

	const partialInit = `{"stationName":"Partial","fuelGrade":"АИ-98","authorizedMinor":200000,"volumeMl":40000}`
	const changedPartialInit = `{"stationName":"Partial","fuelGrade":"АИ-98","authorizedMinor":200000,"volumeMl":41000}`
	partialOrder := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init",
		partialInit, alice, "Idempotency-Key", "fc-2"), http.StatusCreated)
	requireErrorCode(t, request(api, "POST", path+"/init", changedPartialInit, alice, "Idempotency-Key", "fc-2"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
	partial := response[pilot.FuelCheckoutOrder](t, request(api, "POST", fmt.Sprintf("%s/orders/%d/reconcile", path, partialOrder.ID),
		`{"status":"partial","settledMinor":100000,"volumeMl":20000}`, alice), http.StatusOK)
	if partial.Status != pilot.FuelCheckoutStatusPartial || partial.LinkedExpenseID == nil || partial.SettledMinor != 100000 || partial.VolumeML != 20000 {
		t.Fatalf("partial = %+v", partial)
	}
	partialReplay := response[pilot.FuelCheckoutOrder](t, request(api, "POST", path+"/init",
		partialInit, alice, "Idempotency-Key", "fc-2"), http.StatusOK)
	if partialReplay.ID != partial.ID || partialReplay.VolumeML != 20000 {
		t.Fatalf("partial init replay = %+v, want settled order %+v", partialReplay, partial)
	}
	requireErrorCode(t, request(api, "POST", path+"/init", changedPartialInit, alice, "Idempotency-Key", "fc-2"),
		http.StatusBadRequest, "validation_error", "Idempotency-Key")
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

type countingFuelCheckoutAdapter struct {
	*pilot.SandboxFuelCheckout
	calls     atomic.Int32
	entered   chan struct{}
	release   chan struct{}
	duplicate chan struct{}
}

func (a *countingFuelCheckoutAdapter) Init(ctx context.Context, key string, input pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
	switch a.calls.Add(1) {
	case 1:
		close(a.entered)
		select {
		case <-a.release:
		case <-ctx.Done():
			return pilot.FuelCheckoutInitResult{}, ctx.Err()
		}
	case 2:
		close(a.duplicate)
	}
	return a.SandboxFuelCheckout.Init(ctx, key, input)
}

func TestFuelCheckoutHTTPConcurrentInit(t *testing.T) {
	adapter := &countingFuelCheckoutAdapter{
		SandboxFuelCheckout: pilot.NewSandboxFuelCheckout(),
		entered:             make(chan struct{}),
		release:             make(chan struct{}),
		duplicate:           make(chan struct{}),
	}
	cfg := httpapi.Config{DataDir: t.TempDir(), FuelCheckout: adapter}
	api := openGarageWithConfig(t, devConfig(), cfg).handler
	alice, bob := loginAs(t, api, 9871), loginAs(t, api, 9872)
	aliceID, bobID := listCars(t, api, alice)[0].ID, listCars(t, api, bob)[0].ID
	path := carPath(aliceID) + "/fuel-checkout/init"
	body := `{"stationName":"Benzuber Sandbox","fuelGrade":"АИ-95","authorizedMinor":250000,"volumeMl":50000}`

	const requests = 32
	responses := make(chan *httptest.ResponseRecorder, requests)
	start := make(chan struct{})
	for range requests {
		go func() {
			<-start
			responses <- request(api, "POST", path, body, alice, "Idempotency-Key", "fc-1")
		}()
	}
	close(start)
	select {
	case <-adapter.entered:
	case <-time.After(5 * time.Second):
		close(adapter.release)
		t.Fatal("first provider init did not start")
	}
	select {
	case <-adapter.duplicate:
	case <-time.After(100 * time.Millisecond):
	}
	close(adapter.release)
	counts := make(map[int]int)
	var firstID int64
	for range requests {
		w := <-responses
		counts[w.Code]++
		if w.Code != http.StatusCreated && w.Code != http.StatusOK {
			t.Logf("init returned %d: %s", w.Code, w.Body.String())
			continue
		}
		order := response[pilot.FuelCheckoutOrder](t, w, w.Code)
		if firstID == 0 {
			firstID = order.ID
		}
		if order.ID != firstID || order.CarID != int64(aliceID) {
			t.Errorf("concurrent init returned order %+v, want ID %d on car %d", order, firstID, aliceID)
		}
	}
	if counts[http.StatusCreated] != 1 || counts[http.StatusOK] != 31 || counts[http.StatusConflict] != 0 || adapter.calls.Load() != 1 {
		t.Errorf("HTTP statuses = %v, adapter calls = %d, want one 201, thirty-one 200s, zero 409s and one call", counts, adapter.calls.Load())
	}
	other := response[pilot.FuelCheckoutOrder](t, request(api, "POST", carPath(bobID)+"/fuel-checkout/init", body, bob, "Idempotency-Key", "fc-1"), http.StatusCreated)
	if other.ID == firstID || other.CarID != int64(bobID) {
		t.Fatalf("other car init = %+v", other)
	}
}
