package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"

	"checkin/server/internal/domain"
)

// CreateReceiptExpenses keeps one idempotency key for the whole receipt. Deleting
// an individual expense must not allow a retry to re-create it or its siblings.
func (s *ExpenseRepo) CreateReceiptExpenses(ctx context.Context, key string, digest [sha256.Size]byte, expenses []domain.Expense) ([]domain.Expense, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, err
	}
	defer tx.Rollback()
	if err := s.requireActiveCarTx(ctx, tx); err != nil {
		return nil, false, err
	}
	if err := s.checkCurrency(ctx, tx, "RUB"); err != nil {
		return nil, false, err
	}

	carID := s.scope.CarID
	var matches bool
	var rawIDs string
	err = tx.QueryRowContext(ctx, `
		SELECT request_digest = ?, expense_ids FROM receipt_expense_batches
		WHERE car_id = ? AND request_key = ?`, digest[:], carID, key).Scan(&matches, &rawIDs)
	if err == nil {
		if !matches {
			return nil, false, ErrIdempotencyConflict
		}
		items, err := receiptExpenses(ctx, tx, s.isPG(), carID, rawIDs, len(expenses))
		return items, false, err
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return nil, false, err
	}

	var claimed bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM expenses WHERE car_id = ?1 AND idempotency_key = ?2
		UNION ALL SELECT 1 FROM bank_imports WHERE car_id = ?1 AND request_key = ?2
	)`, carID, key).Scan(&claimed)
	if err != nil {
		return nil, false, err
	}
	if claimed {
		return nil, false, ErrIdempotencyConflict
	}

	ids := make([]int64, len(expenses))
	items := make([]domain.Expense, len(expenses))
	ctx = withImportWebhooks(WithRetentionFlow(ctx, key))
	batch := expenseBatch{tx: tx, car: s.carCore}
	for i, expense := range expenses {
		saved, _, err := batch.create(ctx, expense, "")
		if err != nil {
			return nil, false, err
		}
		ids[i], items[i] = saved.ID, saved
	}
	if err := batch.reconcile(ctx); err != nil {
		return nil, false, err
	}
	data, err := json.Marshal(ids)
	if err != nil {
		return nil, false, err
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO receipt_expense_batches(car_id, request_key, request_digest, expense_ids)
		VALUES (?, ?, ?, ?)`, carID, key, digest[:], string(data))
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, err
	}
	return items, true, nil
}

func receiptExpenses(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, rawIDs string, count int) ([]domain.Expense, error) {
	fromClause := `json_each(?) ids`
	if pg {
		fromClause = `(SELECT elem::bigint AS value, ord - 1 AS key FROM jsonb_array_elements_text((?)::jsonb) WITH ORDINALITY AS items(elem, ord)) ids`
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT `+expenseSelectCols(pg)+`
		FROM `+fromClause+` JOIN expenses e ON e.id = ids.value
		WHERE e.car_id = ? ORDER BY ids.key`, rawIDs, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := make([]domain.Expense, 0, count)
	for rows.Next() {
		e, err := scanExpenseWithCount(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, e)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(items) != count {
		return nil, ErrIdempotencyConflict
	}
	return items, nil
}
