package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type SaveEstimateInput struct {
	Text              string `json:"text"`
	Source            string `json:"source,omitempty"`
	MaintenanceItemID *int64 `json:"maintenanceItemId"`
	IssueID           *int64 `json:"issueId"`
}

type AgreedEstimate struct {
	SaveEstimateInput
	ID        int64                `json:"id"`
	CreatedAt string               `json:"createdAt"`
	CreatedBy *domain.RecordAuthor `json:"createdBy,omitempty"`
	ExpenseID *int64               `json:"expenseId"`
}

const estimateColumns = `e.id, e.text, e.source, e.maintenance_item_id, e.issue_id, e.created_at,
	(SELECT w.expense_id FROM work_orders w WHERE w.car_id = e.car_id AND w.estimate_id = e.id)` + authorByID + "e.created_by_user_id)"

func scanEstimate(row scanner, extra ...any) (AgreedEstimate, error) {
	var item AgreedEstimate
	var author sql.NullString
	columns := []any{&item.ID, &item.Text, &item.Source, &item.MaintenanceItemID, &item.IssueID, &item.CreatedAt, &item.ExpenseID, &author}
	err := row.Scan(append(columns, extra...)...)
	item.CreatedBy = decodeAuthor(author)
	return item, err
}

func (s *MaintenanceRepo) Estimates(ctx context.Context) ([]AgreedEstimate, error) {
	return queryItems(ctx, s.DB, func(row scanner) (AgreedEstimate, error) { return scanEstimate(row) }, "SELECT "+estimateColumns+" FROM agreed_estimates e WHERE e.car_id = ? ORDER BY e.id DESC", s.scope.CarID)
}

// RecentAgreedEstimate is the newest open quote for this car from the last
// 180 days. A family editor only sees a quote they saved. A quote already
// linked to a work order is closed.
func (s *MaintenanceRepo) RecentAgreedEstimate(ctx context.Context) (AgreedEstimate, bool, error) {
	cutoff := time.Now().Add(-180 * 24 * time.Hour).UTC().Format(time.RFC3339Nano)
	query := `SELECT ` + estimateColumns + ` FROM agreed_estimates e
		WHERE e.car_id = ? AND e.created_at >= ?
		AND NOT EXISTS (
			SELECT 1 FROM work_orders w WHERE w.car_id = e.car_id AND w.estimate_id = e.id
		)`
	args := []any{s.scope.CarID, cutoff}
	if s.scope.Role == string(domain.RoleEditor) {
		if s.scope.ActorID == 0 {
			return AgreedEstimate{}, false, nil
		}
		query += ` AND e.created_by_user_id = ?`
		args = append(args, s.scope.ActorID)
	}
	query += ` ORDER BY e.id DESC LIMIT 1`
	item, err := scanEstimate(s.DB.QueryRowContext(ctx, query, args...))
	if errors.Is(err, sql.ErrNoRows) {
		return AgreedEstimate{}, false, nil
	}
	if err != nil {
		return AgreedEstimate{}, false, err
	}
	return item, true, nil
}

func (s *MaintenanceRepo) validateEstimateLinks(ctx context.Context, tx *sql.Tx, maintenanceID, issueID *int64, requireOpen bool) error {
	if issueID != nil {
		if maintenanceID != nil {
			return &domain.ValidationError{Field: "issueId", Message: "Выберите одно дело или одну проблему."}
		}
		if err := s.requireAuthor(ctx, tx, "car_issues", *issueID); err != nil {
			return err
		}
		issue, err := issueByID(ctx, tx, s.scope.CarID, *issueID)
		if err != nil {
			return err
		}
		if requireOpen && issue.Status != domain.IssueOpen {
			return ErrAlreadyResolved
		}
		maintenanceID = issue.MaintenanceItemID
	}
	if maintenanceID != nil {
		if err := s.requireAuthor(ctx, tx, "maintenance_items", *maintenanceID); err != nil {
			return err
		}
		item, err := maintenanceByID(ctx, tx, s.scope.CarID, *maintenanceID)
		if err != nil {
			return err
		}
		if item.Kind != domain.MaintenanceService {
			return &domain.ValidationError{Field: "maintenanceItemId", Message: "Выберите дело по обслуживанию машины."}
		}
	}
	return nil
}

func (s *MaintenanceRepo) SaveEstimate(ctx context.Context, input SaveEstimateInput, key string) (AgreedEstimate, bool, error) {
	var item AgreedEstimate
	if strings.TrimSpace(key) == "" {
		return item, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return item, false, err
	}
	if strings.TrimSpace(input.Text) == "" || strings.ContainsRune(input.Text, 0) {
		return item, false, &domain.ValidationError{Field: "text", Message: "Укажите текст сметы."}
	}
	if err := domain.ValidateLength("text", input.Text, 20000); err != nil {
		return item, false, err
	}
	switch input.Source {
	case "", "entered", "document", "ai":
	default:
		return item, false, &domain.ValidationError{Field: "source", Message: "Проверьте источник сметы."}
	}
	// A deleted task clears the link but must not change the original request's identity.
	raw, err := json.Marshal(input)
	if err != nil {
		return item, false, err
	}
	hash := sha256.Sum256(raw)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return item, false, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return item, false, err
	}
	var matches bool
	item, err = scanEstimate(tx.QueryRowContext(ctx, `
		SELECT `+estimateColumns+`, e.request_hash = ? AND e.created_by_user_id IS NOT DISTINCT FROM ? FROM agreed_estimates e
		WHERE e.car_id = ? AND e.request_key = ?`, hash[:], actorArg(ctx), s.scope.CarID, key), &matches)
	if err == nil {
		if err = s.requireAuthor(ctx, tx, "agreed_estimates", item.ID); err != nil {
			return AgreedEstimate{}, false, err
		}
		if !matches {
			return AgreedEstimate{}, false, ErrIdempotencyConflict
		}
		if err = s.validateEstimateLinks(ctx, tx, item.MaintenanceItemID, item.IssueID, false); err != nil {
			return AgreedEstimate{}, false, err
		}
		return item, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return item, false, err
	}
	if err = s.validateEstimateLinks(ctx, tx, input.MaintenanceItemID, input.IssueID, true); err != nil {
		return item, false, err
	}
	item = AgreedEstimate{SaveEstimateInput: input, CreatedAt: domain.Timestamp(), CreatedBy: loadActor(ctx, tx)}
	err = tx.QueryRowContext(ctx, `
		INSERT INTO agreed_estimates (car_id, text, source, maintenance_item_id, issue_id, created_by_user_id, created_at, request_key, request_hash)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, s.scope.CarID, input.Text, input.Source, input.MaintenanceItemID,
		input.IssueID, actorArg(ctx), item.CreatedAt, key, hash[:]).Scan(&item.ID)
	if err != nil {
		return item, false, err
	}
	err = tx.Commit()
	return item, err == nil, err
}

type WorkOrderRecord struct {
	WorkOrderResult
	EstimateID *int64     `json:"estimateId"`
	Text       string     `json:"text"`
	CreatedAt  string     `json:"createdAt"`
	Visit      *VisitPlan `json:"visit,omitempty"`
}

func (s *MaintenanceRepo) WorkOrder(ctx context.Context, expenseID int64) (WorkOrderRecord, error) {
	var order WorkOrderRecord
	var raw []byte
	var visit string
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return order, err
	}
	defer tx.Rollback()
	err = tx.QueryRowContext(ctx, `SELECT expense_id, estimate_id, text, log_ids, created_at, visit_plan
		FROM work_orders WHERE car_id = ? AND expense_id = ?`, s.scope.CarID, expenseID).
		Scan(&order.ExpenseID, &order.EstimateID, &order.Text, &raw, &order.CreatedAt, &visit)
	if errors.Is(err, sql.ErrNoRows) {
		return order, ErrNotFound
	}
	if err == nil {
		err = json.Unmarshal(raw, &order.LogIDs)
	}
	if err == nil && visit != "" {
		err = json.Unmarshal([]byte(visit), &order.Visit)
	}
	if err == nil {
		err = s.readOrderPrices(ctx, tx, &order.WorkOrderResult)
	}
	return order, err
}
