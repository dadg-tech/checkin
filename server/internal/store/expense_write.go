package store

import (
	"context"
	"database/sql"
	"errors"

	"checkin/server/internal/domain"
)

// An expenseBatch belongs to one car and one caller-owned transaction.
// Write readings alongside their expenses, then reconcile once before commit.
// Parking and service actions require an active trip; journal entries can also be recorded after the trip.
type expenseBatch struct {
	tx             *sql.Tx
	car            *CarStore
	hasReadings    bool
	activeTripOnly bool
}

func (b *expenseBatch) reconcile(ctx context.Context) error {
	if !b.hasReadings {
		return nil
	}
	return reconcileOdometer(ctx, b.tx, b.car.scope.CarID)
}

// createCarExpense is only for amounts already denominated in this car's ledger,
// such as a recurring template or a service charge. Imports, hooks and direct
// expense requests must supply their own currency and pass the normal checks.
func (s *carCore) createCarExpense(ctx context.Context, tx *sql.Tx, e domain.Expense, templateID *int64) (domain.Expense, error) {
	if e.LedgerCurrency != "" || e.Exchange != nil {
		return domain.Expense{}, errors.New("generated car expense cannot override the ledger currency")
	}
	code, err := s.currency(ctx, tx)
	if err != nil {
		return domain.Expense{}, err
	}
	e.LedgerCurrency = code
	batch := expenseBatch{tx: tx, car: s.owner, activeTripOnly: true}
	saved, _, err := batch.createWithTemplate(ctx, e, "", templateID)
	return saved, err
}

func (s *carCore) createExpenseWithTemplate(ctx context.Context, tx *sql.Tx, e domain.Expense, key string, templateID *int64) (domain.Expense, bool, error) {
	batch := expenseBatch{tx: tx, car: s.owner}
	return batch.createWithTemplate(ctx, e, key, templateID)
}

func (b *expenseBatch) createWithTemplate(ctx context.Context, e domain.Expense, key string, templateID *int64) (domain.Expense, bool, error) {
	tx, carID := b.tx, b.car.scope.CarID
	e, created, err := b.create(ctx, e, key)
	if err != nil || !created {
		return e, created, err
	}
	if err = b.reconcile(ctx); err != nil {
		return domain.Expense{}, false, err
	}
	if templateID != nil && *templateID > 0 && !b.car.scope.IsFuelOnly() {
		if _, err = tx.ExecContext(ctx, `
			UPDATE expense_templates
			SET use_count = use_count + 1, last_used_at = ?, updated_at = ?
			WHERE car_id = ? AND id = ?`, e.CreatedAt, e.CreatedAt, carID, *templateID); err != nil {
			return domain.Expense{}, false, err
		}
	}
	return e, true, nil
}

// create handles row-level idempotency for direct writes and MCP imports.
func (b *expenseBatch) create(ctx context.Context, e domain.Expense, key string) (domain.Expense, bool, error) {
	tx, carID := b.tx, b.car.scope.CarID
	if err := domain.NormalizeExpense(&e); err != nil {
		return domain.Expense{}, false, err
	}
	if b.car.scope.IsFuelOnly() && e.Category != domain.Fuel {
		return domain.Expense{}, false, ErrCarForbidden
	}
	if key != "" {
		var claimed bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM receipt_expense_batches WHERE car_id = ?1 AND request_key = ?2
			UNION ALL SELECT 1 FROM bank_imports WHERE car_id = ?1 AND request_key = ?2
		)`, carID, key).Scan(&claimed)
		if err != nil {
			return domain.Expense{}, false, err
		}
		if claimed {
			return domain.Expense{}, false, ErrIdempotencyConflict
		}
	}
	if e.ExternalTransactionID != nil && *e.ExternalTransactionID != "" {
		existing, err := scanExpenseWithCount(tx.QueryRowContext(ctx, `
			SELECT `+expenseSelectCols(b.car.isPG())+` FROM expenses e
			WHERE e.car_id = ? AND e.source = ? AND e.external_transaction_id = ?`,
			carID, e.Source, *e.ExternalTransactionID))
		if err == nil {
			if (e.TripID != nil && !sameTripAssignment(e.TripID, existing.TripID)) || !domain.SameExpenseFields(existing, e) {
				return domain.Expense{}, false, ErrIdempotencyConflict
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrNotFound) {
			return domain.Expense{}, false, err
		}
	}
	if e.OFDFiscalKey != "" {
		existing, err := b.expenseByFiscalKey(ctx, e.OFDFiscalKey)
		if err == nil {
			if (e.TripID != nil && !sameTripAssignment(e.TripID, existing.TripID)) || !domain.SameExpenseFields(existing, e) {
				return domain.Expense{}, false, ofdFiscalKeyConflict()
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrNotFound) {
			return domain.Expense{}, false, err
		}
	}

	e, err := b.insertNormalized(ctx, e, key)
	if errors.Is(err, sql.ErrNoRows) {
		e, err = expenseByKey(ctx, tx, b.car.isPG(), carID, key)
		return e, false, err
	}
	if err != nil {
		return domain.Expense{}, false, err
	}
	return e, true, nil
}

func (b *expenseBatch) expenseByFiscalKey(ctx context.Context, key string) (domain.Expense, error) {
	return scanExpenseWithCount(b.tx.QueryRowContext(ctx, `
		SELECT `+expenseSelectCols(b.car.isPG())+` FROM expenses e
		WHERE e.car_id = ? AND e.ofd_fiscal_key = ?`,
		b.car.scope.CarID, key))
}

func ofdFiscalKeyConflict() error {
	return &domain.ValidationError{Field: "ofdFiscalKey", Message: "Чек с этим фискальным ключом уже записан."}
}

func (s *carCore) insertExpense(ctx context.Context, tx *sql.Tx, e domain.Expense, key string) (domain.Expense, error) {
	batch := expenseBatch{tx: tx, car: s.owner}
	saved, err := batch.insert(ctx, e, key)
	if err != nil {
		return domain.Expense{}, err
	}
	return saved, batch.reconcile(ctx)
}

// insert is used when the caller handles replay at the message or file level.
func (b *expenseBatch) insert(ctx context.Context, e domain.Expense, key string) (domain.Expense, error) {
	if err := domain.NormalizeExpense(&e); err != nil {
		return domain.Expense{}, err
	}
	return b.insertNormalized(ctx, e, key)
}

func (b *expenseBatch) insertNormalized(ctx context.Context, e domain.Expense, key string) (domain.Expense, error) {
	tx, carID := b.tx, b.car.scope.CarID
	if err := domain.ValidateExpense(e); err != nil {
		return domain.Expense{}, err
	}
	if b.car.scope.IsFuelOnly() && e.Category != domain.Fuel {
		return domain.Expense{}, ErrCarForbidden
	}
	if err := b.car.validateTripAssignment(ctx, tx, e.TripID, b.activeTripOnly); err != nil {
		return domain.Expense{}, err
	}
	if err := b.car.validateExpenseRefs(ctx, tx, &e); err != nil {
		return domain.Expense{}, err
	}
	lineItems, err := encodeExpenseLineItems(e.LineItems)
	if err != nil {
		return domain.Expense{}, err
	}
	var external any
	if e.ExternalTransactionID != nil {
		external = *e.ExternalTransactionID
	}
	var refundOf any
	if e.RefundOfExpenseID != nil {
		refundOf = *e.RefundOfExpenseID
	}
	var energyWh any
	if e.EnergyWh != nil {
		energyWh = *e.EnergyWh
	}
	var chargingType any
	if e.ChargingType != nil {
		chargingType = string(*e.ChargingType)
	}
	e.LedgerCurrency = domain.LedgerCurrency(e.LedgerCurrency)
	e.CreatedAt = domain.Timestamp()
	e.UpdatedAt = e.CreatedAt
	err = tx.QueryRowContext(ctx, `
		INSERT INTO expenses (car_id, entry_date, category, subcategory, amount_kopecks, liters_ml, odometer_km,
		    is_full_tank, tank_status, missed_previous, date_precision, line_items, refund_of_expense_id, refund_reason,
		    ledger_currency, exchange_json, external_transaction_id, ofd_fiscal_key, energy_wh, charging_type, battery_soh_pct,
		    comment, source, idempotency_key, created_by_user_id, created_at, updated_at, trip_id)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), ?, ?, ?, ?)
		ON CONFLICT (car_id, idempotency_key) DO NOTHING
		RETURNING id`,
		carID, e.Date, e.Category, e.Subcategory, e.Amount, e.LitersML, e.OdometerKm,
		flagInt(e.IsFullTank), e.TankStatus, flagInt(e.MissedPrevious), e.DatePrecision, lineItems, refundOf, e.RefundReason,
		e.LedgerCurrency, encodeExchange(e.Exchange), external, e.OFDFiscalKey, energyWh, chargingType, e.BatterySoHPct,
		e.Comment, e.Source, key, actorArg(ctx), e.CreatedAt, e.UpdatedAt, e.TripID).Scan(&e.ID)
	if err != nil {
		return domain.Expense{}, err
	}
	if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventExpenseCreated, e.ID); err != nil {
		return domain.Expense{}, err
	}
	e.CreatedBy = loadActor(ctx, tx)
	if err = replaceExpenseLinks(ctx, tx, carID, e.ID, e.Links, e.CreatedAt); err != nil {
		return domain.Expense{}, err
	}
	if retentionFlow(ctx) == "" {
		ctx = WithRetentionFlow(ctx, key)
	}
	if err = recordUsefulAction(ctx, tx, carID, "expense", e.ID, e.CreatedAt); err != nil {
		return domain.Expense{}, err
	}
	if e.OdometerKm != nil {
		if err = writeExpenseReading(ctx, tx, carID, e); err != nil {
			return domain.Expense{}, err
		}
		b.hasReadings = true
	}
	return e, nil
}

func syncExpenseReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, e domain.Expense) error {
	if err := writeExpenseReading(ctx, tx, carID, e); err != nil {
		return err
	}
	return reconcileOdometer(ctx, tx, carID)
}

func writeExpenseReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, e domain.Expense) error {
	var err error
	if e.OdometerKm == nil {
		_, err = tx.ExecContext(ctx, "DELETE FROM odometer_readings WHERE car_id = ? AND expense_id = ?", carID, e.ID)
	} else {
		_, err = tx.ExecContext(ctx, `
			INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, expense_id, created_by_user_id, created_at)
			VALUES (?1, ?2, ?3, 'expense', ?4, (SELECT created_by_user_id FROM expenses WHERE car_id=?1 AND id=?4), ?5)
			ON CONFLICT (car_id, expense_id) DO UPDATE SET
			    odometer_km = excluded.odometer_km, recorded_date = excluded.recorded_date`,
			carID, *e.OdometerKm, e.Date, e.ID, e.UpdatedAt)
	}
	return err
}

// Imported purchases can be backdated. Compare with readings on both sides of
// the purchase date. Readings on the same day have no reliable order.
func checkImportedMileage(ctx context.Context, tx *sql.Tx, carID domain.CarID, date string, km *int64) error {
	if km == nil {
		return nil
	}
	if err := domain.ValidateReading(*km, date); err != nil {
		return err
	}
	var conflict bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
  SELECT 1 FROM odometer_readings WHERE car_id = ?1
  AND ((recorded_date < ?2 AND odometer_km > ?3) OR (recorded_date > ?2 AND odometer_km < ?3))
 )`, carID, date, *km).Scan(&conflict)
	if err != nil {
		return err
	}
	if conflict {
		return &domain.ValidationError{Field: "odometerKm", Message: "Пробег не согласуется с показаниями на другие даты."}
	}
	return nil
}
