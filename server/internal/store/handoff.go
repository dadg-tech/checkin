package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/app/maintenance"
	"checkin/server/internal/domain"
)

type HandoffConfirmation struct {
	Handoff    domain.Handoff
	ServiceLog *domain.ServiceLog
	Expense    *domain.Expense
}

const handoffColumns = `id, car_id, workshop_name, consent_scope_json, status,
	estimate_lines_json, approved_lines_json, invoice_lines_json, invoice_ref,
	service_log_id, expense_id, idempotency_key, created_at, updated_at`

func scanHandoff(row scanner) (domain.Handoff, error) {
	var h domain.Handoff
	var consentRaw, estimateRaw, approvedRaw, invoiceRaw []byte
	var serviceLogID, expenseID sql.NullInt64
	err := row.Scan(&h.ID, &h.CarID, &h.WorkshopName, &consentRaw, &h.Status,
		&estimateRaw, &approvedRaw, &invoiceRaw, &h.InvoiceRef,
		&serviceLogID, &expenseID, &h.IdempotencyKey, &h.CreatedAt, &h.UpdatedAt)
	if err != nil {
		return h, err
	}
	if serviceLogID.Valid {
		value := serviceLogID.Int64
		h.ServiceLogID = &value
	}
	if expenseID.Valid {
		value := expenseID.Int64
		h.ExpenseID = &value
	}
	if len(consentRaw) > 0 && string(consentRaw) != "" {
		if err = json.Unmarshal(consentRaw, &h.ConsentScope); err != nil {
			return h, err
		}
	}
	if h.ConsentScope.Scope == nil {
		h.ConsentScope.Scope = []domain.HandoffConsentField{}
	}
	for _, item := range []struct {
		raw []byte
		dst *[]domain.HandoffLine
	}{
		{estimateRaw, &h.EstimateLines}, {approvedRaw, &h.ApprovedLines}, {invoiceRaw, &h.InvoiceLines},
	} {
		if len(item.raw) > 0 && string(item.raw) != "" {
			if err = json.Unmarshal(item.raw, item.dst); err != nil {
				return h, err
			}
		}
		if *item.dst == nil {
			*item.dst = []domain.HandoffLine{}
		}
	}
	h.EstimateTotalKopecks = domain.HandoffLinesTotal(h.EstimateLines)
	h.ApprovedTotalKopecks = domain.HandoffLinesTotal(h.ApprovedLines)
	h.InvoiceTotalKopecks = domain.HandoffLinesTotal(h.InvoiceLines)
	h.InvoiceVarianceKopecks = h.InvoiceTotalKopecks - h.ApprovedTotalKopecks
	if len(h.EstimateLines) > 0 {
		h.EstimateDigest = domain.EstimateLinesDigest(h.EstimateLines)
	}
	if len(h.InvoiceLines) > 0 {
		h.InvoiceLinesDigest = domain.InvoiceLinesDigest(h.InvoiceLines)
	}
	if h.InvoiceRef != "" || len(h.InvoiceLines) > 0 {
		h.InvoiceDigest = domain.HandoffInvoiceDigest(h.InvoiceRef, h.InvoiceLines)
	}
	if h.Status == domain.HandoffInvoiced || h.Status == domain.HandoffConfirmed {
		h.UnapprovedLineIDs = domain.UnapprovedInvoiceLineIDs(h.ApprovedLines, h.InvoiceLines)
	}
	return h, nil
}

func handoffJSON(value any) (string, error) {
	raw, err := json.Marshal(value)
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func handoffUniqueViolation(err error) bool {
	if err == nil {
		return false
	}
	message := err.Error()
	return strings.Contains(message, "UNIQUE constraint failed") || strings.Contains(message, "duplicate key value") ||
		strings.Contains(message, "23505")
}

func handoffWorkshopName(input domain.CreateHandoffInput) string {
	if name := strings.TrimSpace(input.WorkshopName); name != "" {
		return name
	}
	return strings.TrimSpace(input.Workshop)
}

func handoffTimestamp(now time.Time) string {
	if now.IsZero() {
		now = time.Now()
	}
	return now.UTC().Format(time.RFC3339Nano)
}

func (s *HandoffRepo) handoffForUpdate(ctx context.Context, tx *sql.Tx, id int64) (domain.Handoff, error) {
	query := "SELECT " + handoffColumns + " FROM workshop_handoffs WHERE car_id = ? AND id = ?"
	if s.isPG() {
		query += " FOR UPDATE"
	}
	h, err := scanHandoff(tx.QueryRowContext(ctx, query, s.scope.CarID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Handoff{}, ErrNotFound
	}
	return h, err
}

func (s *HandoffRepo) Handoffs(ctx context.Context) ([]domain.Handoff, error) {
	rows, err := s.DB.QueryContext(ctx, "SELECT "+handoffColumns+
		" FROM workshop_handoffs WHERE car_id = ? ORDER BY id DESC", s.scope.CarID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.Handoff, 0)
	for rows.Next() {
		h, err := scanHandoff(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, h)
	}
	return items, rows.Err()
}

func (s *HandoffRepo) Handoff(ctx context.Context, id int64) (domain.Handoff, error) {
	h, err := scanHandoff(s.DB.QueryRowContext(ctx, "SELECT "+handoffColumns+
		" FROM workshop_handoffs WHERE car_id = ? AND id = ?", s.scope.CarID, id))
	if errors.Is(err, sql.ErrNoRows) {
		return domain.Handoff{}, ErrNotFound
	}
	return h, err
}

func (s *HandoffRepo) CreateHandoff(ctx context.Context, input domain.CreateHandoffInput, now time.Time) (domain.Handoff, error) {
	consent, err := domain.ValidateCreateHandoff(input)
	if err != nil {
		return domain.Handoff{}, err
	}
	consentJSON, err := handoffJSON(consent)
	if err != nil {
		return domain.Handoff{}, err
	}
	ts := handoffTimestamp(now)
	var id int64
	err = s.DB.QueryRowContext(ctx, `
		INSERT INTO workshop_handoffs (car_id, workshop_name, consent_scope_json, status,
			estimate_lines_json, approved_lines_json, invoice_lines_json, invoice_ref,
			idempotency_key, created_at, updated_at)
		VALUES (?, ?, ?, 'requested', '[]', '[]', '[]', '', '', ?, ?) RETURNING id`,
		s.scope.CarID, handoffWorkshopName(input), consentJSON, ts, ts).Scan(&id)
	if err != nil {
		return domain.Handoff{}, err
	}
	return s.Handoff(ctx, id)
}

func (s *HandoffRepo) SubmitHandoffEstimate(ctx context.Context, id int64, lines []domain.HandoffLine, now time.Time) (domain.Handoff, error) {
	normalized, err := domain.NormalizeHandoffLines(lines)
	if err != nil {
		return domain.Handoff{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Handoff{}, err
	}
	defer tx.Rollback()
	h, err := s.handoffForUpdate(ctx, tx, id)
	if err != nil {
		return domain.Handoff{}, err
	}
	switch h.Status {
	case domain.HandoffRevoked:
		return domain.Handoff{}, domain.ErrHandoffRevoked
	case domain.HandoffRequested, domain.HandoffEstimated:
	default:
		return domain.Handoff{}, domain.ErrHandoffConflict
	}
	linesJSON, err := handoffJSON(normalized)
	if err != nil {
		return domain.Handoff{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workshop_handoffs
		SET status = 'estimated', estimate_lines_json = ?, approved_lines_json = '[]',
		    invoice_lines_json = '[]', invoice_ref = '', updated_at = ?
		WHERE car_id = ? AND id = ?`, linesJSON, handoffTimestamp(now), s.scope.CarID, id); err != nil {
		return domain.Handoff{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Handoff{}, err
	}
	return s.Handoff(ctx, id)
}

func (s *HandoffRepo) ApproveHandoff(ctx context.Context, id int64, decisions map[string]domain.HandoffLineDecision, expectedDigest string, now time.Time) (domain.Handoff, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Handoff{}, err
	}
	defer tx.Rollback()
	h, err := s.handoffForUpdate(ctx, tx, id)
	if err != nil {
		return domain.Handoff{}, err
	}
	switch h.Status {
	case domain.HandoffRevoked:
		return domain.Handoff{}, domain.ErrHandoffRevoked
	case domain.HandoffConfirmed:
		return domain.Handoff{}, domain.ErrHandoffConflict
	case domain.HandoffEstimated, domain.HandoffApproved, domain.HandoffInvoiced:
	default:
		return domain.Handoff{}, domain.ErrHandoffConflict
	}
	target := h.EstimateLines
	targetDigest := domain.EstimateLinesDigest(target)
	status := domain.HandoffApproved
	if h.Status == domain.HandoffInvoiced {
		target = h.InvoiceLines
		targetDigest = domain.InvoiceLinesDigest(target)
		status = domain.HandoffInvoiced
	}
	if len(target) == 0 {
		return domain.Handoff{}, &domain.ValidationError{Field: "decisions", Message: "Сначала отправьте смету или счёт."}
	}
	if strings.TrimSpace(expectedDigest) != targetDigest {
		return domain.Handoff{}, domain.ErrHandoffSnapshotChanged
	}
	approved, err := domain.DecideHandoffLines(target, decisions)
	if err != nil {
		return domain.Handoff{}, err
	}
	approvedJSON, err := handoffJSON(approved)
	if err != nil {
		return domain.Handoff{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workshop_handoffs
		SET status = ?, approved_lines_json = ?, updated_at = ? WHERE car_id = ? AND id = ?`,
		status, approvedJSON, handoffTimestamp(now), s.scope.CarID, id); err != nil {
		return domain.Handoff{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Handoff{}, err
	}
	return s.Handoff(ctx, id)
}

func (s *HandoffRepo) handoffOrderTaken(ctx context.Context, tx *sql.Tx, id int64, workshopName, invoiceRef string) (bool, error) {
	var taken bool
	err := tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM workshop_handoffs
		WHERE car_id = ? AND workshop_name = ? AND invoice_ref = ? AND invoice_ref <> '' AND id <> ?
	)`, s.scope.CarID, workshopName, invoiceRef, id).Scan(&taken)
	return taken, err
}

func (s *HandoffRepo) SubmitHandoffInvoice(ctx context.Context, id int64, invoiceRef string, lines []domain.HandoffLine, now time.Time) (domain.Handoff, error) {
	ref, normalized, err := domain.ValidateHandoffInvoice(invoiceRef, lines)
	if err != nil {
		return domain.Handoff{}, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Handoff{}, err
	}
	defer tx.Rollback()
	h, err := s.handoffForUpdate(ctx, tx, id)
	if err != nil {
		return domain.Handoff{}, err
	}
	switch h.Status {
	case domain.HandoffRevoked:
		return domain.Handoff{}, domain.ErrHandoffRevoked
	case domain.HandoffApproved, domain.HandoffInvoiced:
	default:
		return domain.Handoff{}, domain.ErrHandoffConflict
	}
	taken, err := s.handoffOrderTaken(ctx, tx, id, h.WorkshopName, ref)
	if err != nil {
		return domain.Handoff{}, err
	}
	if taken {
		return domain.Handoff{}, domain.ErrHandoffConflict
	}
	linesJSON, err := handoffJSON(normalized)
	if err != nil {
		return domain.Handoff{}, err
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workshop_handoffs
		SET status = 'invoiced', invoice_lines_json = ?, invoice_ref = ?, updated_at = ?
		WHERE car_id = ? AND id = ?`, linesJSON, ref, handoffTimestamp(now), s.scope.CarID, id); err != nil {
		if handoffUniqueViolation(err) {
			return domain.Handoff{}, domain.ErrHandoffConflict
		}
		return domain.Handoff{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Handoff{}, err
	}
	return s.Handoff(ctx, id)
}

type handoffQueryer interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (s *HandoffRepo) handoffLinkedRecords(ctx context.Context, tx handoffQueryer, h domain.Handoff) (*domain.ServiceLog, *domain.Expense, error) {
	var log *domain.ServiceLog
	var expense *domain.Expense
	if h.ServiceLogID != nil {
		loaded, err := scanServiceLogWithCount(tx.QueryRowContext(ctx,
			"SELECT "+logSelectCols(s.isPG())+" FROM service_logs sl WHERE sl.car_id = ? AND sl.id = ?",
			s.scope.CarID, *h.ServiceLogID))
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, nil, err
		}
		if err == nil {
			log = &loaded
		}
	}
	if h.ExpenseID != nil {
		loaded, err := scanExpenseOne(ctx, tx,
			"SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?",
			s.scope.CarID, *h.ExpenseID)
		if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return nil, nil, err
		}
		if err == nil {
			expense = &loaded
		}
	}
	return log, expense, nil
}

func (s *HandoffRepo) ConfirmHandoff(ctx context.Context, id int64, idempotencyKey string, acceptUnapproved []string, expectedInvoiceDigest string, now time.Time) (HandoffConfirmation, bool, error) {
	key := strings.TrimSpace(idempotencyKey)
	if err := domain.ValidateHandoffIdempotencyKey(key); err != nil {
		return HandoffConfirmation{}, false, err
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return HandoffConfirmation{}, false, err
	}
	defer tx.Rollback()
	if err = s.requireActiveCarTx(ctx, tx); err != nil {
		return HandoffConfirmation{}, false, err
	}
	h, err := s.handoffForUpdate(ctx, tx, id)
	if err != nil {
		return HandoffConfirmation{}, false, err
	}
	if h.Status == domain.HandoffRevoked {
		return HandoffConfirmation{}, false, domain.ErrHandoffRevoked
	}
	if h.Status == domain.HandoffConfirmed {
		if h.IdempotencyKey != key {
			return HandoffConfirmation{}, false, domain.ErrHandoffAlreadyConfirmed
		}
		if err = tx.Commit(); err != nil {
			return HandoffConfirmation{}, false, err
		}
		log, expense, err := s.handoffLinkedRecords(ctx, s.DB, h)
		if err != nil {
			return HandoffConfirmation{}, false, err
		}
		return HandoffConfirmation{Handoff: h, ServiceLog: log, Expense: expense}, false, nil
	}
	if err = domain.ValidateHandoffConfirmation(h, acceptUnapproved, expectedInvoiceDigest); err != nil {
		return HandoffConfirmation{}, false, err
	}
	var sameKey int64
	err = tx.QueryRowContext(ctx, `SELECT id FROM workshop_handoffs
		WHERE car_id = ? AND idempotency_key = ? AND idempotency_key <> '' AND id <> ? LIMIT 1`,
		s.scope.CarID, key, id).Scan(&sameKey)
	if err == nil {
		return HandoffConfirmation{}, false, domain.ErrHandoffIdempotencyConflict
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return HandoffConfirmation{}, false, err
	}
	input := domain.HandoffServiceLogInput(h, now.Format(time.DateOnly))
	result, err := maintenance.CreateServiceLog(ctx, workTx{&MaintenanceRepo{s.carCore}, tx, "", "workshop-handoff"}, input)
	if err != nil {
		return HandoffConfirmation{}, false, err
	}
	if result.Expense == nil {
		return HandoffConfirmation{}, false, errors.New("workshop handoff confirmation did not create an expense")
	}
	logID, expenseID := result.Log.ID, result.Expense.ID
	updated := handoffTimestamp(now)
	if _, err = tx.ExecContext(ctx, `UPDATE workshop_handoffs
		SET status = 'confirmed', service_log_id = ?, expense_id = ?, idempotency_key = ?, updated_at = ?
		WHERE car_id = ? AND id = ?`,
		logID, expenseID, key, updated, s.scope.CarID, id); err != nil {
		if handoffUniqueViolation(err) {
			return HandoffConfirmation{}, false, domain.ErrHandoffIdempotencyConflict
		}
		return HandoffConfirmation{}, false, err
	}
	if err = tx.Commit(); err != nil {
		return HandoffConfirmation{}, false, err
	}
	h.Status = domain.HandoffConfirmed
	h.ServiceLogID = &logID
	h.ExpenseID = &expenseID
	h.IdempotencyKey = key
	h.UpdatedAt = updated
	h.UnapprovedLineIDs = domain.UnapprovedInvoiceLineIDs(h.ApprovedLines, h.InvoiceLines)
	createdLog := result.Log
	return HandoffConfirmation{Handoff: h, ServiceLog: &createdLog, Expense: result.Expense}, true, nil
}

func (s *HandoffRepo) RevokeHandoff(ctx context.Context, id int64, now time.Time) (domain.Handoff, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.Handoff{}, err
	}
	defer tx.Rollback()
	h, err := s.handoffForUpdate(ctx, tx, id)
	if err != nil {
		return domain.Handoff{}, err
	}
	switch h.Status {
	case domain.HandoffRevoked:
		if err = tx.Commit(); err != nil {
			return domain.Handoff{}, err
		}
		return h, nil
	case domain.HandoffConfirmed:
		return domain.Handoff{}, domain.ErrHandoffConflict
	}
	if _, err = tx.ExecContext(ctx, `UPDATE workshop_handoffs
		SET status = 'revoked', updated_at = ? WHERE car_id = ? AND id = ?`,
		handoffTimestamp(now), s.scope.CarID, id); err != nil {
		return domain.Handoff{}, err
	}
	if err = tx.Commit(); err != nil {
		return domain.Handoff{}, err
	}
	return s.Handoff(ctx, id)
}
