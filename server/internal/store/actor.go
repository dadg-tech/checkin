package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
)

type actorKey struct{}

// WithActor records who is creating garage records in this context.
func WithActor(ctx context.Context, id domain.UserID) context.Context {
	if id <= 0 {
		return ctx
	}
	return context.WithValue(ctx, actorKey{}, id)
}

func actorID(ctx context.Context) (domain.UserID, bool) {
	id, ok := ctx.Value(actorKey{}).(domain.UserID)
	return id, ok && id > 0
}

func actorArg(ctx context.Context) any {
	id, ok := actorID(ctx)
	if !ok {
		return nil
	}
	return int64(id)
}

const authorByID = `, (SELECT CAST(u.id AS TEXT) || ':' || u.display_name
	FROM users u WHERE u.id = `
const authorColumn = authorByID + "created_by_user_id)"
const expenseAuthorColumn = authorByID + "e.created_by_user_id)"
const logAuthorColumn = authorByID + "sl.created_by_user_id)"

func decodeAuthor(raw sql.NullString) *domain.RecordAuthor {
	if !raw.Valid || raw.String == "" {
		return nil
	}
	if strings.HasPrefix(raw.String, "{") {
		var author domain.RecordAuthor
		if err := json.Unmarshal([]byte(raw.String), &author); err != nil || author.ID == 0 {
			return nil
		}
		return &author
	}
	idStr, name, ok := strings.Cut(raw.String, ":")
	if !ok {
		return nil
	}
	id, err := strconv.ParseInt(idStr, 10, 64)
	if err != nil || id <= 0 {
		return nil
	}
	return &domain.RecordAuthor{ID: domain.UserID(id), DisplayName: name}
}

func loadActor(ctx context.Context, db rowQuerier) *domain.RecordAuthor {
	id, ok := actorID(ctx)
	if !ok {
		return nil
	}
	var name string
	err := db.QueryRowContext(ctx, `SELECT display_name FROM users WHERE id = ?`, id).Scan(&name)
	if err != nil {
		return nil
	}
	return &domain.RecordAuthor{ID: id, DisplayName: name}
}

func (s *carCore) requireOwner(ctx context.Context) error {
	actor, ok := actorID(ctx)
	if s.scope.IsMember() ||
		s.scope.ActorID != 0 && s.scope.ActorID != s.scope.UserID ||
		ok && actor != s.scope.UserID {
		return ErrCarForbidden
	}
	return nil
}

func (s *carCore) requireAuthor(ctx context.Context, db *sql.Tx, table string, id int64) error {
	check := s.requireActiveCarTx
	if table == "expenses" || table == "odometer_readings" {
		check = func(ctx context.Context, tx *sql.Tx) error { return requireActiveFuelCarTx(ctx, s, tx) }
	}
	if err := check(ctx, db); err != nil {
		return err
	}
	switch table {
	case "expense_templates", "scheduled_reminders", "attachments", "expenses", "odometer_readings", "maintenance_items", "service_logs", "car_issues", "agreed_estimates", "retrofit_projects", "trips", "car_workshops":
	default:
		return errors.New("unknown record table")
	}
	if !s.scope.IsMember() {
		return nil
	}
	author, err := recordAuthorColumn(ctx, db, table, s.scope.CarID, id)
	if err != nil {
		return err
	}
	return s.requireRecordAuthor(author)
}

func recordAuthorColumn(ctx context.Context, tx *sql.Tx, table string, carID domain.CarID, id int64) (sql.NullInt64, error) {
	var author sql.NullInt64
	err := tx.QueryRowContext(ctx, `SELECT created_by_user_id FROM `+quoteIdent(table)+` WHERE car_id = ? AND id = ?`, carID, id).Scan(&author)
	if errors.Is(err, sql.ErrNoRows) {
		return author, ErrNotFound
	}
	return author, err
}

// Records created before family sharing belong to the car owner.
func (s *carCore) requireRecordAuthor(author sql.NullInt64) error {
	owner := s.scope.UserID
	if author.Valid {
		owner = domain.UserID(author.Int64)
	}
	if s.scope.IsMember() && owner != s.scope.ActorID {
		return ErrRecordForbidden
	}
	return nil
}

// Serialize writes that inspect a car's current state before making changes.
// Uses the same transaction-scoped advisory lock everywhere so concurrent
// writes to one car never deadlock against row locks on cars.
func (s *carCore) lockCarForWrite(ctx context.Context, tx *sql.Tx) error {
	return s.account.lockCarForWrite(ctx, tx, s.scope.CarID)
}

// lockCarForWrite takes the per-car transaction advisory lock used by every
// account-level write that spans offers or related rows.
func (s *storeCore) lockCarForWrite(ctx context.Context, tx *sql.Tx, carID domain.CarID) error {
	return lockCarIDForWrite(ctx, tx, s.IsPostgres(), carID)
}

func lockCarIDForWrite(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID) error {
	if !pg || carID <= 0 {
		return nil
	}
	_, err := tx.ExecContext(ctx, "SELECT pg_advisory_xact_lock(?)", int64(carID))
	return err
}

func (s *carCore) requireActiveOwnerTx(ctx context.Context, tx *sql.Tx) error {
	if err := s.requireOwner(ctx); err != nil {
		return err
	}
	archivedAt, err := carArchiveTime(ctx, tx, s.scope.UserID, s.scope.CarID)
	if archivedAt != nil {
		return ErrNotFound
	}
	return err
}

func withCarWriteTx(ctx context.Context, s *carCore, fn func(*sql.Tx) error) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}

// requireActiveCarTx rejects fuel-only members by default. Writes they may make
// use requireActiveFuelCarTx and check the category themselves.
func (s *carCore) requireActiveCarTx(ctx context.Context, tx *sql.Tx) error {
	if s.scope.IsFuelOnly() {
		return ErrCarForbidden
	}
	return requireActiveFuelCarTx(ctx, s, tx)
}

func requireActiveFuelCarTx(ctx context.Context, s *carCore, tx *sql.Tx) error {
	if s.scope.Role == string(domain.RoleViewer) {
		return ErrCarForbidden
	}
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return err
	}
	return s.requireCarTx(ctx, tx, true)
}

func (s *carCore) requireCarTx(ctx context.Context, tx *sql.Tx, activeOnly bool) error {
	if !s.scope.IsMember() {
		if activeOnly {
			return s.requireActiveOwnerTx(ctx, tx)
		}
		if err := s.requireOwner(ctx); err != nil {
			return err
		}
		_, err := carArchiveTime(ctx, tx, s.scope.UserID, s.scope.CarID)
		return err
	}
	if actor, ok := actorID(ctx); ok && actor != s.scope.ActorID {
		return ErrCarForbidden
	}
	var allowed bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM car_members m JOIN cars c ON c.id = m.car_id AND c.user_id = m.owner_user_id
		WHERE c.id = ? AND c.user_id = ? AND (NOT ? OR c.archived_at IS NULL) AND m.member_user_id = ?
		AND m.revoked_at IS NULL AND m.role = ?)`, s.scope.CarID, s.scope.UserID, activeOnly, s.scope.ActorID, s.scope.Role).Scan(&allowed)
	if err != nil {
		return err
	}
	if !allowed {
		return ErrNotFound
	}
	return nil
}

func (s *MaintenanceRepo) deleteLinkedRecord(ctx context.Context, table string, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.requireAuthor(ctx, tx, table, id); err != nil {
		return err
	}
	if s.scope.IsMember() {
		column := "issue_id"
		extra := ""
		if table == "maintenance_items" {
			column = "maintenance_item_id"
			extra = ` UNION ALL SELECT created_by_user_id FROM car_issues WHERE car_id = ?1 AND maintenance_item_id = ?2
				UNION ALL SELECT created_by_user_id FROM reminder_snoozes WHERE car_id = ?1 AND maintenance_item_id = ?2`
		}
		var protected bool
		err := tx.QueryRowContext(ctx, `SELECT EXISTS (SELECT 1 FROM (
			SELECT created_by_user_id FROM agreed_estimates WHERE car_id = ?1 AND `+column+` = ?2
			UNION ALL SELECT created_by_user_id FROM service_logs WHERE car_id = ?1 AND `+column+` = ?2`+extra+`
		) AS linked WHERE created_by_user_id IS DISTINCT FROM ?3)`, s.scope.CarID, id, s.scope.ActorID).Scan(&protected)
		if err != nil {
			return err
		}
		if protected {
			return ErrRecordForbidden
		}
	}
	result, err := tx.ExecContext(ctx, "DELETE FROM "+table+" WHERE car_id = ? AND id = ?", s.scope.CarID, id)
	if err := checkDeleted(result, err); err != nil {
		return err
	}
	return tx.Commit()
}
