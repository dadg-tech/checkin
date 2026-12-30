package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
)

const (
	RecordTypeExpense         = "expense"
	RecordTypeServiceLog      = "service_log"
	RecordTypeOdometerReading = "odometer_reading"
)

type ServiceLogChanges struct {
	Kind       *domain.ServiceLogKind
	Title      *string
	DoneDate   *string
	OdometerKm *int64
	Comment    *string
}

type ReadingChanges struct {
	OdometerKm   *int64
	RecordedDate *string
}

type RecordChange struct {
	Field string `json:"field"`
	Old   any    `json:"old"`
	New   any    `json:"new"`
}

type RecordHistoryEntry struct {
	ID      int64                `json:"id"`
	Action  string               `json:"action"`
	Actor   *domain.RecordAuthor `json:"actor,omitempty"`
	At      string               `json:"at"`
	Changes []RecordChange       `json:"changes"`
}

type RecordHistory struct {
	RecordType string               `json:"recordType"`
	RecordID   int64                `json:"recordId"`
	Deleted    bool                 `json:"deleted"`
	DeletedAt  *string              `json:"deletedAt,omitempty"`
	DeletedBy  *domain.RecordAuthor `json:"deletedBy,omitempty"`
	Items      []RecordHistoryEntry `json:"items"`
}

// SQLite stores the archived columns as integers, text, NULL, or a receipt blob.
// Scan raw bytes to preserve integer precision, empty strings and arbitrary blobs.
type archivedRow map[string][]byte

type recordArchivePayload struct {
	Row        archivedRow   `json:"row"`
	Dependents []archivedRow `json:"dependents,omitempty"`
}

type auditField struct {
	Field string
	Value any
}

func recordTable(recordType string) (string, error) {
	switch recordType {
	case RecordTypeExpense:
		return "expenses", nil
	case RecordTypeServiceLog:
		return "service_logs", nil
	case RecordTypeOdometerReading:
		return "odometer_readings", nil
	}
	return "", &domain.ValidationError{Field: "recordType", Message: "expected expense, service_log or odometer_reading"}
}

func quoteIdent(name string) string {
	return `"` + strings.ReplaceAll(name, `"`, `""`) + `"`
}

func snapshotRows(ctx context.Context, tx *sql.Tx, table, where string, args ...any) ([]archivedRow, error) {
	rows, err := tx.QueryContext(ctx, "SELECT * FROM "+quoteIdent(table)+" WHERE "+where, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	names, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	var result []archivedRow
	for rows.Next() {
		values := make([][]byte, len(names))
		dest := make([]any, len(names))
		for i := range values {
			dest[i] = &values[i]
		}
		if err := rows.Scan(dest...); err != nil {
			return nil, err
		}
		row := make(archivedRow, len(names))
		for i, name := range names {
			row[name] = values[i]
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

func snapshotRecordRow(ctx context.Context, tx *sql.Tx, table string, carID domain.CarID, id int64) (archivedRow, error) {
	rows, err := snapshotRows(ctx, tx, table, `car_id = ? AND id = ?`, carID, id)
	if err != nil {
		return archivedRow{}, err
	}
	if len(rows) == 0 {
		return archivedRow{}, ErrNotFound
	}
	return rows[0], nil
}

func auditActorID(ctx context.Context, scope domain.CarScope) domain.UserID {
	if id, ok := actorID(ctx); ok {
		return id
	}
	if scope.ActorID > 0 {
		return scope.ActorID
	}
	return scope.UserID
}

func (s *carCore) recordAuditTx(ctx context.Context, tx *sql.Tx, recordType string, id int64, action string, changes []RecordChange, at string) error {
	actor := auditActorID(ctx, s.scope)
	name := ""
	if actor > 0 {
		_ = tx.QueryRowContext(ctx, `SELECT display_name FROM users WHERE id = ?`, actor).Scan(&name)
	}
	if changes == nil {
		changes = []RecordChange{}
	}
	raw, err := json.Marshal(changes)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO record_audit(car_id, record_type, record_id, action, actor_user_id, actor_display_name, changes, created_at)
		VALUES (?, ?, ?, ?, NULLIF(?, 0), ?, ?, ?)`,
		s.scope.CarID, recordType, id, action, actor, name, string(raw), at)
	return err
}

func (s *carCore) archiveRecordTx(ctx context.Context, tx *sql.Tx, recordType string, id int64) error {
	table, err := recordTable(recordType)
	if err != nil {
		return err
	}
	author, err := recordAuthorColumn(ctx, tx, table, s.scope.CarID, id)
	if err != nil {
		return err
	}
	row, err := snapshotRecordRow(ctx, tx, table, s.scope.CarID, id)
	if err != nil {
		return err
	}
	var dependents []archivedRow
	switch recordType {
	case RecordTypeExpense:
		dependents, err = snapshotRows(ctx, tx, "odometer_readings", "car_id = ? AND expense_id = ? ORDER BY id", s.scope.CarID, id)
	case RecordTypeServiceLog:
		dependents, err = snapshotRows(ctx, tx, "odometer_readings", "car_id = ? AND service_log_id = ? ORDER BY id", s.scope.CarID, id)
	}
	if err != nil {
		return err
	}
	payload := recordArchivePayload{Row: row, Dependents: dependents}
	if err := s.checkArchivePayload(recordType, id, payload); err != nil {
		return err
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	changes, err := s.recordStateTx(ctx, tx, recordType, id)
	if err != nil {
		return err
	}
	at := domain.Timestamp()
	actor := auditActorID(ctx, s.scope)
	if _, err = tx.ExecContext(ctx, `
		INSERT INTO record_archives(car_id, record_type, record_id, author_user_id, payload,
		    archived_by_user_id, archived_at, restored_by_user_id, restored_at)
		VALUES (?, ?, ?, ?, ?, NULLIF(?, 0), ?, NULL, NULL)
		ON CONFLICT(car_id, record_type, record_id) DO UPDATE SET
		    author_user_id = excluded.author_user_id, payload = excluded.payload,
		    archived_by_user_id = excluded.archived_by_user_id, archived_at = excluded.archived_at,
		    restored_by_user_id = NULL, restored_at = NULL`,
		s.scope.CarID, recordType, id, nullableInt(author), string(raw), actor, at); err != nil {
		return err
	}
	switch recordType {
	case RecordTypeExpense:
		if err := enqueueRecordWebhook(ctx, tx, s.scope.CarID, domain.WebhookEventExpenseDeleted, id); err != nil {
			return err
		}
		if _, err = tx.ExecContext(ctx, `DELETE FROM odometer_readings WHERE car_id = ? AND expense_id = ?`, s.scope.CarID, id); err != nil {
			return err
		}
	case RecordTypeServiceLog:
		if _, err = tx.ExecContext(ctx, `DELETE FROM odometer_readings WHERE car_id = ? AND service_log_id = ?`, s.scope.CarID, id); err != nil {
			return err
		}
	}
	result, err := tx.ExecContext(ctx, `DELETE FROM `+quoteIdent(table)+` WHERE car_id = ? AND id = ?`, s.scope.CarID, id)
	if err = checkDeleted(result, err); err != nil {
		return err
	}
	return s.recordAuditTx(ctx, tx, recordType, id, "delete", valuesToChanges(changes, true), at)
}

func nullableInt(v sql.NullInt64) any {
	if !v.Valid {
		return nil
	}
	return v.Int64
}

func expenseAuditFields(e domain.Expense) []auditField {
	return []auditField{
		{"date", e.Date}, {"category", e.Category}, {"subcategory", e.Subcategory},
		{"amountKopecks", int64(e.Amount)}, {"litersMl", e.LitersML},
		{"odometerKm", e.OdometerKm}, {"isFullTank", e.IsFullTank},
		{"tankStatus", e.TankStatus}, {"missedPrevious", e.MissedPrevious},
		{"comment", e.Comment}, {"datePrecision", e.DatePrecision}, {"lineItems", e.LineItems},
		{"refundOfExpenseId", e.RefundOfExpenseID}, {"refundReason", e.RefundReason},
		{"externalTransactionId", e.ExternalTransactionID}, {"source", e.Source}, {"links", e.Links}, {"tripId", e.TripID},
	}
}

func (s *carCore) recordStateTx(ctx context.Context, tx *sql.Tx, recordType string, id int64) ([]auditField, error) {
	switch recordType {
	case RecordTypeExpense:
		e, err := scanExpenseOne(ctx, tx, "SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, id)
		if err != nil {
			return nil, err
		}
		return expenseAuditFields(e), nil
	case RecordTypeServiceLog:
		var kind, title, doneDate, comment string
		var odometer sql.NullInt64
		err := tx.QueryRowContext(ctx, `
			SELECT kind, title, done_date, odometer_km, comment
			FROM service_logs WHERE car_id = ? AND id = ?`, s.scope.CarID, id).
			Scan(&kind, &title, &doneDate, &odometer, &comment)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		return []auditField{
			{"kind", kind}, {"title", title}, {"doneDate", doneDate},
			{"odometerKm", nullableInt(odometer)}, {"comment", comment},
		}, nil
	case RecordTypeOdometerReading:
		var km int64
		var date, source string
		err := tx.QueryRowContext(ctx, `
			SELECT odometer_km, recorded_date, source
			FROM odometer_readings WHERE car_id = ? AND id = ?`, s.scope.CarID, id).
			Scan(&km, &date, &source)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		if err != nil {
			return nil, err
		}
		return []auditField{{"odometerKm", km}, {"recordedDate", date}, {"source", source}}, nil
	}
	return nil, &domain.ValidationError{Field: "recordType", Message: "invalid record type"}
}

func diffAuditFields(before, after []auditField) []RecordChange {
	changes := make([]RecordChange, 0)
	afterByField := make(map[string]any, len(after))
	for _, item := range after {
		afterByField[item.Field] = item.Value
	}
	seen := make(map[string]bool, len(before))
	for _, item := range before {
		seen[item.Field] = true
		next, ok := afterByField[item.Field]
		if !ok || !reflect.DeepEqual(item.Value, next) {
			changes = append(changes, RecordChange{Field: item.Field, Old: item.Value, New: next})
		}
	}
	for _, item := range after {
		if !seen[item.Field] {
			changes = append(changes, RecordChange{Field: item.Field, Old: nil, New: item.Value})
		}
	}
	return changes
}

func valuesToChanges(fields []auditField, oldToNil bool) []RecordChange {
	changes := make([]RecordChange, 0, len(fields))
	for _, item := range fields {
		if oldToNil {
			changes = append(changes, RecordChange{Field: item.Field, Old: item.Value, New: nil})
		} else {
			changes = append(changes, RecordChange{Field: item.Field, Old: nil, New: item.Value})
		}
	}
	return changes
}

func (s *MCPRepo) requireStandaloneServiceLogTx(ctx context.Context, tx *sql.Tx, id int64) error {
	var linked bool
	err := tx.QueryRowContext(ctx, `
		SELECT EXISTS (
			SELECT 1 FROM service_logs WHERE car_id = ?1 AND id = ?2 AND
			    (expense_id IS NOT NULL OR maintenance_item_id IS NOT NULL OR issue_id IS NOT NULL)
			UNION ALL SELECT 1 FROM expense_links WHERE car_id = ?1 AND target_type IN ('service_log','document') AND target_id = ?2
			UNION ALL SELECT 1 FROM service_payment_links WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM attachments WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM car_issues WHERE car_id = ?1 AND resolved_log_id = ?2
			UNION ALL SELECT 1 FROM installed_parts WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM supply_uses WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM warranties WHERE car_id = ?1 AND service_log_id = ?2
			UNION ALL SELECT 1 FROM telegram_intake_batches b
			    WHERE b.car_id = ?1 AND ?2 IN (`+sqlJSONInInts(s.isPG(), "b.service_log_ids")+`)
			UNION ALL SELECT 1 FROM work_orders w
			    WHERE w.car_id = ?1 AND ?2 IN (`+sqlJSONInInts(s.isPG(), "w.log_ids")+`)
		)`, s.scope.CarID, id).Scan(&linked)
	if err != nil {
		return err
	}
	if linked {
		return &domain.ValidationError{Field: "serviceLogId", Message: "service logs linked to payments, maintenance, issues, attachments or parts can only be changed in the app"}
	}
	return nil
}

func (s *MCPRepo) MCPUpdateServiceLog(ctx context.Context, id int64, patch ServiceLogChanges, key, today string) (int64, bool, error) {
	if patch == (ServiceLogChanges{}) {
		return 0, false, &domain.ValidationError{Field: "serviceLogId", Message: "supply at least one field to change"}
	}
	return s.mcpAction(ctx, key, id, []any{s.scope.ActorID, patch}, func(tx *sql.Tx) (int64, error) {
		if err := s.requireActiveCarTx(ctx, tx); err != nil {
			return 0, err
		}
		if err := s.requireAuthor(ctx, tx, "service_logs", id); err != nil {
			return 0, err
		}
		var kind, title, doneDate, comment string
		var odometer sql.NullInt64
		err := tx.QueryRowContext(ctx, `
			SELECT kind, title, done_date, odometer_km, comment
			FROM service_logs WHERE car_id = ? AND id = ?`, s.scope.CarID, id).
			Scan(&kind, &title, &doneDate, &odometer, &comment)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if err = s.requireStandaloneServiceLogTx(ctx, tx, id); err != nil {
			return 0, err
		}
		before, err := s.recordStateTx(ctx, tx, RecordTypeServiceLog, id)
		if err != nil {
			return 0, err
		}
		if patch.Kind != nil {
			kind = strings.TrimSpace(string(*patch.Kind))
			if kind != string(domain.LogService) && kind != string(domain.LogRepair) && kind != string(domain.LogDocument) {
				return 0, &domain.ValidationError{Field: "kind", Message: "expected service, repair or document"}
			}
		}
		if patch.Title != nil {
			title = strings.TrimSpace(*patch.Title)
			if title == "" {
				return 0, &domain.ValidationError{Field: "title", Message: "must not be blank"}
			}
			if err = domain.ValidateLength("title", title, 120); err != nil {
				return 0, err
			}
		}
		if patch.DoneDate != nil {
			doneDate = strings.TrimSpace(*patch.DoneDate)
			if err = domain.ValidateDate("doneDate", doneDate); err != nil {
				return 0, err
			}
			if today != "" && doneDate > today {
				return 0, &domain.ValidationError{Field: "doneDate", Message: "must not be a future date"}
			}
		}
		if patch.OdometerKm != nil {
			if *patch.OdometerKm < 1 || *patch.OdometerKm > 9999999 {
				return 0, &domain.ValidationError{Field: "odometerKm", Message: "must be between 1 and 9999999 km"}
			}
			odometer = sql.NullInt64{Int64: *patch.OdometerKm, Valid: true}
		}
		if patch.Comment != nil {
			comment = *patch.Comment
			if err = domain.ValidateLength("comment", comment, 500); err != nil {
				return 0, err
			}
		}
		at := domain.Timestamp()
		if _, err = tx.ExecContext(ctx, `
			UPDATE service_logs SET kind = ?, title = ?, done_date = ?, odometer_km = ?, comment = ?, updated_at = ?
			WHERE car_id = ? AND id = ?`,
			kind, title, doneDate, nullableInt(odometer), comment, at, s.scope.CarID, id); err != nil {
			return 0, err
		}
		if patch.OdometerKm != nil || (patch.DoneDate != nil && odometer.Valid) {
			if err = s.syncServiceReadingTx(ctx, tx, id, doneDate, odometer, at); err != nil {
				return 0, err
			}
		}
		after, err := s.recordStateTx(ctx, tx, RecordTypeServiceLog, id)
		if err != nil {
			return 0, err
		}
		if err = s.recordAuditTx(ctx, tx, RecordTypeServiceLog, id, "update", diffAuditFields(before, after), at); err != nil {
			return 0, err
		}
		return id, nil
	})
}

func (s *MCPRepo) syncServiceReadingTx(ctx context.Context, tx *sql.Tx, logID int64, doneDate string, odometer sql.NullInt64, at string) error {
	if s.scope.IsMember() {
		var forbidden bool
		if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM odometer_readings WHERE car_id=? AND service_log_id=? AND created_by_user_id IS DISTINCT FROM ?)`, s.scope.CarID, logID, s.scope.ActorID).Scan(&forbidden); err != nil {
			return err
		}
		if forbidden {
			return ErrRecordForbidden
		}
	}
	if !odometer.Valid {
		if _, err := tx.ExecContext(ctx, `DELETE FROM odometer_readings WHERE car_id = ? AND service_log_id = ?`, s.scope.CarID, logID); err != nil {
			return err
		}
		return reconcileOdometer(ctx, tx, s.scope.CarID)
	}
	var readingID int64
	err := tx.QueryRowContext(ctx, `SELECT id FROM odometer_readings WHERE car_id = ? AND service_log_id = ?`, s.scope.CarID, logID).Scan(&readingID)
	switch {
	case errors.Is(err, sql.ErrNoRows):
		_, err = tx.ExecContext(ctx, `
			INSERT INTO odometer_readings(car_id, odometer_km, recorded_date, source, service_log_id, created_by_user_id, created_at)
			VALUES (?1, ?2, ?3, 'service', ?4, (SELECT created_by_user_id FROM service_logs WHERE car_id=?1 AND id=?4), ?5)`,
			s.scope.CarID, odometer.Int64, doneDate, logID, at)
	case err == nil:
		_, err = tx.ExecContext(ctx, `UPDATE odometer_readings SET odometer_km = ?, recorded_date = ? WHERE car_id = ? AND id = ?`,
			odometer.Int64, doneDate, s.scope.CarID, readingID)
	}
	if err != nil {
		return err
	}
	return reconcileOdometer(ctx, tx, s.scope.CarID)
}

func (s *MCPRepo) MCPDeleteServiceLog(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, s.scope.ActorID, func(tx *sql.Tx) (int64, error) {
		if err := s.requireActiveCarTx(ctx, tx); err != nil {
			return 0, err
		}
		if err := s.requireAuthor(ctx, tx, "service_logs", id); err != nil {
			return 0, err
		}
		if _, err := s.recordStateTx(ctx, tx, RecordTypeServiceLog, id); err != nil {
			return 0, err
		}
		if err := s.requireStandaloneServiceLogTx(ctx, tx, id); err != nil {
			return 0, err
		}
		if err := s.archiveRecordTx(ctx, tx, RecordTypeServiceLog, id); err != nil {
			return 0, err
		}
		if err := reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
			return 0, err
		}
		return id, nil
	})
}

func (s *MCPRepo) MCPUpdateOdometerReading(ctx context.Context, id int64, patch ReadingChanges, key, today string) (int64, bool, error) {
	if patch == (ReadingChanges{}) {
		return 0, false, &domain.ValidationError{Field: "readingId", Message: "supply at least one field to change"}
	}
	return s.mcpAction(ctx, key, id, []any{s.scope.ActorID, patch}, func(tx *sql.Tx) (int64, error) {
		if err := s.requireActiveCarTx(ctx, tx); err != nil {
			return 0, err
		}
		if err := s.requireAuthor(ctx, tx, "odometer_readings", id); err != nil {
			return 0, err
		}
		var km int64
		var date, source string
		var expenseID, serviceLogID sql.NullInt64
		err := tx.QueryRowContext(ctx, `
			SELECT odometer_km, recorded_date, source, expense_id, service_log_id
			FROM odometer_readings WHERE car_id = ? AND id = ?`, s.scope.CarID, id).
			Scan(&km, &date, &source, &expenseID, &serviceLogID)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if source != "manual" || expenseID.Valid || serviceLogID.Valid {
			return 0, &domain.ValidationError{Field: "readingId", Message: "only manual odometer readings can be corrected through MCP"}
		}
		before, err := s.recordStateTx(ctx, tx, RecordTypeOdometerReading, id)
		if err != nil {
			return 0, err
		}
		if patch.OdometerKm != nil {
			if *patch.OdometerKm < 1 || *patch.OdometerKm > 9999999 {
				return 0, &domain.ValidationError{Field: "odometerKm", Message: "must be between 1 and 9999999 km"}
			}
			km = *patch.OdometerKm
		}
		if patch.RecordedDate != nil {
			date = strings.TrimSpace(*patch.RecordedDate)
			if err = domain.ValidateDate("recordedDate", date); err != nil {
				return 0, err
			}
			if today != "" && date > today {
				return 0, &domain.ValidationError{Field: "recordedDate", Message: "must not be a future date"}
			}
		}
		at := domain.Timestamp()
		if _, err = tx.ExecContext(ctx, `UPDATE odometer_readings SET odometer_km = ?, recorded_date = ? WHERE car_id = ? AND id = ?`,
			km, date, s.scope.CarID, id); err != nil {
			return 0, err
		}
		if err = reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
			return 0, err
		}
		after, err := s.recordStateTx(ctx, tx, RecordTypeOdometerReading, id)
		if err != nil {
			return 0, err
		}
		if err = s.recordAuditTx(ctx, tx, RecordTypeOdometerReading, id, "update", diffAuditFields(before, after), at); err != nil {
			return 0, err
		}
		return id, nil
	})
}

// Check the same relationships before archiving and before restoring any row.
func (s *carCore) checkArchivePayload(recordType string, id int64, payload recordArchivePayload) error {
	parentID := strconv.FormatInt(id, 10)
	if string(payload.Row["id"]) != parentID {
		return ErrNotFound
	}
	carID := strconv.FormatInt(int64(s.scope.CarID), 10)
	actorID := strconv.FormatInt(int64(s.scope.ActorID), 10)
	checkRow := func(row archivedRow) error {
		if string(row["car_id"]) != carID {
			return ErrNotFound
		}
		if s.scope.IsMember() && string(row["created_by_user_id"]) != actorID {
			return ErrRecordForbidden
		}
		return nil
	}
	if err := checkRow(payload.Row); err != nil {
		return err
	}
	for _, reading := range payload.Dependents {
		if err := checkRow(reading); err != nil {
			return err
		}
		switch recordType {
		case RecordTypeExpense:
			if string(reading["expense_id"]) != parentID || reading["service_log_id"] != nil || string(reading["source"]) != "expense" {
				return ErrNotFound
			}
		case RecordTypeServiceLog:
			if string(reading["service_log_id"]) != parentID || reading["expense_id"] != nil || string(reading["source"]) != "service" {
				return ErrNotFound
			}
		default:
			return ErrNotFound
		}
	}
	return nil
}

// clearDeletedAuthorTx drops the archived author when that account no longer exists,
// as deleting the account does for records that are not archived.
func clearDeletedAuthorTx(ctx context.Context, tx *sql.Tx, row archivedRow) error {
	author := row["created_by_user_id"]
	if author == nil {
		return nil
	}
	id, err := strconv.ParseInt(string(author), 10, 64)
	if err != nil {
		return err
	}
	var exists bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM users WHERE id = ?)`, id).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		row["created_by_user_id"] = nil
	}
	return nil
}

func insertArchivedRowTx(ctx context.Context, tx *sql.Tx, table string, row archivedRow) error {
	if err := clearDeletedAuthorTx(ctx, tx, row); err != nil {
		return err
	}
	columns := make([]string, 0, len(row))
	values := make([]any, 0, len(row))
	for name, value := range row {
		columns = append(columns, quoteIdent(name))
		switch {
		case value == nil:
			values = append(values, nil)
		case name == "idempotency_response":
			values = append(values, value)
		default:
			values = append(values, string(value))
		}
	}
	query := "INSERT INTO " + quoteIdent(table) + " (" + strings.Join(columns, ",") + ") VALUES (?" + strings.Repeat(",?", len(columns)-1) + ")"
	_, err := tx.ExecContext(ctx, query, values...)
	if IsConstraintError(err) {
		return &domain.ValidationError{Field: "recordId", Message: "cannot restore because a conflicting record exists"}
	}
	return err
}

func (s *MCPRepo) MCPRestoreRecord(ctx context.Context, recordType string, id int64, key string) (int64, bool, error) {
	table, err := recordTable(recordType)
	if err != nil {
		return 0, false, err
	}
	if id <= 0 {
		return 0, false, &domain.ValidationError{Field: "recordId", Message: "must be a positive integer"}
	}
	return s.mcpAction(ctx, key, id, []any{s.scope.ActorID, recordType}, func(tx *sql.Tx) (int64, error) {
		var author sql.NullInt64
		var payloadRaw string
		var restoredAt sql.NullString
		err := tx.QueryRowContext(ctx, `
			SELECT author_user_id, payload, restored_at
			FROM record_archives WHERE car_id = ? AND record_type = ? AND record_id = ?`,
			s.scope.CarID, recordType, id).Scan(&author, &payloadRaw, &restoredAt)
		if errors.Is(err, sql.ErrNoRows) {
			return 0, ErrNotFound
		}
		if err != nil {
			return 0, err
		}
		if restoredAt.Valid {
			return 0, &domain.ValidationError{Field: "recordId", Message: "record is not deleted"}
		}
		if err := s.requireRecordAuthor(author); err != nil {
			return 0, err
		}
		var payload recordArchivePayload
		if err = json.Unmarshal([]byte(payloadRaw), &payload); err != nil {
			return 0, err
		}
		if err := s.checkArchivePayload(recordType, id, payload); err != nil {
			return 0, err
		}
		if err = insertArchivedRowTx(ctx, tx, table, payload.Row); err != nil {
			return 0, err
		}
		switch recordType {
		case RecordTypeExpense:
			err = enqueueRecordWebhook(ctx, tx, s.scope.CarID, domain.WebhookEventExpenseCreated, id)
		case RecordTypeServiceLog:
			err = enqueueRecordWebhook(ctx, tx, s.scope.CarID, domain.WebhookEventServiceCompleted, id)
		}
		if err != nil {
			return 0, err
		}
		for _, reading := range payload.Dependents {
			if err = insertArchivedRowTx(ctx, tx, "odometer_readings", reading); err != nil {
				return 0, err
			}
		}
		at := domain.Timestamp()
		actor := auditActorID(ctx, s.scope)
		if _, err = tx.ExecContext(ctx, `
			UPDATE record_archives SET restored_by_user_id = NULLIF(?, 0), restored_at = ?
			WHERE car_id = ? AND record_type = ? AND record_id = ?`,
			actor, at, s.scope.CarID, recordType, id); err != nil {
			return 0, err
		}
		if recordType == RecordTypeExpense || recordType == RecordTypeServiceLog || recordType == RecordTypeOdometerReading {
			if err = reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
				return 0, err
			}
		}
		fields, err := s.recordStateTx(ctx, tx, recordType, id)
		if err != nil {
			return 0, err
		}
		if err = s.recordAuditTx(ctx, tx, recordType, id, "restore", valuesToChanges(fields, false), at); err != nil {
			return 0, err
		}
		return id, nil
	})
}

func normalizeAuditValue(field string, value any) any {
	if field == "isFullTank" || field == "missedPrevious" {
		if number, ok := value.(float64); ok && (number == 0 || number == 1) {
			return number == 1
		}
	}
	if field == "lineItems" {
		if raw, ok := value.(string); ok {
			var parsed any
			if json.Unmarshal([]byte(raw), &parsed) == nil {
				return parsed
			}
		}
	}
	return value
}

func (s *MCPRepo) MCPRecordHistory(ctx context.Context, recordType string, id int64) (RecordHistory, error) {
	table, err := recordTable(recordType)
	if err != nil {
		return RecordHistory{}, err
	}
	if id <= 0 {
		return RecordHistory{}, &domain.ValidationError{Field: "recordId", Message: "must be a positive integer"}
	}
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return RecordHistory{}, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return RecordHistory{}, err
	}
	recordAuthor, err := recordAuthorColumn(ctx, tx, table, s.scope.CarID, id)
	if err != nil && !errors.Is(err, ErrNotFound) {
		return RecordHistory{}, err
	}
	active := err == nil
	var author, archivedBy sql.NullInt64
	var archivedAt string
	var restoredAt sql.NullString
	archiveErr := tx.QueryRowContext(ctx, `
		SELECT author_user_id, archived_by_user_id, archived_at, restored_at
		FROM record_archives WHERE car_id = ? AND record_type = ? AND record_id = ?`,
		s.scope.CarID, recordType, id).Scan(&author, &archivedBy, &archivedAt, &restoredAt)
	hasArchive := archiveErr == nil
	if archiveErr != nil && !errors.Is(archiveErr, sql.ErrNoRows) {
		return RecordHistory{}, archiveErr
	}
	if !active && !hasArchive {
		return RecordHistory{}, ErrNotFound
	}
	if !active {
		recordAuthor = author
	}
	if err := s.requireRecordAuthor(recordAuthor); err != nil {
		return RecordHistory{}, err
	}
	result := RecordHistory{
		RecordType: recordType, RecordID: id,
		Deleted: !active && hasArchive && !restoredAt.Valid,
		Items:   make([]RecordHistoryEntry, 0),
	}
	if result.Deleted {
		result.DeletedAt = new(archivedAt)
		if archivedBy.Valid && archivedBy.Int64 > 0 {
			result.DeletedBy = s.recordAuthorByID(ctx, tx, domain.UserID(archivedBy.Int64), "")
		}
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT a.id, a.action, a.actor_user_id, a.actor_display_name, a.changes, a.created_at,
		       COALESCE(u.display_name, '')
		FROM record_audit a LEFT JOIN users u ON u.id = a.actor_user_id
		WHERE a.car_id = ? AND a.record_type = ? AND a.record_id = ?
		ORDER BY a.id`, s.scope.CarID, recordType, id)
	if err != nil {
		return RecordHistory{}, err
	}
	defer rows.Close()
	for rows.Next() {
		var item RecordHistoryEntry
		var actorID sql.NullInt64
		var storedName, liveName, changesRaw string
		if err = rows.Scan(&item.ID, &item.Action, &actorID, &storedName, &changesRaw, &item.At, &liveName); err != nil {
			return RecordHistory{}, err
		}
		if actorID.Valid && actorID.Int64 > 0 {
			name := liveName
			if name == "" {
				name = storedName
			}
			item.Actor = &domain.RecordAuthor{ID: domain.UserID(actorID.Int64), DisplayName: name}
		}
		item.Changes = make([]RecordChange, 0)
		if err = json.Unmarshal([]byte(changesRaw), &item.Changes); err != nil {
			return RecordHistory{}, err
		}
		for i := range item.Changes {
			item.Changes[i].Old = normalizeAuditValue(item.Changes[i].Field, item.Changes[i].Old)
			item.Changes[i].New = normalizeAuditValue(item.Changes[i].Field, item.Changes[i].New)
		}
		result.Items = append(result.Items, item)
	}
	if err = rows.Err(); err != nil {
		return RecordHistory{}, err
	}
	return result, tx.Commit()
}

func (s *MCPRepo) recordAuthorByID(ctx context.Context, tx *sql.Tx, id domain.UserID, fallback string) *domain.RecordAuthor {
	if id <= 0 {
		if fallback == "" {
			return nil
		}
		return &domain.RecordAuthor{DisplayName: fallback}
	}
	name := ""
	if err := tx.QueryRowContext(ctx, `SELECT display_name FROM users WHERE id = ?`, id).Scan(&name); err != nil {
		name = fallback
	}
	if name == "" && fallback != "" {
		name = fallback
	}
	return &domain.RecordAuthor{ID: id, DisplayName: name}
}
