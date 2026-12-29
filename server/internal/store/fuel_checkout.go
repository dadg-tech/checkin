package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/pilot"
)

const fuelCheckoutColumns = `id, car_id, user_id, provider, external_order_id, idempotency_key,
	status, authorized_minor, settled_minor, volume_ml, fuel_grade, station_name, ofd_fiscal_key,
	linked_expense_id, created_at, updated_at, requested_volume_ml`

const fuelCheckoutSelect = `SELECT ` + fuelCheckoutColumns + ` FROM fuel_checkout_orders`

type fuelInitKey struct {
	carID domain.CarID
	key   string
}

type fuelInitLock struct {
	mu   sync.Mutex
	refs int
}

func (s *storeCore) lockFuelInit(carID domain.CarID, key string) func() {
	lockKey := fuelInitKey{carID: carID, key: key}
	s.fuelInitMu.Lock()
	if s.fuelInitLocks == nil {
		s.fuelInitLocks = make(map[fuelInitKey]*fuelInitLock)
	}
	lock := s.fuelInitLocks[lockKey]
	if lock == nil {
		lock = &fuelInitLock{}
		s.fuelInitLocks[lockKey] = lock
	}
	lock.refs++
	s.fuelInitMu.Unlock()

	lock.mu.Lock()
	return func() {
		lock.mu.Unlock()
		s.fuelInitMu.Lock()
		lock.refs--
		if lock.refs == 0 {
			delete(s.fuelInitLocks, lockKey)
		}
		s.fuelInitMu.Unlock()
	}
}

func scanFuelCheckoutOrder(row scanner) (pilot.FuelCheckoutOrder, error) {
	var order pilot.FuelCheckoutOrder
	var linked sql.NullInt64
	err := row.Scan(&order.ID, &order.CarID, &order.UserID, &order.Provider, &order.ExternalOrderID,
		&order.IdempotencyKey, &order.Status, &order.AuthorizedMinor, &order.SettledMinor, &order.VolumeML,
		&order.FuelGrade, &order.StationName, &order.OFDFiscalKey, &linked, &order.CreatedAt, &order.UpdatedAt, &order.RequestedVolumeML)
	if errors.Is(err, sql.ErrNoRows) {
		return order, ErrNotFound
	}
	if err != nil {
		return order, err
	}
	if linked.Valid {
		value := linked.Int64
		order.LinkedExpenseID = &value
	}
	return order, nil
}

// InitFuelCheckout commits a reservation before calling the provider. Retries
// reuse the reservation and send the same idempotency key to the provider.
func (s PilotStore) InitFuelCheckout(ctx context.Context, adapter pilot.FuelCheckoutAdapter, input pilot.FuelCheckoutInit, key string, now time.Time) (pilot.FuelCheckoutOrder, bool, error) {
	if adapter == nil {
		return pilot.FuelCheckoutOrder{}, false, errors.New("fuel checkout adapter is not configured")
	}
	key = strings.TrimSpace(key)
	if key == "" {
		return pilot.FuelCheckoutOrder{}, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	if err := pilot.NormalizeFuelCheckoutInit(&input, adapter.Provider()); err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}

	unlock := s.car.account.lockFuelInit(s.car.scope.CarID, key)
	defer unlock()

	order, err := s.reserveFuelCheckout(ctx, input, key, now)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	if order.ExternalOrderID != "" {
		return order, false, nil
	}

	result, err := adapter.Init(ctx, key, input)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, false, fmt.Errorf("%w: %v", pilot.ErrFuelCheckoutUnavailable, err)
	}
	result.ExternalOrderID = strings.TrimSpace(result.ExternalOrderID)
	if result.ExternalOrderID == "" || len(result.ExternalOrderID) > 200 || strings.IndexFunc(result.ExternalOrderID, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return pilot.FuelCheckoutOrder{}, false, errors.New("fuel checkout provider returned an invalid order id")
	}
	if !pilot.ValidFuelCheckoutStatus(result.Status) || pilot.IsTerminalFuelCheckout(result.Status) {
		return pilot.FuelCheckoutOrder{}, false, errors.New("fuel checkout provider returned an invalid initial status")
	}

	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	defer tx.Rollback()
	if err := s.requireOwner(ctx, tx); err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	current, err := scanFuelCheckoutOrder(tx.QueryRowContext(ctx, fuelCheckoutSelect+` WHERE car_id = ? AND id = ?`, s.car.scope.CarID, order.ID))
	if err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	if current.ExternalOrderID != "" {
		if current.ExternalOrderID != result.ExternalOrderID {
			return pilot.FuelCheckoutOrder{}, false, pilot.ErrFuelCheckoutConflict
		}
		return current, false, nil
	}

	current, err = scanFuelCheckoutOrder(tx.QueryRowContext(ctx, `UPDATE fuel_checkout_orders
		SET external_order_id = ?, status = ?, updated_at = ?
		WHERE id = ? AND car_id = ? AND external_order_id = ''
		RETURNING `+fuelCheckoutColumns,
		result.ExternalOrderID, result.Status, now.UTC().Format(time.RFC3339Nano), current.ID, s.car.scope.CarID))
	if err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	if err := tx.Commit(); err != nil {
		return pilot.FuelCheckoutOrder{}, false, err
	}
	return current, true, nil
}

func (s PilotStore) reserveFuelCheckout(ctx context.Context, input pilot.FuelCheckoutInit, key string, now time.Time) (pilot.FuelCheckoutOrder, error) {
	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	defer tx.Rollback()
	if err := s.requireOwner(ctx, tx); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	const selectReservation = fuelCheckoutSelect + ` WHERE car_id = ? AND idempotency_key = ?`
	existing, err := scanFuelCheckoutOrder(tx.QueryRowContext(ctx, selectReservation, s.car.scope.CarID, key))
	if err == nil {
		return replayFuelCheckout(existing, input)
	}
	if !errors.Is(err, ErrNotFound) {
		return pilot.FuelCheckoutOrder{}, err
	}

	createdAt := now.UTC().Format(time.RFC3339Nano)
	order, err := scanFuelCheckoutOrder(tx.QueryRowContext(ctx, `INSERT INTO fuel_checkout_orders (
		car_id, user_id, provider, external_order_id, idempotency_key, status, authorized_minor,
		volume_ml, requested_volume_ml, fuel_grade, station_name, created_at, updated_at
	) VALUES (?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)
	ON CONFLICT (car_id, idempotency_key) DO NOTHING
	RETURNING `+fuelCheckoutColumns,
		s.car.scope.CarID, s.car.scope.UserID, input.Provider, key, pilot.FuelCheckoutStatusPending,
		input.AuthorizedMinor, input.VolumeML, input.VolumeML, input.FuelGrade, input.StationName, createdAt, createdAt))
	// Another process can reserve this key between the SELECT and INSERT.
	// The targeted conflict clause keeps the transaction usable for this lookup.
	if errors.Is(err, ErrNotFound) {
		existing, err := scanFuelCheckoutOrder(tx.QueryRowContext(ctx, selectReservation, s.car.scope.CarID, key))
		if err != nil {
			return pilot.FuelCheckoutOrder{}, err
		}
		return replayFuelCheckout(existing, input)
	}
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	if err := tx.Commit(); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	return order, nil
}

func replayFuelCheckout(existing pilot.FuelCheckoutOrder, input pilot.FuelCheckoutInit) (pilot.FuelCheckoutOrder, error) {
	same := existing.Provider == input.Provider && existing.StationName == input.StationName &&
		existing.FuelGrade == input.FuelGrade && existing.AuthorizedMinor == input.AuthorizedMinor
	requested := existing.RequestedVolumeML
	if requested == nil && !pilot.IsTerminalFuelCheckout(existing.Status) {
		requested = &existing.VolumeML
	}
	if !same || requested != nil && *requested != input.VolumeML {
		return pilot.FuelCheckoutOrder{}, ErrIdempotencyConflict
	}
	return existing, nil
}

func (s PilotStore) FuelCheckoutOrders(ctx context.Context) ([]pilot.FuelCheckoutOrder, error) {
	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.requireOwner(ctx, tx); err != nil {
		return nil, err
	}
	rows, err := tx.QueryContext(ctx, fuelCheckoutSelect+` WHERE car_id = ? ORDER BY id DESC`, s.car.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	orders := make([]pilot.FuelCheckoutOrder, 0)
	for rows.Next() {
		order, err := scanFuelCheckoutOrder(rows)
		if err != nil {
			return nil, err
		}
		orders = append(orders, order)
	}
	return orders, rows.Err()
}

// ReconcileFuelCheckout moves an order to the provider's current state. A
// terminal order is immutable: repeating the same observation returns it and
// never creates another expense, while a changed result conflicts.
func (s PilotStore) ReconcileFuelCheckout(ctx context.Context, adapter pilot.FuelCheckoutAdapter, id int64, observation *pilot.FuelCheckoutObservation, now time.Time) (pilot.FuelCheckoutOrder, error) {
	if adapter == nil {
		return pilot.FuelCheckoutOrder{}, errors.New("fuel checkout adapter is not configured")
	}
	readTx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	defer readTx.Rollback()
	if err := s.requireOwner(ctx, readTx); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	order, err := scanFuelCheckoutOrder(readTx.QueryRowContext(ctx, fuelCheckoutSelect+` WHERE car_id = ? AND id = ?`, s.car.scope.CarID, id))
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	if pilot.IsTerminalFuelCheckout(order.Status) {
		if observation != nil {
			observed := *observation
			if err := pilot.NormalizeFuelCheckoutObservation(order, &observed); err != nil {
				return pilot.FuelCheckoutOrder{}, err
			}
		}
		return order, nil
	}
	if order.ExternalOrderID == "" {
		return pilot.FuelCheckoutOrder{}, pilot.ErrFuelCheckoutUnavailable
	}
	if err := readTx.Rollback(); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}

	next, err := adapter.Reconcile(ctx, order, observation)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, fmt.Errorf("%w: %v", pilot.ErrFuelCheckoutUnavailable, err)
	}
	if err := pilot.NormalizeFuelCheckoutObservation(order, &next); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}

	tx, err := s.car.DB.BeginTx(ctx, nil)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	defer tx.Rollback()
	if err := s.requireOwner(ctx, tx); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	order, err = scanFuelCheckoutOrder(tx.QueryRowContext(ctx, fuelCheckoutSelect+` WHERE car_id = ? AND id = ?`, s.car.scope.CarID, id))
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	if err := pilot.NormalizeFuelCheckoutObservation(order, &next); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	if pilot.IsTerminalFuelCheckout(order.Status) ||
		(!pilot.IsTerminalFuelCheckout(next.Status) && pilot.FuelCheckoutStatusRank(next.Status) <= pilot.FuelCheckoutStatusRank(order.Status)) {
		return order, nil
	}

	updatedAt := now.UTC().Format(time.RFC3339Nano)
	order.Status = next.Status
	if pilot.FuelCheckoutLogsExpense(next.Status) {
		order.SettledMinor = next.SettledMinor
		order.VolumeML = next.VolumeML
		order.OFDFiscalKey = next.OFDFiscalKey
		expense, err := s.createFuelCheckoutExpense(ctx, tx, order, now)
		if err != nil {
			return pilot.FuelCheckoutOrder{}, err
		}
		order.LinkedExpenseID = &expense.ID
	} else if pilot.IsTerminalFuelCheckout(next.Status) {
		order.SettledMinor = 0
		order.VolumeML = 0
		order.OFDFiscalKey = ""
	}
	order.UpdatedAt = updatedAt
	_, err = tx.ExecContext(ctx, `UPDATE fuel_checkout_orders
		SET status = ?, settled_minor = ?, volume_ml = ?, ofd_fiscal_key = ?, linked_expense_id = ?, updated_at = ?
		WHERE id = ? AND car_id = ?`,
		order.Status, order.SettledMinor, order.VolumeML, order.OFDFiscalKey, order.LinkedExpenseID, updatedAt, order.ID, s.car.scope.CarID)
	if err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	if event := fuelCheckoutWebhookEvent(order.Status); event != "" {
		if err := enqueueWebhookEventTx(ctx, tx, domain.UserID(order.UserID), domain.CarID(order.CarID), event, order, now); err != nil {
			return pilot.FuelCheckoutOrder{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return pilot.FuelCheckoutOrder{}, err
	}
	return order, nil
}

func fuelCheckoutWebhookEvent(status string) string {
	switch status {
	case pilot.FuelCheckoutStatusCompleted:
		return domain.WebhookEventFuelCheckoutCompleted
	case pilot.FuelCheckoutStatusPartial:
		return domain.WebhookEventFuelCheckoutPartial
	case pilot.FuelCheckoutStatusCancelled:
		return domain.WebhookEventFuelCheckoutCancelled
	case pilot.FuelCheckoutStatusFailed:
		return domain.WebhookEventFuelCheckoutFailed
	}
	return ""
}

func (s PilotStore) createFuelCheckoutExpense(ctx context.Context, tx *sql.Tx, order pilot.FuelCheckoutOrder, now time.Time) (domain.Expense, error) {
	sum := sha256.Sum256([]byte(order.Provider + "\x00" + order.ExternalOrderID))
	key := "fuel-checkout:" + hex.EncodeToString(sum[:32])
	external := "fuel-checkout:" + hex.EncodeToString(sum[:16])
	liters := order.VolumeML
	amount := domain.Kopecks(order.SettledMinor)
	comment := strings.TrimSpace(order.StationName + " " + order.FuelGrade)
	currency, err := s.car.currency(ctx, tx)
	if err != nil {
		return domain.Expense{}, err
	}
	if order.OFDFiscalKey != "" {
		var existingID int64
		err := tx.QueryRowContext(ctx, `SELECT id FROM expenses WHERE car_id = ? AND ofd_fiscal_key = ? AND category = ?`,
			s.car.scope.CarID, order.OFDFiscalKey, domain.Fuel).Scan(&existingID)
		if err == nil {
			return domain.Expense{ID: existingID}, nil
		}
		if !errors.Is(err, sql.ErrNoRows) {
			return domain.Expense{}, err
		}
	}
	expense := domain.Expense{
		Date:                  now.Format(time.DateOnly),
		Category:              domain.Fuel,
		LedgerCurrency:        currency,
		Amount:                amount,
		LitersML:              &liters,
		TankStatus:            domain.TankUnknown,
		Comment:               comment,
		Source:                domain.Manual,
		ExternalTransactionID: &external,
		OFDFiscalKey:          order.OFDFiscalKey,
	}
	saved, _, err := s.car.createExpenseWithTemplate(ctx, tx, expense, key, nil)
	if err != nil {
		return domain.Expense{}, err
	}
	return saved, nil
}
