package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
)

type mcpImportMatchIndex struct {
	exact    map[string]int64
	external map[string]int64
	possible map[string]int64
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
	rows, err := scanAll[expenseRow](ctx, tx, importDateMatchQuery(pg, count), args...)
	if err != nil {
		return err
	}
	for i := range rows {
		e, err := rows[i].toDomain()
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
	return nil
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
