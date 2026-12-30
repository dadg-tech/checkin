package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

func normalizeSkipRows(skipRows []int, total int) ([]int, error) {
	seen := make(map[int]bool, len(skipRows))
	normalized := make([]int, 0, len(skipRows))
	for _, row := range skipRows {
		if row < 1 || row > total {
			return nil, &domain.ValidationError{Field: "skipRows", Message: fmt.Sprintf("row %d is outside 1–%d", row, total)}
		}
		if seen[row] {
			return nil, &domain.ValidationError{Field: "skipRows", Message: fmt.Sprintf("row %d is repeated", row)}
		}
		seen[row] = true
		normalized = append(normalized, row)
	}
	slices.Sort(normalized)
	return normalized, nil
}

func importPreviewStaleError() error {
	return &domain.ValidationError{Field: "importId", Message: "preview is stale; run preview_import_expenses again"}
}

type importStoredRow struct {
	row           int
	previewStatus string
	matchID       int64
	matchReason   string
	expense       domain.Expense
	err           *MCPImportRowError
}

func (s *MCPRepo) validateImportDuplicateMatch(ctx context.Context, tx *sql.Tx, row importStoredRow) error {
	current, err := scanExpenseOne(ctx, tx,
		"SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, row.matchID)
	if errors.Is(err, ErrNotFound) {
		return importPreviewStaleError()
	}
	if err != nil {
		return err
	}
	stale := false
	switch row.matchReason {
	case "externalTransactionId":
		external := importExternalKey(row.expense)
		stale = external == "" || importExternalKey(current) != external
	case "sameFields":
		stale = importExpenseSignature(current) != importExpenseSignature(row.expense)
	case "sameDateAndAmount":
		stale = current.Date != row.expense.Date || current.Amount != row.expense.Amount
	default:
		stale = true
	}
	if stale {
		return importPreviewStaleError()
	}
	return nil
}

func (s *MCPRepo) MCPCommitImport(ctx context.Context, importID int64, skipRows []int, key string) (MCPImportStatus, bool, error) {
	if importID <= 0 {
		return MCPImportStatus{}, false, &domain.ValidationError{Field: "importId", Message: "must be a positive integer"}
	}
	var normalized []int
	var total int
	if err := s.DB.QueryRowContext(ctx, `SELECT total FROM mcp_imports WHERE car_id = ? AND id = ? AND actor_id = ?`,
		s.scope.CarID, importID, importActor(s.scope)).Scan(&total); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return MCPImportStatus{}, false, ErrNotFound
		}
		return MCPImportStatus{}, false, err
	}
	var err error
	normalized, err = normalizeSkipRows(skipRows, total)
	if err != nil {
		return MCPImportStatus{}, false, err
	}
	_, created, err := s.mcpAction(ctx, key, importID, []any{importID, normalized}, func(tx *sql.Tx) (int64, error) {
		return importID, s.commitImportTx(ctx, tx, importID, normalized)
	})
	if err != nil {
		return MCPImportStatus{}, false, err
	}
	status, err := s.loadMCPImportStatus(ctx, s.DB, importID, false)
	return status, created, err
}

func (s *MCPRepo) commitImportTx(ctx context.Context, tx *sql.Tx, importID int64, skipRows []int) error {
	actor := importActor(s.scope)
	var status, expiresAt string
	err := tx.QueryRowContext(ctx, `SELECT status, expires_at FROM mcp_imports WHERE car_id = ? AND id = ? AND actor_id = ?`,
		s.scope.CarID, importID, actor).Scan(&status, &expiresAt)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	switch status {
	case "committed":
		return &domain.ValidationError{Field: "importId", Message: "import is already committed"}
	case "rolled_back":
		return &domain.ValidationError{Field: "importId", Message: "import is already rolled back"}
	case "preview":
	default:
		return &domain.ValidationError{Field: "importId", Message: "import cannot be committed"}
	}
	expires, err := time.Parse(time.RFC3339Nano, expiresAt)
	if err != nil {
		return err
	}
	if !time.Now().UTC().Before(expires) {
		return &domain.ValidationError{Field: "importId", Message: "preview expired; run preview_import_expenses again"}
	}

	rows, err := tx.QueryContext(ctx, `
		SELECT row_number, preview_status, match_expense_id, match_reason,
		       error_field, error_message, expense
		FROM mcp_import_rows WHERE car_id = ? AND import_id = ? ORDER BY row_number`, s.scope.CarID, importID)
	if err != nil {
		return err
	}
	var stored []importStoredRow
	for rows.Next() {
		var row importStoredRow
		var field, message string
		var blob []byte
		if err := rows.Scan(&row.row, &row.previewStatus, &row.matchID, &row.matchReason,
			&field, &message, &blob); err != nil {
			rows.Close()
			return err
		}
		if field != "" || message != "" {
			row.err = &MCPImportRowError{Field: field, Message: message}
		}
		row.expense, err = decodeImportExpense(blob)
		if err != nil {
			rows.Close()
			return err
		}
		stored = append(stored, row)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	skip := make(map[int]bool, len(skipRows))
	for _, row := range skipRows {
		skip[row] = true
	}
	var validExpenses []domain.Expense
	for _, row := range stored {
		if row.previewStatus != "invalid" {
			validExpenses = append(validExpenses, row.expense)
		}
	}
	existing, err := s.loadImportExisting(ctx, tx, s.scope.CarID, validExpenses)
	if err != nil {
		return err
	}
	var created, skipped, duplicate, failed int
	var createdKopecks domain.Kopecks
	committedAt := domain.Timestamp()
	type importCommitOutcome struct {
		status  string
		field   string
		message string
		id      *int64
		saved   *domain.Expense
	}
	ctx = withImportWebhooks(ctx)
	batch := expenseBatch{tx: tx, car: s.carCore}
	evaluate := func(e domain.Expense, rowKey string) (importCommitOutcome, error) {
		if err := domain.ValidateExpense(e); err != nil {
			rowErr := importRowError(err)
			return importCommitOutcome{status: "error", field: rowErr.Field, message: rowErr.Message}, nil
		}
		if len(e.Date) >= 7 && e.Date > domain.MaxClientToday() {
			return importCommitOutcome{status: "error", field: "date", message: "must not be a future date"}, nil
		}
		signature := importExpenseSignature(e)
		external := importExternalKey(e)
		if external != "" && existing.external[external] != 0 {
			return importCommitOutcome{status: "duplicate"}, nil
		}
		if existing.exact[signature] != 0 {
			return importCommitOutcome{status: "duplicate"}, nil
		}
		saved, inserted, err := batch.create(ctx, e, rowKey)
		if err != nil {
			var validation *domain.ValidationError
			if errors.As(err, &validation) {
				return importCommitOutcome{status: "error", field: validation.Field, message: validation.Message}, nil
			}
			return importCommitOutcome{}, err
		}
		if !inserted {
			return importCommitOutcome{status: "duplicate"}, nil
		}
		id := saved.ID
		return importCommitOutcome{status: "created", id: &id, saved: &saved}, nil
	}

	for _, row := range stored {
		outcome := importCommitOutcome{}
		var err error
		switch {
		case skip[row.row]:
			outcome.status = "skipped"
		case row.previewStatus == "invalid":
			outcome.status = "error"
			if row.err != nil {
				outcome.field, outcome.message = row.err.Field, row.err.Message
			} else {
				outcome.message = "invalid preview row"
			}
		case row.previewStatus == "duplicate" && row.matchID != 0:
			if err := s.validateImportDuplicateMatch(ctx, tx, row); err != nil {
				return err
			}
			outcome.status = "duplicate"
		default:
			outcome, err = evaluate(row.expense, fmt.Sprintf("mcp-import:%d:%d", importID, row.row))
			if err != nil {
				return err
			}
		}
		if outcome.status == "created" && outcome.saved != nil {
			created++
			if err := importAddAmount(&createdKopecks, importExpenseAmount(*outcome.saved)); err != nil {
				return err
			}
			saved := outcome.saved
			existing.exact[importExpenseSignature(row.expense)] = saved.ID
			existing.possible[saved.Date+"\x00"+strconv.FormatInt(int64(saved.Amount), 10)] = saved.ID
			if external := importExternalKey(row.expense); external != "" {
				existing.external[external] = saved.ID
			}
		}
		switch outcome.status {
		case "skipped":
			skipped++
		case "duplicate":
			duplicate++
		case "error":
			failed++
		}
		_, err = tx.ExecContext(ctx, `
			UPDATE mcp_import_rows SET commit_status = ?, error_field = ?, error_message = ?, expense_id = ?
			WHERE car_id = ? AND import_id = ? AND row_number = ?`,
			outcome.status, outcome.field, outcome.message, outcome.id, s.scope.CarID, importID, row.row)
		if err != nil {
			return err
		}
	}
	if err := batch.reconcile(ctx); err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE mcp_imports SET status = 'committed', committed_at = ?, created_count = ?, skipped_count = ?,
			duplicate_count = ?, error_count = ?, created_kopecks = ?
		WHERE car_id = ? AND id = ? AND actor_id = ? AND status = 'preview'`,
		committedAt, created, skipped, duplicate, failed, createdKopecks, s.scope.CarID, importID, actor)
	return err
}

func (s *MCPRepo) MCPRollbackImport(ctx context.Context, importID int64, key string) (MCPImportStatus, bool, error) {
	if importID <= 0 {
		return MCPImportStatus{}, false, &domain.ValidationError{Field: "importId", Message: "must be a positive integer"}
	}
	_, created, err := s.mcpAction(ctx, key, importID, []any{importID}, func(tx *sql.Tx) (int64, error) {
		return importID, s.rollbackImportTx(ctx, tx, importID)
	})
	if err != nil {
		return MCPImportStatus{}, false, err
	}
	status, err := s.loadMCPImportStatus(ctx, s.DB, importID, false)
	return status, created, err
}

func (s *MCPRepo) rollbackImportTx(ctx context.Context, tx *sql.Tx, importID int64) error {
	actor := importActor(s.scope)
	var status string
	err := tx.QueryRowContext(ctx, `SELECT status FROM mcp_imports WHERE car_id = ? AND id = ? AND actor_id = ?`,
		s.scope.CarID, importID, actor).Scan(&status)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	switch status {
	case "rolled_back":
		return &domain.ValidationError{Field: "importId", Message: "import is already rolled back"}
	case "committed":
	default:
		return &domain.ValidationError{Field: "importId", Message: "only a committed import can be rolled back"}
	}

	type createdRow struct {
		row       int
		expenseID sql.NullInt64
		stored    domain.Expense
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT row_number, expense_id, expense FROM mcp_import_rows
		WHERE car_id = ? AND import_id = ? AND commit_status = 'created' ORDER BY row_number`, s.scope.CarID, importID)
	if err != nil {
		return err
	}
	var createdRows []createdRow
	for rows.Next() {
		var row createdRow
		var blob []byte
		if err := rows.Scan(&row.row, &row.expenseID, &blob); err != nil {
			rows.Close()
			return err
		}
		row.stored, err = decodeImportExpense(blob)
		if err != nil {
			rows.Close()
			return err
		}
		createdRows = append(createdRows, row)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	rows.Close()

	var blocked []string
	for _, row := range createdRows {
		if !row.expenseID.Valid {
			blocked = append(blocked, fmt.Sprintf("%d (deleted)", row.row))
			continue
		}
		current, err := scanExpenseOne(ctx, tx,
			"SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, row.expenseID.Int64)
		if errors.Is(err, ErrNotFound) {
			blocked = append(blocked, fmt.Sprintf("%d (deleted)", row.row))
			continue
		}
		if err != nil {
			return err
		}
		if err := s.requireArchivableExpense(ctx, tx, row.expenseID.Int64); err != nil {
			var validation *domain.ValidationError
			switch {
			case errors.Is(err, ErrRecordForbidden):
				blocked = append(blocked, fmt.Sprintf("%d (belongs to another participant)", row.row))
			case errors.Is(err, errExpenseAttachments):
				blocked = append(blocked, fmt.Sprintf("%d (has attachments)", row.row))
			case errors.As(err, &validation):
				blocked = append(blocked, fmt.Sprintf("%d (linked)", row.row))
			default:
				return err
			}
			continue
		}
		if importExpenseSignature(current) != importExpenseSignature(row.stored) {
			blocked = append(blocked, fmt.Sprintf("%d (changed)", row.row))
			continue
		}
	}
	if len(blocked) != 0 {
		return &domain.ValidationError{Field: "importId", Message: "cannot roll back import rows " + strings.Join(blocked, ", ") + ": revert edits or detach links and attachments first"}
	}
	ctx = withImportWebhooks(ctx)
	for _, row := range createdRows {
		if err := s.archiveRecordTx(ctx, tx, RecordTypeExpense, row.expenseID.Int64); err != nil {
			return err
		}
	}
	if len(createdRows) != 0 {
		if err := reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
			return err
		}
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE mcp_import_rows SET commit_status = 'rolled_back', expense_id = NULL
		WHERE car_id = ? AND import_id = ? AND commit_status = 'created'`, s.scope.CarID, importID)
	if err != nil {
		return err
	}
	_, err = tx.ExecContext(ctx, `
		UPDATE mcp_imports SET status = 'rolled_back', rolled_back_at = ?
		WHERE car_id = ? AND id = ? AND actor_id = ? AND status = 'committed'`,
		domain.Timestamp(), s.scope.CarID, importID, actor)
	return err
}
