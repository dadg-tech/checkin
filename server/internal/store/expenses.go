package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/app/expenses"
	"checkin/server/internal/domain"
)

func expenseLinksSQL(pg bool, alias string) string {
	obj := sqlJSONObj(pg, `'type', l.link_type, 'targetType', l.target_type, 'targetId', l.target_id, 'targetKey', l.target_key`)
	return `COALESCE((SELECT ` + sqlJSONAgg(pg, obj) + `
		FROM expense_links l WHERE l.car_id = ` + alias + `.car_id AND l.expense_id = ` + alias + `.id), '[]')`
}

func expenseCols(pg bool) string {
	return `id, entry_date, category, ledger_currency, exchange_json, amount_kopecks, liters_ml, odometer_km, is_full_tank, missed_previous, comment, source,
	tank_status, date_precision, subcategory, line_items, refund_of_expense_id, refund_reason, external_transaction_id,
	ofd_fiscal_key, energy_wh, charging_type, battery_soh_pct, trip_id, ` + expenseLinksSQL(pg, "expenses") + `,
	created_at, updated_at` + authorColumn
}

func expenseSigCols(pg bool) string {
	return `e.id, e.entry_date, e.category, e.ledger_currency, e.exchange_json, e.amount_kopecks, e.liters_ml, e.odometer_km, e.is_full_tank, e.missed_previous, e.comment, e.source,
	e.tank_status, e.date_precision, e.subcategory, e.line_items, e.refund_of_expense_id, e.refund_reason, e.external_transaction_id,
	e.ofd_fiscal_key, e.energy_wh, e.charging_type, e.battery_soh_pct, e.trip_id, ` + expenseLinksSQL(pg, "e")
}

func expenseSelectCols(pg bool) string {
	return expenseSigCols(pg) + `,
	(SELECT COUNT(*) FROM attachments a WHERE a.car_id = e.car_id AND a.expense_id = e.id AND a.deleted_at IS NULL), e.created_at, e.updated_at` + expenseAuthorColumn
}

type scanner interface {
	Scan(dest ...any) error
}

type rowQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
}

func scanExpense(row scanner) (domain.Expense, error) {
	return scanExpenseRow(row, true, false)
}

func scanExpenseWithCount(row scanner, extra ...any) (domain.Expense, error) {
	return scanExpenseRow(row, true, true, extra...)
}

func scanExpenseRow(row scanner, withMetadata, withCount bool, extra ...any) (domain.Expense, error) {
	var e domain.Expense
	var author, refundReason, external, exchange, chargingType sql.NullString
	var tankStatus, datePrecision, subcategory, lineItems, links string
	var refundOf, energyWh sql.NullInt64
	var batterySoHPct sql.NullFloat64
	columns := make([]any, 0, 29+len(extra))
	columns = append(columns, &e.ID, &e.Date, &e.Category, &e.LedgerCurrency, &exchange, &e.Amount, &e.LitersML, &e.OdometerKm, &e.IsFullTank, &e.MissedPrevious,
		&e.Comment, &e.Source, &tankStatus, &datePrecision, &subcategory, &lineItems, &refundOf, &refundReason, &external, &e.OFDFiscalKey,
		&energyWh, &chargingType, &batterySoHPct, &e.TripID, &links)
	if withCount {
		columns = append(columns, &e.AttachmentCount)
	}
	if withMetadata {
		columns = append(columns, &e.CreatedAt, &e.UpdatedAt, &author)
	}
	err := row.Scan(append(columns, extra...)...)
	if errors.Is(err, sql.ErrNoRows) {
		err = ErrNotFound
	}
	if err != nil {
		return e, err
	}
	if exchange.Valid {
		if err := json.Unmarshal([]byte(exchange.String), &e.Exchange); err != nil {
			return e, err
		}
	}
	e.CreatedBy = decodeAuthor(author)
	if err := decodeExpenseExtras(&e, tankStatus, datePrecision, subcategory, lineItems, refundOf, refundReason.String, external, links); err != nil {
		return e, err
	}
	if energyWh.Valid {
		value := energyWh.Int64
		e.EnergyWh = &value
	}
	if chargingType.Valid && chargingType.String != "" {
		value := domain.ChargingType(chargingType.String)
		e.ChargingType = &value
	}
	if batterySoHPct.Valid {
		value := batterySoHPct.Float64
		e.BatterySoHPct = &value
	}
	return e, nil
}

func (s *ExpenseRepo) Expenses(ctx context.Context, month string) ([]domain.Expense, error) {
	limit := 0
	if month == "" {
		limit = 100
	}
	return queryExpenses(ctx, s.DB, s.isPG(), s.scope.CarID, month, limit)
}

func queryExpenses(ctx context.Context, db rowsQuerier, pg bool, carID domain.CarID, month string, limit int) ([]domain.Expense, error) {
	coverage := month != "" && limit == 0
	query := "SELECT " + expenseSelectCols(pg) + " FROM expenses e"
	if coverage {
		query = paidWork(pg) + " SELECT " + expenseSelectCols(pg) + `, sl.maintenance_item_id, recurring.template_id
			FROM expenses e
			LEFT JOIN paid_work sl ON sl.expense_id = COALESCE(e.refund_of_expense_id, e.id)
			LEFT JOIN (
				SELECT c.expense_id, MIN(c.template_id) AS template_id FROM recurring_template_confirmations c
				JOIN expense_templates t ON t.id = c.template_id WHERE t.car_id = ?1
				GROUP BY c.expense_id
			) recurring ON recurring.expense_id = COALESCE(e.refund_of_expense_id, e.id)`
	}
	query += " WHERE e.car_id = ?1"
	args := []any{carID}
	if month != "" {
		query += " AND e.entry_date BETWEEN ?2 AND ?3"
		args = append(args, month+"-01", month+"-31")
	}
	query += " ORDER BY e.entry_date DESC, e.id DESC"
	if limit > 0 {
		query += " LIMIT ?"
		args = append(args, limit)
	}
	rows, err := db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	if !coverage {
		return scanExpenseList(rows)
	}
	items := make([]domain.Expense, 0)
	for rows.Next() {
		var maintenanceID, templateID *int64
		e, err := scanExpenseWithCount(rows, &maintenanceID, &templateID)
		if err != nil {
			return nil, err
		}
		e.BudgetMaintenanceID, e.BudgetTemplateID = maintenanceID, templateID
		items = append(items, e)
	}
	return items, rows.Err()
}

func scanExpenseList(rows *sql.Rows) ([]domain.Expense, error) {
	items := make([]domain.Expense, 0)
	for rows.Next() {
		e, err := scanExpenseWithCount(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, e)
	}
	return items, rows.Err()
}

func expenseByKey(ctx context.Context, db rowQuerier, pg bool, carID domain.CarID, key string) (domain.Expense, error) {
	return scanExpenseWithCount(db.QueryRowContext(ctx, "SELECT "+expenseSelectCols(pg)+" FROM expenses e WHERE e.car_id = ? AND e.idempotency_key = ?", carID, key))
}

func (s *ExpenseRepo) ExpenseByKey(ctx context.Context, key string) (domain.Expense, error) {
	return expenseByKey(ctx, s.DB, s.isPG(), s.scope.CarID, key)
}

// ExpenseIDByOFDFiscalKey returns the active expense recorded for a canonical
// FNS receipt identity on this car.
func (s *ExpenseRepo) ExpenseIDByOFDFiscalKey(ctx context.Context, key string) (int64, bool, error) {
	if key == "" {
		return 0, false, nil
	}
	var id int64
	err := s.DB.QueryRowContext(ctx, `
		SELECT id FROM expenses WHERE car_id = ? AND ofd_fiscal_key = ?`,
		s.scope.CarID, key).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		return 0, false, nil
	}
	return id, err == nil, err
}

func (s *ExpenseRepo) CreateExpenseWithTemplate(ctx context.Context, e domain.Expense, key string, templateID *int64) (domain.Expense, bool, error) {
	return s.CreateExpenseWithAttachment(ctx, e, key, templateID, nil, nil)
}

var ErrServicePaymentsChanged = expenses.ErrServicePaymentsChanged

func (s *ExpenseRepo) CreateExpenseWithAttachment(ctx context.Context, e domain.Expense, key string, templateID *int64, file *domain.Attachment, expectedServicePayments *int) (domain.Expense, bool, error) {
	return s.createExpenseWithAttachment(ctx, e, key, templateID, file, expectedServicePayments, nil, nil)
}

func (s *ExpenseRepo) CreateExpenseWithReceipt(ctx context.Context, e domain.Expense, key string, templateID *int64, file *domain.Attachment, expectedServicePayments *int, requestHash [32]byte, inboundDraftID *int64) (domain.Expense, bool, error) {
	return s.createExpenseWithAttachment(ctx, e, key, templateID, file, expectedServicePayments, &requestHash, inboundDraftID)
}

func (s *ExpenseRepo) createExpenseWithAttachment(ctx context.Context, e domain.Expense, key string, templateID *int64, file *domain.Attachment, expectedServicePayments *int, requestHash *[32]byte, inboundDraftID *int64) (domain.Expense, bool, error) {
	if inboundDraftID != nil && *inboundDraftID <= 0 {
		return domain.Expense{}, false, &domain.ValidationError{Field: "inboundDraftId", Message: "Укажите допустимый ID черновика."}
	}
	if err := expenses.ValidateExpectedPayments(e, expectedServicePayments); err != nil {
		return domain.Expense{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Expense{}, false, err
	}
	defer tx.Rollback()

	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return domain.Expense{}, false, err
	}
	if key != "" && (requestHash != nil || e.TripID != nil) {
		if requestHash != nil {
			receipt, found, err := s.lookupIdempotencyReceipt(ctx, tx, IdempotencyExpenseCreate, key, *requestHash)
			if err != nil {
				return domain.Expense{}, false, err
			}
			if found {
				existing, err := scanExpenseWithCount(tx.QueryRowContext(ctx, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, receipt.RecordID))
				return existing, false, err
			}
		}
		// Old rows recorded only the unique key on the record itself.
		existing, err := expenseByKey(ctx, tx, s.isPG(), s.scope.CarID, key)
		if err == nil {
			if inboundDraftID != nil || e.TripID != nil && !sameTripAssignment(e.TripID, existing.TripID) {
				return domain.Expense{}, false, ErrIdempotencyConflict
			}
			if requestHash == nil {
				return existing, false, nil
			}
			if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyExpenseCreate, key, *requestHash, existing.ID, false); err != nil {
				return domain.Expense{}, false, err
			}
			if err = tx.Commit(); err != nil {
				return domain.Expense{}, false, err
			}
			return existing, false, nil
		}
		if !errors.Is(err, ErrNotFound) {
			return domain.Expense{}, false, err
		}
	}
	if inboundDraftID != nil {
		if err := s.requirePendingInboundDraft(ctx, tx, *inboundDraftID); err != nil {
			return domain.Expense{}, false, err
		}
	}
	e, inserted, err := s.createExpenseWithTemplate(ctx, tx, e, key, templateID)
	if err != nil {
		return domain.Expense{}, false, err
	}
	// Check under the write lock. A concurrent import may have committed
	// since preview. A replay of this same key must still return its receipt.
	if inserted && expectedServicePayments != nil {
		if err := checkMatchingServicePayments(ctx, tx, s.scope.CarID, e, *expectedServicePayments); err != nil {
			return domain.Expense{}, false, err
		}
	}
	if inserted && file != nil {
		attachment := *file
		attachment.ExpenseID = &e.ID
		if _, err = s.createAttachment(ctx, tx, attachment); err != nil {
			return domain.Expense{}, false, err
		}
		e.AttachmentCount++
	}
	if inboundDraftID != nil {
		if err := linkInboundDraftToExpense(ctx, tx, s.scope.CarID, s.scope.UserID, *inboundDraftID, e.ID); err != nil {
			return domain.Expense{}, false, err
		}
	}
	if requestHash != nil && key != "" {
		if err = s.saveIdempotencyReceipt(ctx, tx, IdempotencyExpenseCreate, key, *requestHash, e.ID, inserted); err != nil {
			return domain.Expense{}, false, err
		}
	}
	if err = tx.Commit(); err != nil {
		return domain.Expense{}, false, err
	}
	return e, inserted, nil
}

func checkMatchingServicePayments(ctx context.Context, tx *sql.Tx, carID domain.CarID, e domain.Expense, expected int) error {
	var count int
	if err := tx.QueryRowContext(ctx, `SELECT count(*) FROM expenses
		WHERE car_id = ? AND category = 'service' AND entry_date = ? AND amount_kopecks = ? AND id <> ?
		  AND refund_of_expense_id IS NULL`, carID, e.Date, e.Amount, e.ID).Scan(&count); err != nil {
		return err
	}
	if count != expected {
		return ErrServicePaymentsChanged
	}
	return nil
}

// An owner may link a family editor's payment to a visit or a project.
// Editing or deleting that payment would also change the owner's records.
func (s *carCore) requirePaymentAuthor(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requireAuthor(ctx, tx, "expenses", id); err != nil || !s.scope.IsMember() {
		return err
	}
	if s.scope.IsFuelOnly() {
		var category string
		err := tx.QueryRowContext(ctx, `SELECT category FROM expenses WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&category)
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		if domain.Category(category) != domain.Fuel {
			return ErrCarForbidden
		}
	}
	var forbidden bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM attachments WHERE car_id = ?1 AND expense_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL SELECT 1 FROM odometer_readings WHERE car_id = ?1 AND expense_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL SELECT 1 FROM work_orders WHERE car_id = ?1 AND expense_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL
			SELECT 1 FROM service_payment_links p
			JOIN service_logs sl ON sl.car_id = p.car_id AND sl.id = p.service_log_id
			WHERE p.car_id = ?1 AND p.expense_id = ?2 AND sl.created_by_user_id IS DISTINCT FROM ?3
			UNION ALL
			SELECT 1 FROM retrofit_project_expenses link
			JOIN retrofit_projects p ON p.car_id = link.car_id AND p.id = link.project_id
			WHERE link.car_id = ?1 AND link.expense_id = ?2 AND p.created_by_user_id IS DISTINCT FROM ?3
			UNION ALL
			SELECT 1 FROM warranties WHERE car_id = ?1 AND expense_id = ?2
			UNION ALL
			SELECT 1 FROM expenses child WHERE child.car_id = ?1 AND child.refund_of_expense_id = ?2
		)`, s.scope.CarID, id, s.scope.ActorID).Scan(&forbidden)
	if err != nil {
		return err
	}
	if forbidden {
		return ErrRecordForbidden
	}
	return nil
}

func (s *ExpenseRepo) UpdateExpense(ctx context.Context, id int64, apply func(*domain.Expense) error) (domain.Expense, error) {
	return s.UpdateExpenseChecked(ctx, id, nil, apply)
}

func (s *ExpenseRepo) UpdateExpenseChecked(ctx context.Context, id int64, completion *domain.FuelCompletionCheck, apply func(*domain.Expense) error) (domain.Expense, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Expense{}, err
	}
	defer tx.Rollback()
	if err = s.lockCarForWrite(ctx, tx); err != nil {
		return domain.Expense{}, err
	}
	e, err := s.updateExpenseTx(ctx, tx, id, completion, apply)
	if err != nil {
		return domain.Expense{}, err
	}
	return e, tx.Commit()
}

func (s *ExpenseRepo) updateExpenseTx(ctx context.Context, tx *sql.Tx, id int64, completion *domain.FuelCompletionCheck, apply func(*domain.Expense) error) (domain.Expense, error) {
	if err := s.requirePaymentAuthor(ctx, tx, id); err != nil {
		return domain.Expense{}, err
	}
	e, err := scanExpenseWithCount(tx.QueryRowContext(ctx, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, id))
	if err != nil {
		return domain.Expense{}, err
	}
	return expenses.EditExpense(ctx, expenseTx{s, tx}, e, completion, apply)
}

type expenseTx struct {
	*ExpenseRepo
	tx *sql.Tx
}

func (s expenseTx) ValidateReferences(ctx context.Context, e *domain.Expense) error {
	return s.validateExpenseRefs(ctx, s.tx, e)
}

func (s expenseTx) CheckFuelCompletion(ctx context.Context, check domain.FuelCompletionCheck, e domain.Expense) error {
	return s.checkFuelCompletion(ctx, s.tx, check, e)
}

func (s expenseTx) LinkedPayment(ctx context.Context, id int64) (bool, error) {
	var linked bool
	err := s.tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM work_orders WHERE car_id = ?1 AND expense_id = ?2
			UNION ALL SELECT 1 FROM service_payment_links WHERE car_id = ?1 AND expense_id = ?2
		)`, s.scope.CarID, id).Scan(&linked)
	return linked, err
}

func (s expenseTx) SaveEdit(ctx context.Context, original, e domain.Expense) (domain.Expense, error) {
	if s.scope.IsFuelOnly() && e.Category != domain.Fuel {
		return domain.Expense{}, ErrCarForbidden
	}
	tx, id := s.tx, original.ID
	if !sameTripAssignment(e.TripID, original.TripID) {
		if err := validateTripAssignment(ctx, tx, s.scope.CarID, e.TripID, false); err != nil {
			return domain.Expense{}, err
		}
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
	e.UpdatedAt = domain.Timestamp()
	_, err = tx.ExecContext(ctx, `
		UPDATE expenses
		SET entry_date = ?, category = ?, subcategory = ?, exchange_json = ?, amount_kopecks = ?, liters_ml = ?, odometer_km = ?,
		    is_full_tank = ?, tank_status = ?, missed_previous = ?, date_precision = ?, line_items = ?,
		    refund_of_expense_id = ?, refund_reason = ?, external_transaction_id = NULLIF(?, ''), comment = ?, source = ?,
		    energy_wh = ?, charging_type = ?, battery_soh_pct = ?, trip_id = ?, updated_at = ?
		WHERE car_id = ? AND id = ?`,
		e.Date, e.Category, e.Subcategory, encodeExchange(e.Exchange), e.Amount, e.LitersML, e.OdometerKm,
		flagInt(e.IsFullTank), e.TankStatus, flagInt(e.MissedPrevious), e.DatePrecision, lineItems,
		refundOf, e.RefundReason, external, e.Comment, e.Source,
		energyWh, chargingType, e.BatterySoHPct, e.TripID, e.UpdatedAt, s.scope.CarID, id)
	if err != nil {
		return domain.Expense{}, err
	}
	if err = replaceExpenseLinks(ctx, tx, s.scope.CarID, id, e.Links, e.UpdatedAt); err != nil {
		return domain.Expense{}, err
	}
	if original.OdometerKm != nil || e.OdometerKm != nil {
		if err = syncExpenseReading(ctx, tx, s.scope.CarID, e); err != nil {
			return domain.Expense{}, err
		}
	}
	if !sameTripAssignment(original.TripID, e.TripID) || !domain.SameExpenseFields(original, e) {
		if err := enqueueRecordWebhook(ctx, tx, s.scope.CarID, domain.WebhookEventExpenseUpdated, id); err != nil {
			return domain.Expense{}, err
		}
	}
	if changes := diffAuditFields(expenseAuditFields(original), expenseAuditFields(e)); len(changes) > 0 {
		if err := s.recordAuditTx(ctx, tx, RecordTypeExpense, id, "update", changes, e.UpdatedAt); err != nil {
			return domain.Expense{}, err
		}
	}
	return e, nil
}

func (s *ExpenseRepo) DeleteExpenseWithAttachments(ctx context.Context, id int64) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	paths, err := s.deleteExpenseTx(ctx, tx, id)
	if err != nil {
		return nil, err
	}
	return paths, tx.Commit()
}

func (s *carCore) requireExpenseDeletion(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requirePaymentAuthor(ctx, tx, id); err != nil {
		return err
	}
	var confirmed bool
	err := tx.QueryRowContext(ctx, `SELECT `+expenseHasRecurringConfirmation+`
		FROM expenses WHERE car_id = ? AND id = ?`, s.scope.CarID, id).Scan(&confirmed)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if confirmed {
		return &domain.ValidationError{Field: "expenseId", Message: "Расход связан с регулярным платежом."}
	}
	return s.requireIncomingLinkAuthors(ctx, tx, "expense", id)
}

func (s *carCore) deleteExpenseTx(ctx context.Context, tx *sql.Tx, id int64) ([]string, error) {
	if err := s.requireExpenseDeletion(ctx, tx, id); err != nil {
		return nil, err
	}
	carID := s.scope.CarID
	var hasRefunds bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM expenses WHERE car_id = ? AND refund_of_expense_id = ?
	)`, carID, id).Scan(&hasRefunds); err != nil {
		return nil, err
	}
	if hasRefunds {
		return nil, &domain.ValidationError{Field: "refundOfExpenseId", Message: "Сначала удалите связанные возвраты."}
	}
	paths, err := attachmentPathsTx(ctx, tx, carID, "expense_id", id)
	if err != nil {
		return nil, err
	}

	if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventExpenseDeleted, id); err != nil {
		return nil, err
	}
	var km *int64
	err = tx.QueryRowContext(ctx, "DELETE FROM expenses WHERE car_id = ? AND id = ? RETURNING odometer_km", carID, id).Scan(&km)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	if err != nil {
		return nil, err
	}
	if km != nil {
		if err = reconcileOdometer(ctx, tx, carID); err != nil {
			return nil, err
		}
	}
	return paths, nil
}
