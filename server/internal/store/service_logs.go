package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

var ErrIdempotencyConflict = errors.New("idempotency key used for another operation")

func logSuppliesSQL(pg bool) string {
	obj := sqlJSONObj(pg, `'supplyId', u.supply_id, 'quantity', u.quantity, 'name', s.name, 'location', s.location, 'unit', s.unit`)
	return `
	(SELECT ` + sqlJSONAgg(pg, obj+` ORDER BY u.id`) + `
	 FROM supply_uses u JOIN supplies s ON s.car_id = u.car_id AND s.id = u.supply_id
	 WHERE u.car_id = sl.car_id AND u.service_log_id = sl.id)`
}

// A payment created by a log belongs to that log. Payments recorded before a
// visit may cover several jobs, so their links live in service_log_payments.
const linkedExpenseID = `COALESCE(sl.expense_id, (SELECT p.expense_id FROM service_log_payments p
	WHERE p.car_id = sl.car_id AND p.service_log_id = sl.id))`

func logSelectCols(pg bool) string {
	return `sl.id, sl.kind, sl.title, sl.done_date, sl.odometer_km, sl.amount_kopecks, sl.comment,
	sl.maintenance_item_id, sl.issue_id, ` + linkedExpenseID + `,
	(SELECT COUNT(*) FROM attachments a WHERE a.car_id = sl.car_id AND a.service_log_id = sl.id AND a.deleted_at IS NULL), sl.created_at, sl.updated_at,` + logSuppliesSQL(pg) + logAuthorColumn
}

type ServiceLogResult = maintenance.ServiceLogResult

func scanServiceLogWithCount(row scanner, extra ...any) (domain.ServiceLog, error) {
	var log domain.ServiceLog
	var supplies []byte
	var author sql.NullString
	columns := []any{&log.ID, &log.Kind, &log.Title, &log.DoneDate, &log.OdometerKm, &log.Amount,
		&log.Comment, &log.MaintenanceItemID, &log.IssueID, &log.ExpenseID, &log.AttachmentCount, &log.CreatedAt, &log.UpdatedAt, &supplies, &author}
	err := row.Scan(append(columns, extra...)...)
	log.CreatedBy = decodeAuthor(author)
	if err == nil {
		err = json.Unmarshal(supplies, &log.Supplies)
	}
	return log, err
}

func (s *MaintenanceRepo) ServiceLogs(ctx context.Context) ([]domain.ServiceLog, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT "+logSelectCols(s.isPG())+" FROM service_logs sl WHERE sl.car_id = ? ORDER BY sl.done_date DESC, sl.id DESC LIMIT 100", s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanServiceLogList(rows)
}

func scanServiceLogList(rows *sql.Rows) ([]domain.ServiceLog, error) {
	logs := make([]domain.ServiceLog, 0)
	for rows.Next() {
		log, err := scanServiceLogWithCount(rows)
		if err != nil {
			return nil, err
		}
		logs = append(logs, log)
	}
	return logs, rows.Err()
}

func (s *MaintenanceRepo) CreateServiceLog(ctx context.Context, input domain.CreateServiceLogInput, key string) (ServiceLogResult, bool, error) {
	var result ServiceLogResult
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return result, false, err
	}
	const scope = "service-logs"
	replay, err := s.replayServiceLog(ctx, tx, scope, key, input.WorkInput, &result, &result)
	if replay || err != nil {
		return result, false, err
	}
	result, err = maintenance.CreateServiceLog(ctx, workTx{s, tx, key, scope}, input)
	if err != nil {
		return result, false, err
	}
	err = commitServiceLog(ctx, tx, s.scope.CarID, key, result, result)
	return result, err == nil, err
}

func (s *carCore) requireServiceLogDeletion(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requireAuthor(ctx, tx, "service_logs", id); err != nil {
		return err
	}
	if s.scope.Role == string(domain.RoleEditor) {
		// Owner-only additions must survive deletion attempts on an editor's log.
		var protected bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM attachments WHERE car_id = ?1 AND service_log_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL SELECT 1 FROM odometer_readings WHERE car_id = ?1 AND service_log_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL SELECT 1 FROM car_issues WHERE car_id = ?1 AND resolved_log_id = ?2 AND created_by_user_id IS DISTINCT FROM ?3
			UNION ALL SELECT 1 FROM installed_parts WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM warranties WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM service_log_payments p JOIN work_orders o
				ON o.car_id = p.car_id AND o.expense_id = p.expense_id
				WHERE p.car_id = ?1 AND p.service_log_id = ?2 AND o.created_by_user_id IS DISTINCT FROM ?3
		)`, s.scope.CarID, id, s.scope.ActorID).Scan(&protected)
		if err != nil {
			return err
		}
		if protected {
			return ErrRecordForbidden
		}
	}
	return s.requireIncomingLinkAuthors(ctx, tx, "service_log", id)
}

func (s *MaintenanceRepo) DeleteServiceLogWithAttachments(ctx context.Context, id int64) ([]string, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	if err := s.requireServiceLogDeletion(ctx, tx, id); err != nil {
		return nil, err
	}
	paths, err := attachmentPathsTx(ctx, tx, s.scope.CarID, "service_log_id", id)
	if err != nil {
		return nil, err
	}
	// The first job holds the visit's mileage if it was entered after payment.
	// Keep that single reading until the last job is removed.
	if _, err = tx.ExecContext(ctx, `
		WITH sibling AS (
			SELECT p.service_log_id FROM service_log_payments original
			JOIN service_log_payments p ON p.car_id = original.car_id AND p.expense_id = original.expense_id
			WHERE original.car_id = ?1 AND original.service_log_id = ?2 AND p.service_log_id <> ?2
			ORDER BY p.service_log_id LIMIT 1
		)
		UPDATE odometer_readings SET service_log_id = (SELECT service_log_id FROM sibling)
		WHERE car_id = ?1 AND service_log_id = ?2 AND EXISTS (SELECT 1 FROM sibling)`, s.scope.CarID, id); err != nil {
		return nil, err
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM service_logs WHERE car_id = ? AND id = ?", s.scope.CarID, id)
	if err = checkDeleted(result, err); err != nil {
		return nil, err
	}
	if err = reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
		return nil, err
	}
	return paths, tx.Commit()
}

func checkDeleted(result sql.Result, err error) error {
	if err != nil {
		return err
	}
	count, err := result.RowsAffected()
	if err == nil && count == 0 {
		return ErrNotFound
	}
	return err
}

func (s *carCore) workExpense(ctx context.Context, tx *sql.Tx, id int64) (domain.Expense, error) {
	if err := s.requireAuthor(ctx, tx, "expenses", id); err != nil {
		return domain.Expense{}, err
	}
	return scanExpenseWithCount(tx.QueryRowContext(ctx, `SELECT `+expenseSelectCols(s.isPG())+`
		FROM expenses e WHERE e.car_id = ?1 AND e.id = ?2 AND `+availableServicePaymentSQL(s.isPG()), s.scope.CarID, id))
}

// workTx binds service writes to the caller's transaction and replay scope.
type workTx struct {
	*MaintenanceRepo
	tx            *sql.Tx
	key, scopeKey string
}

func (s workTx) CheckMaintenanceLink(ctx context.Context, id *int64) error {
	return s.checkMaintenanceLink(ctx, s.tx, id)
}

func (s workTx) SetLogZones(ctx context.Context, id int64, zones []domain.ServiceZone) error {
	return setServiceZones(ctx, s.tx, s.isPG(), s.scope.CarID, "log", id, zones)
}

func (s workTx) ClaimPayment(ctx context.Context, id int64) (domain.Kopecks, error) {
	expense, err := s.workExpense(ctx, s.tx, id)
	if err != nil {
		return 0, err
	}
	if err := protectTelegramVisit(ctx, s.tx, s.isPG(), s.scope.CarID, expense.ID); err != nil {
		return 0, err
	}
	return expense.Amount, nil
}

func (s workTx) CreatePayment(ctx context.Context, expense domain.Expense) (domain.Expense, error) {
	return s.createCarExpense(ctx, s.tx, expense, nil)
}

func linkServicePayment(ctx context.Context, tx *sql.Tx, carID domain.CarID, logID, expenseID int64) error {
	_, err := tx.ExecContext(ctx, `INSERT INTO service_log_payments (car_id, service_log_id, expense_id)
		VALUES (?, ?, ?)`, carID, logID, expenseID)
	return err
}

func insertServiceLogTx(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, log *domain.ServiceLog, createdExpenseID *int64, key, scope string) error {
	log.CreatedAt = domain.Timestamp()
	log.UpdatedAt = log.CreatedAt
	err := tx.QueryRowContext(ctx, `
		INSERT INTO service_logs (car_id, kind, title, done_date, odometer_km, amount_kopecks, comment,
		    maintenance_item_id, issue_id, expense_id, idempotency_key, idempotency_scope, created_by_user_id, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), ?, ?, ?) RETURNING id`,
		carID, log.Kind, log.Title, log.DoneDate, log.OdometerKm, log.Amount, log.Comment, log.MaintenanceItemID,
		log.IssueID, createdExpenseID, key, paymentScope(scope, log.ExpenseID), actorArg(ctx), log.CreatedAt, log.UpdatedAt).Scan(&log.ID)
	if err != nil {
		return err
	}
	if log.ExpenseID != nil {
		if err = linkServicePayment(ctx, tx, carID, log.ID, *log.ExpenseID); err != nil {
			return err
		}
	} else {
		log.ExpenseID = createdExpenseID
	}
	if err := inheritServiceZones(ctx, tx, pg, carID, *log); err != nil {
		return err
	}
	return enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventServiceCompleted, log.ID)
}

func (s workTx) SaveLog(ctx context.Context, log domain.ServiceLog, uses []domain.SupplyUse, payment *domain.Expense) (ServiceLogResult, error) {
	tx, carID := s.tx, s.scope.CarID
	result := ServiceLogResult{Expense: payment}
	var createdExpenseID *int64
	if payment != nil {
		createdExpenseID = &payment.ID
	}
	err := insertServiceLogTx(ctx, tx, s.isPG(), carID, &log, createdExpenseID, s.key, s.scopeKey)
	if err != nil {
		return result, err
	}
	log.CreatedBy = loadActor(ctx, tx)
	// A paid service already emitted the linked expense action.
	if log.ExpenseID == nil {
		err = recordUsefulAction(ctx, tx, carID, "service", log.ID, log.CreatedAt)
	} else if userID, ok := actorID(ctx); ok {
		err = recordRetentionWrite(ctx, tx, userID, carID, "service_saved", log.ID, retentionRecordTarget(log.ID), log.CreatedAt)
	}
	if err != nil {
		return result, err
	}
	if len(uses) > 0 {
		log, err = s.consumeSupplies(ctx, tx, log, uses)
		if err != nil {
			return result, err
		}
	}
	result.Log = log
	// A newly created payment has already recorded this reading.
	if log.OdometerKm != nil && result.Expense == nil {
		if err = insertServiceReading(ctx, tx, carID, log); err != nil {
			return result, err
		}
	}
	result.Car, err = queryCar(ctx, tx, carID)
	return result, err
}

func insertServiceReading(ctx context.Context, tx *sql.Tx, carID domain.CarID, log domain.ServiceLog) error {
	result, err := tx.ExecContext(ctx, `
			INSERT INTO odometer_readings (car_id, odometer_km, recorded_date, source, service_log_id, created_by_user_id, created_at)
			SELECT ?1, ?2, ?3, 'service', ?4, ?5, ?6
			WHERE CAST(?7 AS BIGINT) IS NULL OR NOT EXISTS (
				SELECT 1 FROM odometer_readings r
				LEFT JOIN service_log_payments p ON p.car_id = r.car_id AND p.service_log_id = r.service_log_id
				WHERE r.car_id = ?1 AND r.odometer_km = ?2 AND r.recorded_date = ?3
				AND (r.expense_id = ?7 OR p.expense_id = ?7)
			)`, carID, log.OdometerKm, log.DoneDate, log.ID, actorArg(ctx), log.CreatedAt, log.ExpenseID)
	if err != nil {
		return err
	}
	if count, err := result.RowsAffected(); err != nil || count == 0 {
		return err
	}
	return reconcileOdometer(ctx, tx, carID)
}

func logScope(resource string, id int64) string {
	return fmt.Sprintf("%s/%d", resource, id)
}

func paymentScope(scope string, id *int64) string {
	if id == nil {
		return scope
	}
	return logScope(scope+"/expenses", *id)
}

type serviceLogSnapshot struct {
	Response       json.RawMessage
	PhotoPath      *string
	PhotoUpdatedAt *string
}

func (s *MaintenanceRepo) replayServiceLog(ctx context.Context, tx *sql.Tx, scope, key string, input domain.WorkInput, result any, work *ServiceLogResult) (bool, error) {
	if key == "" {
		return false, nil
	}
	var savedScope string
	var raw []byte
	err := tx.QueryRowContext(ctx, `
		SELECT idempotency_scope, idempotency_response FROM service_logs
		WHERE car_id = ? AND idempotency_key = ?`, s.scope.CarID, key).Scan(&savedScope, &raw)
	if errors.Is(err, sql.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if savedScope != paymentScope(scope, input.ExpenseID) {
		return false, ErrIdempotencyConflict
	}
	var snapshot serviceLogSnapshot
	if err = json.Unmarshal(raw, &snapshot); err != nil {
		return false, err
	}
	if err = json.Unmarshal(snapshot.Response, result); err != nil {
		return false, err
	}
	if err = s.requireAuthor(ctx, tx, "service_logs", work.Log.ID); err != nil {
		return false, err
	}
	for _, link := range []struct {
		table string
		id    *int64
	}{{"expenses", work.Log.ExpenseID}, {"maintenance_items", work.Log.MaintenanceItemID}, {"car_issues", work.Log.IssueID}} {
		if link.id != nil {
			if link.table == "maintenance_items" {
				assigned, err := s.maintenanceAssignedToEditor(ctx, tx, *link.id)
				if err != nil {
					return false, err
				}
				if assigned {
					continue
				}
			}
			if err = s.requireAuthor(ctx, tx, link.table, *link.id); err != nil {
				return false, err
			}
		}
	}
	// Compare against the original response, not an expense that may have been edited since.
	var tripID *int64
	if work.Expense != nil {
		tripID = work.Expense.TripID
	}
	if !sameTripAssignment(input.TripID, tripID) {
		return false, ErrIdempotencyConflict
	}
	work.Car.PhotoPath, work.Car.PhotoUpdatedAt = snapshot.PhotoPath, snapshot.PhotoUpdatedAt
	return true, nil
}

func commitServiceLog(ctx context.Context, tx *sql.Tx, carID domain.CarID, key string, work ServiceLogResult, response any) error {
	if key != "" {
		body, err := json.Marshal(response)
		if err != nil {
			return err
		}
		snapshot, err := json.Marshal(serviceLogSnapshot{
			Response: body, PhotoPath: work.Car.PhotoPath, PhotoUpdatedAt: work.Car.PhotoUpdatedAt,
		})
		if err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, "UPDATE service_logs SET idempotency_response = ? WHERE car_id = ? AND id = ?", snapshot, carID, work.Log.ID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
