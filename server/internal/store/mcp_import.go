package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"slices"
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

type mcpImportMatchIndex struct {
	exact    map[string]int64
	external map[string]int64
	possible map[string]int64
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

type importExpenseSnapshot struct {
	domain.Expense
	Volume *int64 `json:"litersMl"`
}

func encodeImportExpense(e domain.Expense) ([]byte, error) {
	// Existing snapshots predate explicit currency and represent rubles.
	if e.LedgerCurrency == "RUB" {
		e.LedgerCurrency = ""
	}
	e.ID, e.AttachmentCount, e.CreatedBy, e.CreatedAt, e.UpdatedAt = 0, 0, nil, "", ""
	if len(e.LineItems) == 0 {
		e.LineItems = nil
	}
	if len(e.Links) == 0 {
		e.Links = nil
	}
	return json.Marshal(importExpenseSnapshot{e, e.LitersML})
}

func decodeImportExpense(data []byte) (domain.Expense, error) {
	var snapshot importExpenseSnapshot
	err := json.Unmarshal(data, &snapshot)
	snapshot.LitersML = snapshot.Volume
	return snapshot.Expense, err
}

func importExpenseSignature(e domain.Expense) string {
	data, _ := encodeImportExpense(e)
	return string(data)
}

func importExternalKey(e domain.Expense) string {
	if e.ExternalTransactionID != nil {
		if id := strings.TrimSpace(*e.ExternalTransactionID); id != "" {
			return string(e.Source) + "\x00" + id
		}
	}
	return ""
}

func importExpenseAmount(e domain.Expense) domain.Kopecks {
	if e.RefundOfExpenseID != nil {
		return -e.Amount
	}
	return e.Amount
}

func importAddAmount(total *domain.Kopecks, amount domain.Kopecks) error {
	current, value := int64(*total), int64(amount)
	if (value > 0 && current > math.MaxInt64-value) ||
		(value < 0 && current < math.MinInt64-value) {
		return &domain.ValidationError{Field: "amountKopecks", Message: "Сумма расходов в импорте превышает допустимый предел."}
	}
	*total = domain.Kopecks(current + value)
	return nil
}

type importRefundState struct {
	original domain.Kopecks
	existing domain.Kopecks
}

func loadImportRefundState(ctx context.Context, tx *sql.Tx, carID domain.CarID, id int64) (importRefundState, error) {
	var state importRefundState
	err := tx.QueryRowContext(ctx, `SELECT amount_kopecks FROM expenses WHERE car_id = ? AND id = ?`, carID, id).Scan(&state.original)
	if errors.Is(err, sql.ErrNoRows) {
		return state, &domain.ValidationError{Field: "refundOfExpenseId", Message: "Исходный расход не найден."}
	}
	if err != nil {
		return state, err
	}
	err = tx.QueryRowContext(ctx, `
		SELECT COALESCE(SUM(amount_kopecks), 0) FROM expenses
		WHERE car_id = ? AND refund_of_expense_id = ?`, carID, id).Scan(&state.existing)
	return state, err
}

func importAddRefund(current, amount, original, existing domain.Kopecks) (domain.Kopecks, bool) {
	if amount <= 0 || original <= 0 || existing < 0 || existing > original {
		return 0, false
	}
	remaining := original - existing
	if current < 0 || current > remaining || amount > remaining-current {
		return 0, false
	}
	return current + amount, true
}

func importPreviewStaleError() error {
	return &domain.ValidationError{Field: "importId", Message: "preview is stale; run preview_import_expenses again"}
}

func (row *MCPImportRow) setDetails(e domain.Expense) {
	row.Date, row.DatePrecision, row.Category, row.Subcategory, row.AmountKopecks = e.Date, e.DatePrecision, e.Category, e.Subcategory, e.Amount
	row.LitersML, row.OdometerKm = e.LitersML, e.OdometerKm
	if row.Error == nil {
		row.IsFullTank = new(e.IsFullTank)
	}
	row.Comment, row.Source = e.Comment, e.Source
	row.LineItems, row.RefundOfExpenseID, row.RefundReason, row.IsRefund, row.Links = e.LineItems, e.RefundOfExpenseID, e.RefundReason, e.IsRefund, e.Links
	if e.ExternalTransactionID != nil {
		row.ExternalTransactionID = *e.ExternalTransactionID
	}
	row.TankStatus = string(e.TankStatus)
}

func importRowView(c mcpImportCandidate) MCPImportRow {
	row := MCPImportRow{
		Row: c.row, Status: c.preview, MatchRow: c.matchRow, MatchExpenseID: c.matchID,
		MatchReason: c.matchReason, Error: c.err,
	}
	if c.err != nil {
		return row
	}
	row.setDetails(c.expense)
	return row
}

type importDateAmount struct {
	date   string
	amount domain.Kopecks
}

type importExternalID struct {
	source domain.EntrySource
	value  string
}

const importLookupChunk = 400 // Two parameters per input plus the car ID.

// Match strings.TrimSpace for external IDs written before input normalization.
// Use the same Unicode whitespace cutset as strings.TrimSpace.
const importTrimmedExternalID = "TRIM(e.external_transaction_id, '\t\n\v\f\r \u0085\u00a0\u1680" +
	"\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000')"

func (s *MCPRepo) loadImportExisting(ctx context.Context, tx *sql.Tx, carID domain.CarID, expenses []domain.Expense) (mcpImportMatchIndex, error) {
	index := mcpImportMatchIndex{
		exact: make(map[string]int64), external: make(map[string]int64), possible: make(map[string]int64),
	}
	signatures := make(map[string]bool, len(expenses))
	dateSeen := make(map[importDateAmount]bool, len(expenses))
	externalSeen := make(map[importExternalID]bool, len(expenses))
	var dates []importDateAmount
	var external []importExternalID
	for _, expense := range expenses {
		signatures[importExpenseSignature(expense)] = true
		pair := importDateAmount{expense.Date, expense.Amount}
		if !dateSeen[pair] {
			dates = append(dates, pair)
			dateSeen[pair] = true
		}
		if importExternalKey(expense) != "" {
			id := importExternalID{expense.Source, strings.TrimSpace(*expense.ExternalTransactionID)}
			if !externalSeen[id] {
				external = append(external, id)
				externalSeen[id] = true
			}
		}
	}
	for chunk := range slices.Chunk(dates, importLookupChunk) {
		args := []any{carID}
		for _, pair := range chunk {
			args = append(args, pair.date, pair.amount)
		}
		if err := index.loadDateMatches(ctx, tx, s.isPG(), args, len(chunk), signatures); err != nil {
			return index, err
		}
	}
	for chunk := range slices.Chunk(external, importLookupChunk) {
		args := []any{carID}
		for _, id := range chunk {
			args = append(args, id.source, id.value)
		}
		if err := index.loadExternalMatches(ctx, tx, args, len(chunk)); err != nil {
			return index, err
		}
	}
	return index, nil
}

func importLookupValues(n int, pair string) string {
	return strings.Repeat(pair+",", n-1) + pair
}

func importDateMatchQuery(pg bool, count int) string {
	return `
		WITH car(id) AS (VALUES (CAST(?1 AS BIGINT))), input(date, amount) AS (VALUES ` + importLookupValues(count, "(?,CAST(? AS BIGINT))") + `)
		SELECT ` + expenseSigCols(pg) + `
		FROM car CROSS JOIN input CROSS JOIN expenses e
		WHERE e.car_id = car.id AND e.entry_date = input.date AND e.amount_kopecks = input.amount`
}

func (index *mcpImportMatchIndex) loadDateMatches(ctx context.Context, tx *sql.Tx, pg bool, args []any, count int, signatures map[string]bool) error {
	rows, err := tx.QueryContext(ctx, importDateMatchQuery(pg, count), args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		e, err := scanExpenseRow(rows, false, false)
		if err != nil {
			return err
		}
		// The previous ascending date/id scan kept the highest ID per match.
		key := e.Date + "\x00" + strconv.FormatInt(int64(e.Amount), 10)
		index.possible[key] = max(index.possible[key], e.ID)
		signature := importExpenseSignature(e)
		if signatures[signature] {
			index.exact[signature] = max(index.exact[signature], e.ID)
		}
	}
	return rows.Err()
}

func importExternalMatchQuery(count int) string {
	return `
		WITH car(id) AS (VALUES (CAST(?1 AS BIGINT))), input(source, external_id) AS (VALUES ` + importLookupValues(count, "(?,?)") + `)
		SELECT e.id, e.entry_date, i.source, i.external_id
		FROM car CROSS JOIN input i CROSS JOIN expenses e
		WHERE e.car_id = car.id AND e.source = i.source AND e.external_transaction_id = i.external_id
		  AND e.external_transaction_id IS NOT NULL AND e.external_transaction_id <> ''
		UNION ALL
		SELECT e.id, e.entry_date, i.source, i.external_id
		FROM car CROSS JOIN input i CROSS JOIN expenses e
		WHERE e.car_id = car.id AND e.source = i.source AND ` + importTrimmedExternalID + ` = i.external_id
		  AND e.external_transaction_id <> ` + importTrimmedExternalID
}

func (index *mcpImportMatchIndex) loadExternalMatches(ctx context.Context, tx *sql.Tx, args []any, count int) error {
	rows, err := tx.QueryContext(ctx, importExternalMatchQuery(count), args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	dates := make(map[string]string, count)
	for rows.Next() {
		var id int64
		var date, source, external string
		if err := rows.Scan(&id, &date, &source, &external); err != nil {
			return err
		}
		key := source + "\x00" + external
		// The old external-ID scan walked the date index in descending
		// date/id order and kept the last normalized match.
		if prior, ok := dates[key]; !ok || date < prior || (date == prior && id < index.external[key]) {
			dates[key] = date
			index.external[key] = id
		}
	}
	return rows.Err()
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

type importStoredRow struct {
	row           int
	previewStatus string
	matchID       int64
	matchReason   string
	expense       domain.Expense
	err           *MCPImportRowError
}

func (s *MCPRepo) validateImportDuplicateMatch(ctx context.Context, tx *sql.Tx, row importStoredRow) error {
	current, err := scanExpenseWithCount(tx.QueryRowContext(ctx,
		"SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, row.matchID))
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
		current, err := scanExpenseWithCount(tx.QueryRowContext(ctx,
			"SELECT "+expenseSelectCols(s.isPG())+" FROM expenses e WHERE e.car_id = ? AND e.id = ?", s.scope.CarID, row.expenseID.Int64))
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
