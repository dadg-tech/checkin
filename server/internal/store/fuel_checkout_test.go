package store

import (
	"errors"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

func TestFuelCheckoutAndWebhooksMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 134)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"fuel_checkout_orders", "user_webhooks", "webhook_deliveries"} {
		if exists, err := db.TableExists(ctx, table); err != nil || exists {
			t.Fatalf("%s exists after down: %v, %v", table, exists, err)
		}
	}
	if _, err := provider.UpTo(ctx, 142); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"fuel_checkout_orders", "user_webhooks", "webhook_deliveries"} {
		if exists, err := db.TableExists(ctx, table); err != nil || !exists {
			t.Fatalf("%s missing after up: %v, %v", table, exists, err)
		}
	}
	assertMigrationForeignKeys(t, db)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	if exists, _ := db.TableExists(ctx, "webhook_deliveries"); exists {
		t.Fatal("webhook_deliveries survived down migration")
	}
	if _, err := provider.UpTo(ctx, 142); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
}

func TestFuelCheckoutInitReconcileIdempotencyAndWebhooks(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97101)
	ctx = WithActor(ctx, car.scope.UserID)
	adapter := pilot.NewSandboxFuelCheckout()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	enabled := true
	hook, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
		URL: "https://hooks.example.test/checkin", Enabled: &enabled,
		Events: []string{domain.WebhookEventFuelCheckoutCompleted, domain.WebhookEventFuelCheckoutPartial,
			domain.WebhookEventFuelCheckoutCancelled, domain.WebhookEventFuelCheckoutFailed},
	}, "v1.encrypted")
	if err != nil {
		t.Fatal(err)
	}

	input := pilot.FuelCheckoutInit{StationName: "Benzuber Sandbox", FuelGrade: "АИ-95", AuthorizedMinor: 250000, VolumeML: 50000}
	order, created, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, input, "key-1", now)
	if err != nil || !created {
		t.Fatalf("init = %+v, %v, %v", order, created, err)
	}
	if order.Status != pilot.FuelCheckoutStatusAuthorized || order.Provider != pilot.FuelCheckoutSandboxProvider || order.ExternalOrderID == "" || order.CarID != int64(car.scope.CarID) {
		t.Fatalf("order = %+v", order)
	}
	replay, created, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, input, "key-1", now)
	if err != nil || created || replay.ID != order.ID {
		t.Fatalf("init replay = %+v, %v, %v", replay, created, err)
	}
	changed := input
	changed.StationName = "Other station"
	if _, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, changed, "key-1", now); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed init = %v, want idempotency conflict", err)
	}
	changedVolume := input
	changedVolume.VolumeML = 55000
	if _, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, changedVolume, "key-1", now); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed volume replay = %v, want idempotency conflict", err)
	}

	completed := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusCompleted, SettledMinor: 240000, VolumeML: 48000, OFDFiscalKey: "fiscal-1"}
	reconciled, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &completed, now)
	if err != nil {
		t.Fatal(err)
	}
	if reconciled.Status != pilot.FuelCheckoutStatusCompleted || reconciled.SettledMinor != 240000 || reconciled.VolumeML != 48000 ||
		reconciled.OFDFiscalKey != "fiscal-1" || reconciled.LinkedExpenseID == nil {
		t.Fatalf("reconciled = %+v", reconciled)
	}
	expenseID := *reconciled.LinkedExpenseID
	var amount, liters int64
	var category, tank, ofd, source string
	var full int
	if err := db.DB.QueryRowContext(ctx, `SELECT amount_kopecks, liters_ml, category, tank_status, is_full_tank, ofd_fiscal_key, source
		FROM expenses WHERE car_id = ? AND id = ?`, car.scope.CarID, expenseID).Scan(&amount, &liters, &category, &tank, &full, &ofd, &source); err != nil {
		t.Fatal(err)
	}
	if amount != 240000 || liters != 48000 || category != "fuel" || tank != "unknown" || full != 0 || ofd != "fiscal-1" || source != "manual" {
		t.Fatalf("expense = amount %d liters %d category %q tank %q full %d ofd %q source %q", amount, liters, category, tank, full, ofd, source)
	}
	again, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &completed, now)
	if err != nil || again.LinkedExpenseID == nil || *again.LinkedExpenseID != expenseID {
		t.Fatalf("idempotent reconcile = %+v, %v", again, err)
	}
	changedResult := completed
	changedResult.SettledMinor = 1000
	if _, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &changedResult, now); !errors.Is(err, pilot.ErrFuelCheckoutConflict) {
		t.Fatalf("changed reconcile = %v, want conflict", err)
	}

	cancelledInput := input
	cancelledInput.StationName = "Cancelled station"
	cancelledOrder, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, cancelledInput, "key-2", now)
	if err != nil {
		t.Fatal(err)
	}
	cancelledObs := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusCancelled}
	cancelled, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, cancelledOrder.ID, &cancelledObs, now)
	if err != nil || cancelled.LinkedExpenseID != nil || cancelled.SettledMinor != 0 || cancelled.VolumeML != 0 {
		t.Fatalf("cancelled = %+v, %v", cancelled, err)
	}

	failedInput := input
	failedInput.StationName = "Failed station"
	failedOrder, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, failedInput, "key-3", now)
	if err != nil {
		t.Fatal(err)
	}
	failedObs := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusFailed}
	failed, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, failedOrder.ID, &failedObs, now)
	if err != nil || failed.LinkedExpenseID != nil || failed.Status != pilot.FuelCheckoutStatusFailed {
		t.Fatalf("failed = %+v, %v", failed, err)
	}

	partialInput := input
	partialInput.StationName = "Partial station"
	partialOrder, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, partialInput, "key-4", now)
	if err != nil {
		t.Fatal(err)
	}
	partialObs := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusPartial, SettledMinor: 100000, VolumeML: 20000}
	partial, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, partialOrder.ID, &partialObs, now)
	if err != nil || partial.LinkedExpenseID == nil {
		t.Fatalf("partial = %+v, %v", partial, err)
	}
	if _, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, partialOrder.ID, &partialObs, now); err != nil {
		t.Fatalf("partial replay: %v", err)
	}
	if err := db.DB.QueryRowContext(ctx, `SELECT tank_status, is_full_tank FROM expenses WHERE car_id = ? AND id = ?`, car.scope.CarID, *partial.LinkedExpenseID).Scan(&tank, &full); err != nil || tank != "unknown" || full != 0 {
		t.Fatalf("partial expense tank = %q full=%d err=%v", tank, full, err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", car.scope.CarID); count != 2 {
		t.Fatalf("fuel expenses = %d, want 2 (completed + partial)", count)
	}

	orders, err := car.Pilot(nil).FuelCheckoutOrders(ctx)
	if err != nil || len(orders) != 4 {
		t.Fatalf("orders = %d, %v", len(orders), err)
	}
	otherCar := provisionTestCar(t, db, 97102)
	otherCtx := WithActor(ctx, otherCar.scope.UserID)
	if _, err := otherCar.Pilot(nil).ReconcileFuelCheckout(otherCtx, adapter, order.ID, &completed, now); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign car reconcile = %v, want not found", err)
	}

	var deliveries int
	if err := db.DB.QueryRowContext(ctx, `SELECT COUNT(*) FROM webhook_deliveries WHERE webhook_id = ?`, hook.ID).Scan(&deliveries); err != nil || deliveries != 4 {
		t.Fatalf("webhook deliveries = %d, %v, want 4 terminal events", deliveries, err)
	}
	var event, payload string
	if err := db.DB.QueryRowContext(ctx, `SELECT event_type, payload_json FROM webhook_deliveries WHERE webhook_id = ? ORDER BY id LIMIT 1`, hook.ID).Scan(&event, &payload); err != nil {
		t.Fatal(err)
	}
	if event != domain.WebhookEventFuelCheckoutCompleted || !strings.Contains(payload, order.ExternalOrderID) || !strings.Contains(payload, "fuel_checkout.completed") {
		t.Fatalf("first delivery = %q %s", event, payload)
	}
}

func TestFuelCheckoutIntermediateStatesAndExistingFiscalExpense(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97104)
	ctx = WithActor(ctx, car.scope.UserID)
	adapter := pilot.NewSandboxFuelCheckout()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)

	preExisting, inserted, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
		Date: "2026-12-01", Category: domain.Fuel, Amount: 123456, Source: domain.Manual,
		TankStatus: domain.TankUnknown, Comment: "Manual receipt", OFDFiscalKey: "fiscal-shared",
	}, "manual-ofd", nil)
	if err != nil || !inserted {
		t.Fatalf("pre-existing expense = %+v inserted=%v err=%v", preExisting, inserted, err)
	}
	order, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, pilot.FuelCheckoutInit{
		StationName: "Benzuber Sandbox", FuelGrade: "95", AuthorizedMinor: 250000, VolumeML: 50000,
	}, "existing-fiscal", now)
	if err != nil {
		t.Fatal(err)
	}
	dispensing := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusDispensing}
	midway, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &dispensing, now)
	if err != nil || midway.Status != pilot.FuelCheckoutStatusDispensing || midway.LinkedExpenseID != nil {
		t.Fatalf("dispensing = %+v, %v", midway, err)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", car.scope.CarID); count != 1 {
		t.Fatalf("expenses during dispensing = %d, want 1", count)
	}
	completed := pilot.FuelCheckoutObservation{
		Status: pilot.FuelCheckoutStatusCompleted, SettledMinor: 240000, VolumeML: 48000, OFDFiscalKey: "fiscal-shared",
	}
	reconciled, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &completed, now)
	if err != nil {
		t.Fatal(err)
	}
	if reconciled.LinkedExpenseID == nil || *reconciled.LinkedExpenseID != preExisting.ID {
		t.Fatalf("reconciled = %+v, want linked expense %d", reconciled, preExisting.ID)
	}
	if count := migrationValue[int](t, db, "SELECT COUNT(*) FROM expenses WHERE car_id = ?", car.scope.CarID); count != 1 {
		t.Fatalf("expenses after completion = %d, want 1 (linked pre-existing)", count)
	}
}

func TestFuelCheckoutSettlesNonRUBLedger(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97103)
	ctx = WithActor(ctx, car.scope.UserID)
	migrationExec(t, db, "UPDATE cars SET currency = 'USD' WHERE id = ?", car.scope.CarID)
	adapter := pilot.NewSandboxFuelCheckout()
	now := time.Date(2026, 12, 28, 12, 0, 0, 0, time.UTC)
	order, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, pilot.FuelCheckoutInit{
		StationName: "Benzuber Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000,
	}, "usd-1", now)
	if err != nil {
		t.Fatal(err)
	}
	obs := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusCompleted, SettledMinor: 4800, VolumeML: 10000}
	reconciled, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &obs, now)
	if err != nil || reconciled.LinkedExpenseID == nil {
		t.Fatalf("reconcile USD = %+v, %v", reconciled, err)
	}
	var currency string
	if err := db.DB.QueryRowContext(ctx, "SELECT ledger_currency FROM expenses WHERE id = ?", *reconciled.LinkedExpenseID).Scan(&currency); err != nil || currency != "USD" {
		t.Fatalf("expense currency = %q, %v", currency, err)
	}
}
