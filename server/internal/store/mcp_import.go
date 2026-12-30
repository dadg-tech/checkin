package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

const MaxMCPImportRows = 500

const mcpImportPreviewTTL = 30 * time.Minute

type MCPImportRowError struct {
	Field   string `json:"field,omitempty"`
	Message string `json:"message"`
}

type MCPImportInputRow struct {
	Expense domain.Expense
	Error   *MCPImportRowError
}

type MCPImportRow struct {
	Row                   int                      `json:"row"`
	Status                string                   `json:"status"`
	Date                  string                   `json:"date,omitempty"`
	DatePrecision         domain.DatePrecision     `json:"datePrecision,omitempty"`
	Category              domain.Category          `json:"category,omitempty"`
	Subcategory           string                   `json:"subcategory,omitempty"`
	AmountKopecks         domain.Kopecks           `json:"amountKopecks,omitempty"`
	LitersML              *int64                   `json:"litersMl,omitempty"`
	IsFullTank            *bool                    `json:"isFullTank,omitempty"`
	TankStatus            string                   `json:"tankStatus,omitempty"`
	OdometerKm            *int64                   `json:"odometerKm,omitempty"`
	Comment               string                   `json:"comment,omitempty"`
	Source                domain.EntrySource       `json:"source,omitempty"`
	ExternalTransactionID string                   `json:"externalTransactionId,omitempty"`
	LineItems             []domain.ExpenseLineItem `json:"lineItems,omitempty"`
	RefundOfExpenseID     *int64                   `json:"refundOfExpenseId,omitempty"`
	RefundReason          string                   `json:"refundReason,omitempty"`
	IsRefund              bool                     `json:"isRefund,omitempty"`
	Links                 []domain.ExpenseLink     `json:"links,omitempty"`
	MatchRow              int                      `json:"matchRow,omitempty"`
	MatchExpenseID        int64                    `json:"matchExpenseId,omitempty"`
	MatchReason           string                   `json:"matchReason,omitempty"`
	ExpenseID             *int64                   `json:"expenseId,omitempty"`
	Error                 *MCPImportRowError       `json:"error,omitempty"`
}

type MCPImportStatus struct {
	ImportID        int64          `json:"importId"`
	CarID           domain.CarID   `json:"carId"`
	Status          string         `json:"status"`
	CreatedAt       string         `json:"createdAt"`
	ExpiresAt       string         `json:"expiresAt"`
	CommittedAt     *string        `json:"committedAt,omitempty"`
	RolledBackAt    *string        `json:"rolledBackAt,omitempty"`
	Total           int            `json:"total"`
	Ready           int            `json:"ready"`
	Possible        int            `json:"possible"`
	Duplicates      int            `json:"duplicates"`
	Invalid         int            `json:"invalid"`
	ReadyKopecks    domain.Kopecks `json:"readyKopecks"`
	PossibleKopecks domain.Kopecks `json:"possibleKopecks"`
	TotalKopecks    domain.Kopecks `json:"totalKopecks"`
	Created         int            `json:"created"`
	Skipped         int            `json:"skipped"`
	Duplicate       int            `json:"duplicate"`
	Error           int            `json:"error"`
	CreatedKopecks  domain.Kopecks `json:"createdKopecks"`
	RolledBack      int            `json:"rolledBack"`
	Rows            []MCPImportRow `json:"rows"`
}

type mcpImportCandidate struct {
	row         int
	preview     string
	matchRow    int
	matchID     int64
	matchReason string
	expense     domain.Expense
	err         *MCPImportRowError
}

func importActor(scope domain.CarScope) domain.UserID {
	if scope.ActorID != 0 {
		return scope.ActorID
	}
	return scope.UserID
}

func importRowError(err error) *MCPImportRowError {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		return &MCPImportRowError{Field: validation.Field, Message: validation.Message}
	}
	if err == nil {
		return nil
	}
	return &MCPImportRowError{Message: err.Error()}
}

func (s *MCPRepo) MCPPreviewImport(ctx context.Context, rows []MCPImportInputRow) (MCPImportStatus, error) {
	var result MCPImportStatus
	if len(rows) == 0 || len(rows) > MaxMCPImportRows {
		return result, &domain.ValidationError{Field: "rows", Message: fmt.Sprintf("Укажите от 1 до %d расходов.", MaxMCPImportRows)}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return result, err
	}
	carID, actor := s.scope.CarID, importActor(s.scope)
	if actor == 0 {
		return result, &domain.ValidationError{Field: "actor", Message: "Не удалось определить пользователя импорта."}
	}

	candidates := make([]mcpImportCandidate, 0, len(rows))
	var validExpenses []domain.Expense
	for i, input := range rows {
		c := mcpImportCandidate{row: i + 1, expense: input.Expense, err: input.Error}
		if c.err == nil {
			if err := domain.PrepareExpense(&c.expense); err != nil {
				c.err = importRowError(err)
			} else if len(c.expense.Date) >= 7 && c.expense.Date > domain.MaxClientToday() {
				c.err = &MCPImportRowError{Field: "date", Message: "must not be a future date"}
			}
		}
		if c.err != nil {
			c.preview = "invalid"
		} else {
			validExpenses = append(validExpenses, c.expense)
		}
		candidates = append(candidates, c)
	}
	existing, err := s.loadImportExisting(ctx, tx, carID, validExpenses)
	if err != nil {
		return result, err
	}

	rowExact := make(map[string]int)
	rowExternal := make(map[string]int)
	rowPossible := make(map[string]int)
	refundStates := make(map[int64]importRefundState)
	pendingRefunds := make(map[int64]domain.Kopecks)
	var digestInput []string
	now := time.Now().UTC()
	createdAt := now.Format(time.RFC3339Nano)
	expiresAt := now.Add(mcpImportPreviewTTL).Format(time.RFC3339Nano)

	preview := MCPImportStatus{
		CarID: carID, Status: "preview", CreatedAt: createdAt, ExpiresAt: expiresAt,
		Total: len(candidates), Rows: make([]MCPImportRow, 0, len(candidates)),
	}
	for i := range candidates {
		c := &candidates[i]
		if c.err != nil {
			preview.Invalid++
			preview.Rows = append(preview.Rows, importRowView(*c))
			digestInput = append(digestInput, fmt.Sprintf("%d:invalid:%s:%s", c.row, c.err.Field, c.err.Message))
			continue
		}
		e := c.expense
		signature := importExpenseSignature(e)
		external := importExternalKey(e)
		possibleKey := e.Date + "\x00" + strconv.FormatInt(int64(e.Amount), 10)
		switch {
		case external != "" && existing.external[external] != 0:
			c.preview, c.matchID, c.matchReason = "duplicate", existing.external[external], "externalTransactionId"
		case external != "" && rowExternal[external] != 0:
			c.preview, c.matchRow, c.matchReason = "duplicate", rowExternal[external], "externalTransactionId"
		case existing.exact[signature] != 0:
			c.preview, c.matchID, c.matchReason = "duplicate", existing.exact[signature], "sameFields"
		case rowExact[signature] != 0:
			c.preview, c.matchRow, c.matchReason = "duplicate", rowExact[signature], "sameFields"
		case existing.possible[possibleKey] != 0:
			c.preview, c.matchID, c.matchReason = "possible", existing.possible[possibleKey], "sameDateAndAmount"
		case rowPossible[possibleKey] != 0:
			c.preview, c.matchRow, c.matchReason = "possible", rowPossible[possibleKey], "sameDateAndAmount"
		default:
			c.preview = "ready"
		}
		if c.preview != "duplicate" {
			if err := s.validateExpenseRefs(ctx, tx, &c.expense); err != nil {
				var validation *domain.ValidationError
				if !errors.As(err, &validation) {
					return result, err
				}
				c.err = &MCPImportRowError{Field: validation.Field, Message: validation.Message}
				c.preview = "invalid"
			}
		}
		if c.preview != "duplicate" && c.preview != "invalid" && c.expense.RefundOfExpenseID != nil {
			target := *c.expense.RefundOfExpenseID
			state, ok := refundStates[target]
			if !ok {
				var err error
				state, err = loadImportRefundState(ctx, tx, carID, target)
				if err != nil {
					var validation *domain.ValidationError
					if !errors.As(err, &validation) {
						return result, err
					}
					c.err = &MCPImportRowError{Field: validation.Field, Message: validation.Message}
					c.preview = "invalid"
				} else {
					refundStates[target] = state
				}
			}
			if c.preview != "invalid" {
				next, ok := importAddRefund(pendingRefunds[target], c.expense.Amount, state.original, state.existing)
				if !ok {
					c.err = &MCPImportRowError{Field: "amountKopecks", Message: "Сумма возвратов превышает сумму исходного расхода."}
					c.preview = "invalid"
				} else {
					pendingRefunds[target] = next
				}
			}
		}
		if c.preview == "invalid" {
			c.matchRow, c.matchID, c.matchReason = 0, 0, ""
			preview.Invalid++
			preview.Rows = append(preview.Rows, importRowView(*c))
			digestInput = append(digestInput, fmt.Sprintf("%d:invalid:%s:%s", c.row, c.err.Field, c.err.Message))
			continue
		}
		if c.preview != "duplicate" {
			if _, ok := rowExact[signature]; !ok {
				rowExact[signature] = c.row
			}
			if external != "" {
				if _, ok := rowExternal[external]; !ok {
					rowExternal[external] = c.row
				}
			}
			if _, ok := rowPossible[possibleKey]; !ok {
				rowPossible[possibleKey] = c.row
			}
		}
		delta := importExpenseAmount(c.expense)
		switch c.preview {
		case "duplicate":
			preview.Duplicates++
		case "possible":
			preview.Possible++
			if err := importAddAmount(&preview.PossibleKopecks, delta); err != nil {
				return result, err
			}
			if err := importAddAmount(&preview.TotalKopecks, delta); err != nil {
				return result, err
			}
		case "ready":
			preview.Ready++
			if err := importAddAmount(&preview.ReadyKopecks, delta); err != nil {
				return result, err
			}
			if err := importAddAmount(&preview.TotalKopecks, delta); err != nil {
				return result, err
			}
		}
		preview.Rows = append(preview.Rows, importRowView(*c))
		digestInput = append(digestInput, fmt.Sprintf("%d:%s:%s", c.row, c.preview, signature))
	}

	digest := sha256.Sum256([]byte(strings.Join(digestInput, "\n")))
	err = tx.QueryRowContext(ctx, `
		INSERT INTO mcp_imports(car_id, actor_id, status, created_at, expires_at, request_digest,
			total, ready, possible, duplicates, invalid, ready_kopecks, possible_kopecks, total_kopecks)
		VALUES (?, ?, 'preview', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
		RETURNING id`,
		carID, actor, createdAt, expiresAt, digest[:], preview.Total, preview.Ready, preview.Possible,
		preview.Duplicates, preview.Invalid, preview.ReadyKopecks, preview.PossibleKopecks, preview.TotalKopecks,
	).Scan(&preview.ImportID)
	if err != nil {
		return MCPImportStatus{}, err
	}
	for _, c := range candidates {
		blob, err := encodeImportExpense(c.expense)
		if err != nil {
			return MCPImportStatus{}, err
		}
		var field, message string
		if c.err != nil {
			field, message = c.err.Field, c.err.Message
		}
		_, err = tx.ExecContext(ctx, `
			INSERT INTO mcp_import_rows(car_id, import_id, row_number, preview_status, match_row, match_expense_id,
				match_reason, error_field, error_message, expense)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			carID, preview.ImportID, c.row, c.preview, c.matchRow, c.matchID, c.matchReason, field, message, blob)
		if err != nil {
			return MCPImportStatus{}, err
		}
	}
	if err := tx.Commit(); err != nil {
		return MCPImportStatus{}, err
	}
	return preview, nil
}

func (s *MCPRepo) MCPImportStatus(ctx context.Context, importID int64) (MCPImportStatus, error) {
	if importID <= 0 {
		return MCPImportStatus{}, &domain.ValidationError{Field: "importId", Message: "must be a positive integer"}
	}
	return s.loadMCPImportStatus(ctx, s.DB, importID, true)
}

type importQuerier interface {
	QueryRowContext(context.Context, string, ...any) *sql.Row
	QueryContext(context.Context, string, ...any) (*sql.Rows, error)
}

func (s *MCPRepo) loadMCPImportStatus(ctx context.Context, db importQuerier, importID int64, deriveExpiry bool) (MCPImportStatus, error) {
	var result MCPImportStatus
	actor := importActor(s.scope)
	var rolledBackAt sql.NullString
	err := db.QueryRowContext(ctx, `
		SELECT id, car_id, status, created_at, expires_at, committed_at, rolled_back_at,
		       total, ready, possible, duplicates, invalid, ready_kopecks, possible_kopecks, total_kopecks,
		       created_count, skipped_count, duplicate_count, error_count, created_kopecks
		FROM mcp_imports WHERE car_id = ? AND id = ? AND actor_id = ?`, s.scope.CarID, importID, actor).
		Scan(&result.ImportID, &result.CarID, &result.Status, &result.CreatedAt, &result.ExpiresAt,
			&result.CommittedAt, &rolledBackAt, &result.Total, &result.Ready, &result.Possible,
			&result.Duplicates, &result.Invalid, &result.ReadyKopecks, &result.PossibleKopecks, &result.TotalKopecks,
			&result.Created, &result.Skipped, &result.Duplicate, &result.Error, &result.CreatedKopecks)
	if errors.Is(err, sql.ErrNoRows) {
		return result, ErrNotFound
	}
	if err != nil {
		return result, err
	}
	if rolledBackAt.Valid {
		result.RolledBackAt = &rolledBackAt.String
	}
	if deriveExpiry && result.Status == "preview" {
		if expires, err := time.Parse(time.RFC3339Nano, result.ExpiresAt); err == nil && !time.Now().UTC().Before(expires) {
			result.Status = "expired"
		}
	}
	rows, err := db.QueryContext(ctx, `
		SELECT row_number, preview_status, commit_status, match_row, match_expense_id, match_reason,
		       error_field, error_message, expense, expense_id
		FROM mcp_import_rows WHERE car_id = ? AND import_id = ? ORDER BY row_number`, s.scope.CarID, importID)
	if err != nil {
		return result, err
	}
	defer rows.Close()
	result.Rows = make([]MCPImportRow, 0)
	for rows.Next() {
		var row MCPImportRow
		var previewStatus string
		var commitStatus sql.NullString
		var matchRow, matchID int64
		var reason, errorField, errorMessage string
		var blob []byte
		var expenseID sql.NullInt64
		if err := rows.Scan(&row.Row, &previewStatus, &commitStatus, &matchRow, &matchID, &reason,
			&errorField, &errorMessage, &blob, &expenseID); err != nil {
			return result, err
		}
		row.Status = previewStatus
		if commitStatus.Valid {
			row.Status = commitStatus.String
			if commitStatus.String == "rolled_back" {
				result.RolledBack++
			}
		}
		row.MatchRow, row.MatchExpenseID, row.MatchReason = int(matchRow), matchID, reason
		if errorField != "" || errorMessage != "" {
			row.Error = &MCPImportRowError{Field: errorField, Message: errorMessage}
		}
		if expenseID.Valid {
			row.ExpenseID = new(expenseID.Int64)
		}
		e, err := decodeImportExpense(blob)
		if err != nil {
			return result, err
		}
		if e.Date != "" || e.Amount != 0 {
			row.setDetails(e)
		}
		result.Rows = append(result.Rows, row)
	}
	return result, rows.Err()
}
