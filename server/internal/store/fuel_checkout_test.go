package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync/atomic"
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

func TestFuelCheckoutReservationsMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 147)
	if _, err := provider.DownTo(ctx, 146); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 97105)
	const insertOrder = `INSERT INTO fuel_checkout_orders
		(car_id, user_id, provider, external_order_id, idempotency_key, status, created_at, updated_at)
		VALUES (?, ?, 'sandbox', ?, ?, 'pending', '2026-12-28', '2026-12-28') RETURNING id`
	insert := func(t *testing.T, externalID, key string) int64 {
		t.Helper()
		return migrationValue[int64](t, db, insertOrder, car.scope.CarID, car.scope.UserID, externalID, key)
	}
	assertRejected := func(externalID, key string) {
		t.Helper()
		if _, err := db.DB.ExecContext(ctx, insertOrder, car.scope.CarID, car.scope.UserID, externalID, key); err == nil {
			t.Fatalf("insert accepted duplicate external ID %q or key %q", externalID, key)
		}
	}

	finalizedID := insert(t, "provider-order", "finalized")
	duplicateID := insert(t, "legacy-order", "finalized")
	collisionID := insert(t, "legacy-collision", "finalized")
	collisionKey := fmt.Sprintf("finalized:legacy:%d", collisionID)
	existingKeyID := insert(t, "existing-key", collisionKey)
	assertKey := func(id int64, want string) {
		t.Helper()
		if key := migrationValue[string](t, db, `SELECT idempotency_key FROM fuel_checkout_orders WHERE id = ?`, id); key != want {
			t.Fatalf("order %d key = %q, want %q", id, key, want)
		}
	}
	if _, err := provider.UpTo(ctx, 147); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	assertKey(finalizedID, "finalized")
	assertKey(duplicateID, fmt.Sprintf("finalized:legacy:%d", duplicateID))
	assertKey(collisionID, fmt.Sprintf("%s:legacy:%d", collisionKey, collisionID))
	assertKey(existingKeyID, collisionKey)
	t.Run("concurrent reservations", func(t *testing.T) {
		for _, key := range []string{"pending-1", "pending-2"} {
			t.Run(key, func(t *testing.T) {
				t.Parallel()
				insert(t, "", key)
			})
		}
	})
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM fuel_checkout_orders WHERE external_order_id = ''`); count != 2 {
		t.Fatalf("pending reservations = %d, want 2", count)
	}
	assertRejected("", "pending-1")
	assertRejected("provider-order", "other-key")
	lastID := insert(t, "deleted-order", "deleted")
	migrationExec(t, db, `DELETE FROM fuel_checkout_orders WHERE id = ?`, lastID)
	reservations := map[int64]string{}
	for _, key := range []string{"pending-1", "pending-2"} {
		id := migrationValue[int64](t, db, `SELECT id FROM fuel_checkout_orders WHERE idempotency_key = ?`, key)
		reservations[id] = key
	}
	assertCount := func(want int) {
		t.Helper()
		if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM fuel_checkout_orders`); count != want {
			t.Fatalf("orders = %d, want %d", count, want)
		}
	}
	assertExternalID := func(id int64, want string) {
		t.Helper()
		if externalID := migrationValue[string](t, db, `SELECT external_order_id FROM fuel_checkout_orders WHERE id = ?`, id); externalID != want {
			t.Fatalf("order %d external ID = %q, want %q", id, externalID, want)
		}
	}

	if _, err := provider.DownTo(ctx, 146); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	assertCount(6)
	assertExternalID(finalizedID, "provider-order")
	assertExternalID(duplicateID, "legacy-order")
	assertExternalID(collisionID, "legacy-collision")
	assertExternalID(existingKeyID, "existing-key")
	for id, key := range reservations {
		assertExternalID(id, fmt.Sprintf("pending-reservation:%d", id))
		assertKey(id, key)
	}
	legacyID := insert(t, "downgraded-order", "finalized")
	if legacyID <= lastID {
		t.Fatalf("order ID after rollback = %d, want greater than %d", legacyID, lastID)
	}
	assertRejected("provider-order", "other-key")
	deletedID := insert(t, "deleted-at-146", "deleted-at-146")
	migrationExec(t, db, `DELETE FROM fuel_checkout_orders WHERE id = ?`, deletedID)

	if _, err := provider.UpTo(ctx, 147); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	assertCount(7)
	assertExternalID(finalizedID, "provider-order")
	assertExternalID(duplicateID, "legacy-order")
	assertExternalID(collisionID, "legacy-collision")
	assertExternalID(existingKeyID, "existing-key")
	assertExternalID(legacyID, "downgraded-order")
	for id, key := range reservations {
		assertExternalID(id, "")
		assertKey(id, key)
	}
	if id := insert(t, "", "after-up"); id <= deletedID {
		t.Fatalf("order ID after re-upgrade = %d, want greater than %d", id, deletedID)
	}
}

func TestFuelCheckoutRequestedVolumeMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 149)
	if _, err := provider.DownTo(ctx, 148); err != nil {
		t.Fatal(err)
	}
	car := migrationCar(t, db, 97107)
	const insert = `INSERT INTO fuel_checkout_orders
		(car_id, user_id, provider, external_order_id, idempotency_key, status, volume_ml, created_at, updated_at)
		VALUES (?, ?, 'sandbox', ?, ?, ?, ?, '2026-12-28', '2026-12-28') RETURNING id`
	active := migrationValue[int64](t, db, insert, car.scope.CarID, car.scope.UserID, "active", "active", "dispensing", 40000)
	settled := migrationValue[int64](t, db, insert, car.scope.CarID, car.scope.UserID, "settled", "settled", "partial", 20000)

	if _, err := provider.UpTo(ctx, 149); err != nil {
		t.Fatal(err)
	}
	const requested = `SELECT COALESCE(requested_volume_ml, 0) FROM fuel_checkout_orders WHERE id = ?`
	if got := migrationValue[int64](t, db, requested, active); got != 40000 {
		t.Fatalf("active requested volume = %d, want 40000", got)
	}
	if got := migrationValue[int64](t, db, requested, settled); got != 0 {
		t.Fatalf("legacy settled order was assigned a requested volume: %d", got)
	}

	if _, err := provider.DownTo(ctx, 148); err != nil {
		t.Fatal(err)
	}
	if got := migrationValue[int64](t, db, `SELECT volume_ml FROM fuel_checkout_orders WHERE id = ?`, settled); got != 20000 {
		t.Fatalf("settled volume after rollback = %d, want 20000", got)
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
	input := pilot.FuelCheckoutInit{StationName: "Benzuber Sandbox", FuelGrade: "95", AuthorizedMinor: 250000, VolumeML: 50000}
	order, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, input, "existing-fiscal", now)
	if err != nil {
		t.Fatal(err)
	}
	dispensing := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusDispensing}
	midway, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, &dispensing, now)
	if err != nil || midway.Status != pilot.FuelCheckoutStatusDispensing || midway.LinkedExpenseID != nil {
		t.Fatalf("dispensing = %+v, %v", midway, err)
	}
	changed := input
	changed.VolumeML++
	if _, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, changed, "existing-fiscal", now); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("changed volume while dispensing = %v, want idempotency conflict", err)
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

type fuelCheckoutTestAdapter struct {
	*pilot.SandboxFuelCheckout
	init      func(context.Context, string, pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error)
	reconcile func(context.Context, pilot.FuelCheckoutOrder, *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error)
}

func (a fuelCheckoutTestAdapter) Init(ctx context.Context, key string, input pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
	if a.init != nil {
		return a.init(ctx, key, input)
	}
	return a.SandboxFuelCheckout.Init(ctx, key, input)
}

func (a fuelCheckoutTestAdapter) Reconcile(ctx context.Context, order pilot.FuelCheckoutOrder, observation *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
	if a.reconcile != nil {
		return a.reconcile(ctx, order, observation)
	}
	return a.SandboxFuelCheckout.Reconcile(ctx, order, observation)
}

func TestFuelCheckoutProviderCallsReleaseSQLiteWriter(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	if db.IsPostgres() {
		t.Skip("requires SQLite's single write connection")
	}
	car := provisionTestCar(t, db, 97106)
	ctx := WithActor(t.Context(), car.scope.UserID)
	sandbox := pilot.NewSandboxFuelCheckout()
	write := func(ctx context.Context, name string) error {
		ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
		defer cancel()
		_, err := db.DB.ExecContext(ctx, `UPDATE cars SET name = ? WHERE id = ?`, name, car.scope.CarID)
		return err
	}
	adapter := fuelCheckoutTestAdapter{
		SandboxFuelCheckout: sandbox,
		init: func(ctx context.Context, key string, input pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
			if err := write(ctx, "Init write"); err != nil {
				return pilot.FuelCheckoutInitResult{}, err
			}
			return sandbox.Init(ctx, key, input)
		},
		reconcile: func(ctx context.Context, order pilot.FuelCheckoutOrder, observation *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
			if err := write(ctx, "Reconcile write"); err != nil {
				return pilot.FuelCheckoutObservation{}, err
			}
			return sandbox.Reconcile(ctx, order, observation)
		},
	}
	input := pilot.FuelCheckoutInit{StationName: "Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000}
	now := time.Now()
	order, _, err := car.Pilot(nil).InitFuelCheckout(ctx, adapter, input, "writer", now)
	if err != nil {
		t.Fatal(err)
	}
	if name := migrationValue[string](t, db, `SELECT name FROM cars WHERE id = ?`, car.scope.CarID); name != "Init write" {
		t.Fatalf("car name after init = %q", name)
	}
	if _, err := car.Pilot(nil).ReconcileFuelCheckout(ctx, adapter, order.ID, nil, now); err != nil {
		t.Fatal(err)
	}
	if name := migrationValue[string](t, db, `SELECT name FROM cars WHERE id = ?`, car.scope.CarID); name != "Reconcile write" {
		t.Fatalf("car name after reconcile = %q", name)
	}
}

func TestFuelCheckoutInitResumesReservation(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97107)
	ctx := WithActor(t.Context(), car.scope.UserID)
	checkout := car.Pilot(nil)
	var keys []string
	adapter := fuelCheckoutTestAdapter{
		SandboxFuelCheckout: pilot.NewSandboxFuelCheckout(),
		init: func(_ context.Context, key string, _ pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
			keys = append(keys, key)
			if len(keys) == 1 {
				return pilot.FuelCheckoutInitResult{}, errors.New("lost provider response")
			}
			return pilot.FuelCheckoutInitResult{ExternalOrderID: "retried-order", Status: pilot.FuelCheckoutStatusAuthorized}, nil
		},
		reconcile: func(context.Context, pilot.FuelCheckoutOrder, *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
			t.Fatal("provider reconcile called for an unfinished reservation")
			return pilot.FuelCheckoutObservation{}, nil
		},
	}
	input := pilot.FuelCheckoutInit{StationName: "Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000}
	now := time.Now()
	if _, created, err := checkout.InitFuelCheckout(ctx, adapter, input, "retry-key", now); created || !errors.Is(err, pilot.ErrFuelCheckoutUnavailable) {
		t.Fatalf("first init: created = %v, err = %v", created, err)
	}
	orders, err := checkout.FuelCheckoutOrders(ctx)
	if err != nil || len(orders) != 1 || orders[0].Status != pilot.FuelCheckoutStatusPending || orders[0].ExternalOrderID != "" {
		t.Fatalf("orders after provider failure = %+v, err = %v", orders, err)
	}
	if _, err := checkout.ReconcileFuelCheckout(ctx, adapter, orders[0].ID, nil, now); !errors.Is(err, pilot.ErrFuelCheckoutUnavailable) {
		t.Fatalf("pending reconcile = %v, want unavailable", err)
	}
	changed := input
	changed.VolumeML++
	if _, _, err := checkout.InitFuelCheckout(ctx, adapter, changed, "retry-key", now); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("retry with changed payload = %v, want idempotency conflict", err)
	}
	retryAt := now.Add(time.Minute)
	finalized, created, err := checkout.InitFuelCheckout(ctx, adapter, input, "retry-key", retryAt)
	if err != nil || !created || finalized.ID != orders[0].ID || finalized.ExternalOrderID != "retried-order" ||
		finalized.Status != pilot.FuelCheckoutStatusAuthorized || finalized.CreatedAt != orders[0].CreatedAt ||
		finalized.UpdatedAt != retryAt.UTC().Format(time.RFC3339Nano) {
		t.Fatalf("retry = %+v, created = %v, err = %v", finalized, created, err)
	}
	if len(keys) != 2 || keys[0] != "retry-key" || keys[1] != keys[0] {
		t.Fatalf("provider init keys = %q, want the same key on both attempts", keys)
	}
	if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM fuel_checkout_orders WHERE car_id = ?`, car.scope.CarID); count != 1 {
		t.Fatalf("orders after retry = %d, want 1", count)
	}
}

func TestFuelCheckoutReconcileRace(t *testing.T) {
	for _, name := range []string{"matching observation", "conflicting observation"} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			db := openStoreForCarTest(t)
			car := provisionTestCar(t, db, 97108)
			ctx := WithActor(t.Context(), car.scope.UserID)
			checkout := car.Pilot(nil)
			sandbox := pilot.NewSandboxFuelCheckout()
			hook, err := db.CreateWebhook(ctx, car.scope.UserID, WebhookInput{
				URL:    "https://hooks.example.test/checkin",
				Events: []string{domain.WebhookEventFuelCheckoutCompleted},
			}, "v1.encrypted")
			if err != nil {
				t.Fatal(err)
			}
			input := pilot.FuelCheckoutInit{StationName: "Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000}
			now := time.Now()
			order, _, err := checkout.InitFuelCheckout(ctx, sandbox, input, "reconcile-race", now)
			if err != nil {
				t.Fatal(err)
			}
			settled := pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusCompleted, SettledMinor: 4000, VolumeML: 8000}
			next := settled
			conflicting := name == "conflicting observation"
			if conflicting {
				next.SettledMinor++
			}
			var winner pilot.FuelCheckoutOrder
			adapter := fuelCheckoutTestAdapter{
				SandboxFuelCheckout: sandbox,
				reconcile: func(ctx context.Context, order pilot.FuelCheckoutOrder, _ *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
					ctx, cancel := context.WithTimeout(ctx, 500*time.Millisecond)
					defer cancel()
					var err error
					winner, err = checkout.ReconcileFuelCheckout(ctx, sandbox, order.ID, &settled, now)
					return next, err
				},
			}
			got, err := checkout.ReconcileFuelCheckout(ctx, adapter, order.ID, nil, now.Add(time.Minute))
			if winner.LinkedExpenseID == nil {
				t.Fatalf("competing reconcile did not settle: winner = %+v, err = %v", winner, err)
			}
			if conflicting {
				if !errors.Is(err, pilot.ErrFuelCheckoutConflict) {
					t.Fatalf("racing reconcile = %v, want conflict", err)
				}
			} else if err != nil || got.ID != winner.ID || got.LinkedExpenseID == nil ||
				*got.LinkedExpenseID != *winner.LinkedExpenseID || got.UpdatedAt != winner.UpdatedAt {
				t.Fatalf("racing reconcile = %+v, err = %v, want winning order %+v", got, err, winner)
			}
			if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM expenses WHERE car_id = ?`, car.scope.CarID); count != 1 {
				t.Fatalf("expenses = %d, want 1", count)
			}
			if count := migrationValue[int](t, db, `SELECT COUNT(*) FROM webhook_deliveries WHERE webhook_id = ?`, hook.ID); count != 1 {
				t.Fatalf("webhook deliveries = %d, want 1", count)
			}
		})
	}
}

func TestFuelCheckoutConcurrentInit(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97109)
	other := provisionTestCar(t, db, 97110)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	sandbox := pilot.NewSandboxFuelCheckout()
	var initCalls atomic.Int32
	entered, release := make(chan struct{}), make(chan struct{})
	adapter := fuelCheckoutTestAdapter{
		SandboxFuelCheckout: sandbox,
		init: func(ctx context.Context, key string, input pilot.FuelCheckoutInit) (pilot.FuelCheckoutInitResult, error) {
			if initCalls.Add(1) == 1 {
				close(entered)
				select {
				case <-release:
				case <-ctx.Done():
					return pilot.FuelCheckoutInitResult{}, ctx.Err()
				}
			}
			return sandbox.Init(ctx, key, input)
		},
	}
	type result struct {
		order   pilot.FuelCheckoutOrder
		created bool
		err     error
	}
	const requests = 32
	results := make(chan result, requests)
	start := make(chan struct{})
	input := pilot.FuelCheckoutInit{StationName: "Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000}
	for range requests {
		go func() {
			<-start
			order, created, err := car.Pilot(nil).InitFuelCheckout(WithActor(ctx, car.scope.UserID), adapter, input, "fc-1", time.Now())
			results <- result{order, created, err}
		}()
	}
	close(start)
	select {
	case <-entered:
	case <-ctx.Done():
		t.Fatal("first provider init did not start")
	}
	otherOrder, created, err := other.Pilot(nil).InitFuelCheckout(WithActor(ctx, other.scope.UserID), sandbox, input, "fc-1", time.Now())
	close(release)
	if err != nil || !created || otherOrder.CarID != int64(other.scope.CarID) {
		t.Errorf("other car init = %+v, created = %v, err = %v", otherOrder, created, err)
	}
	var createdCount, replayCount, conflictCount int
	var firstID int64
	for range requests {
		got := <-results
		switch {
		case errors.Is(got.err, pilot.ErrFuelCheckoutConflict), errors.Is(got.err, ErrIdempotencyConflict):
			conflictCount++
		case got.err != nil:
			t.Errorf("concurrent init: %v", got.err)
		default:
			if firstID == 0 {
				firstID = got.order.ID
			}
			if got.order.ID != firstID || got.order.ID == otherOrder.ID {
				t.Errorf("concurrent init returned order %d, want %d, distinct from %d", got.order.ID, firstID, otherOrder.ID)
			}
			if got.created {
				createdCount++
			} else {
				replayCount++
			}
		}
	}
	if createdCount != 1 || replayCount != 31 || conflictCount != 0 || initCalls.Load() != 1 {
		t.Fatalf("created = %d, replays = %d, conflicts = %d, adapter calls = %d, want 1/31/0/1", createdCount, replayCount, conflictCount, initCalls.Load())
	}
}

func TestFuelCheckoutReconcileIgnoresStaleNonTerminalState(t *testing.T) {
	t.Parallel()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 97111)
	ctx := WithActor(t.Context(), car.scope.UserID)
	checkout := car.Pilot(nil)
	sandbox := pilot.NewSandboxFuelCheckout()
	input := pilot.FuelCheckoutInit{StationName: "Sandbox", FuelGrade: "95", AuthorizedMinor: 5000, VolumeML: 10000}
	now := time.Now()
	order, _, err := checkout.InitFuelCheckout(ctx, sandbox, input, "stale-reconcile", now)
	if err != nil {
		t.Fatal(err)
	}
	var winner pilot.FuelCheckoutOrder
	adapter := fuelCheckoutTestAdapter{
		SandboxFuelCheckout: sandbox,
		reconcile: func(ctx context.Context, order pilot.FuelCheckoutOrder, _ *pilot.FuelCheckoutObservation) (pilot.FuelCheckoutObservation, error) {
			var err error
			winner, err = checkout.ReconcileFuelCheckout(ctx, sandbox, order.ID, &pilot.FuelCheckoutObservation{
				Status: pilot.FuelCheckoutStatusDispensing,
			}, now.Add(2*time.Minute))
			return pilot.FuelCheckoutObservation{Status: pilot.FuelCheckoutStatusAuthorized}, err
		},
	}
	got, err := checkout.ReconcileFuelCheckout(ctx, adapter, order.ID, nil, now.Add(time.Minute))
	if err != nil || winner.Status != pilot.FuelCheckoutStatusDispensing || got.Status != winner.Status || got.UpdatedAt != winner.UpdatedAt {
		t.Fatalf("stale reconcile = %+v, err = %v, want winning order %+v", got, err, winner)
	}
	orders, err := checkout.FuelCheckoutOrders(ctx)
	if err != nil || len(orders) != 1 || orders[0].Status != winner.Status || orders[0].UpdatedAt != winner.UpdatedAt {
		t.Fatalf("persisted orders = %+v, err = %v, want winning order %+v", orders, err, winner)
	}
}
