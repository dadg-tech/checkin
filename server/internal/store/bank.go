package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

// bankReceipt uses the expense alias e in the history and link queries.
const bankReceipt = `(e.source IN ('qr', 'photo') OR EXISTS (
	SELECT 1 FROM attachments a WHERE a.car_id = e.car_id AND a.expense_id = e.id AND a.deleted_at IS NULL
) OR EXISTS (
	SELECT 1 FROM inbound_email_drafts d WHERE d.car_id = e.car_id AND d.expense_id = e.id
	AND d.status = 'saved' AND d.source_label <> '` + BankNoticeSourceLabel + `'
))`

func lastBankBatch(ctx context.Context, db rowQuerier, carID domain.CarID) (*domain.BankBatch, error) {
	var batch domain.BankBatch
	err := db.QueryRowContext(ctx, `
		SELECT i.id, i.created_at, i.imported, i.linked, COALESCE(m.month, '')
		FROM bank_imports i LEFT JOIN bank_months m ON m.batch_id = i.id AND m.car_id = i.car_id
		WHERE i.car_id = ? AND i.undone = 0 AND (i.imported + i.linked > 0 OR m.month IS NOT NULL)
		ORDER BY i.id DESC LIMIT 1`, carID).
		Scan(&batch.ID, &batch.CreatedAt, &batch.Imported, &batch.Linked, &batch.ReconciledMonth)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	return &batch, err
}

// Rules belong to their operations. Undoing a later import restores the previous choice.
func bankRules(ctx context.Context, db rowsQuerier, pg bool, carID domain.CarID) (map[string]domain.Category, error) {
	order := "rowid"
	if pg {
		order = "operation_date, operation_time, fingerprint"
	}
	rows, err := db.QueryContext(ctx, `
		SELECT merchant, rule_category FROM bank_operations
		WHERE car_id = ? AND rule_category IS NOT NULL ORDER BY batch_id, `+order, carID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	rules := make(map[string]domain.Category)
	names := make(map[string]string)
	for rows.Next() {
		var merchant string
		var category domain.Category
		if err := rows.Scan(&merchant, &category); err != nil {
			return nil, err
		}
		key := domain.BankMerchantKey(merchant)
		delete(rules, names[key])
		names[key] = merchant
		rules[merchant] = category
	}
	return rules, rows.Err()
}

func (s *ExpenseRepo) BankRules(ctx context.Context) (map[string]domain.Category, error) {
	history, err := s.BankHistory(ctx, "", "")
	return history.Rules, err
}

func (s *ExpenseRepo) BankHistory(ctx context.Context, from, to string) (domain.BankHistory, error) {
	history := domain.BankHistory{Entries: []domain.BankEntry{}}
	if from != "" || to != "" {
		if err := domain.ValidateDate("from", from); err != nil {
			return history, err
		}
		if err := domain.ValidateDate("to", to); err != nil {
			return history, err
		}
		if to < from {
			return history, &domain.ValidationError{Field: "to", Message: "Дата окончания раньше даты начала."}
		}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return history, err
	}
	defer tx.Rollback()
	// Reading is open to every member. The lock keeps the batch, rules and
	// month revisions from one point in time.
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return history, err
	}
	if err := s.requireCarTx(ctx, tx, true); err != nil {
		return history, err
	}
	carID := s.scope.CarID
	history.Last, err = lastBankBatch(ctx, tx, carID)
	if err != nil {
		return history, err
	}
	history.Rules, err = bankRules(ctx, tx, s.isPG(), carID)
	if err != nil || from == "" {
		return history, err
	}

	history.MonthRevisions, err = bankMonthRevisions(ctx, tx, carID, from[:7], to[:7])
	if err != nil {
		return history, err
	}

	// Include the original operation when the user moved an expense to another month.
	const limit = 10000
	rows, err := tx.QueryContext(ctx, `
		SELECT e.id, e.entry_date, e.amount_kopecks, e.category, e.comment,
		       COALESCE(b.fingerprint, ''), COALESCE(b.bank, ''), COALESCE(b.operation_time, ''), COALESCE(b.merchant, ''), `+bankReceipt+`
		FROM expenses e LEFT JOIN bank_operations b ON b.car_id = e.car_id AND b.expense_id = e.id
		WHERE e.car_id = ?1 AND (e.entry_date BETWEEN ?2 AND ?3 OR b.operation_date BETWEEN ?2 AND ?3)
		ORDER BY e.entry_date, e.id, b.batch_id LIMIT ?4`, carID, from, to, limit+1)
	if err != nil {
		return history, err
	}
	defer rows.Close()
	for rows.Next() {
		if len(history.Entries) == limit {
			return domain.BankHistory{}, &domain.ValidationError{Field: "from", Message: "Слишком много расходов. Выберите более короткий период."}
		}
		var e domain.BankEntry
		if err := rows.Scan(&e.ExpenseID, &e.Date, &e.AmountKopecks, &e.Category, &e.Comment,
			&e.Fingerprint, &e.Bank, &e.Time, &e.Merchant, &e.Receipt); err != nil {
			return history, err
		}
		history.Entries = append(history.Entries, e)
	}
	return history, rows.Err()
}

func bankMonthRevisions(ctx context.Context, tx *sql.Tx, carID domain.CarID, from, to string) (map[string]int64, error) {
	rows, err := tx.QueryContext(ctx, `
		SELECT month, revision FROM bank_months WHERE car_id = ? AND month BETWEEN ? AND ?`, carID, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	revisions := make(map[string]int64)
	for rows.Next() {
		var month string
		var revision int64
		if err := rows.Scan(&month, &revision); err != nil {
			return nil, err
		}
		revisions[month] = revision
	}
	return revisions, rows.Err()
}

func (s *ExpenseRepo) ImportBank(ctx context.Context, key string, items []domain.BankItem) (domain.BankResult, error) {
	return s.ImportBankStatement(ctx, key, items, nil)
}

func (s *ExpenseRepo) ImportBankStatement(ctx context.Context, key string, items []domain.BankItem, review *domain.BankReconciliation) (domain.BankResult, error) {
	var result domain.BankResult
	if key == "" || key != strings.TrimSpace(key) {
		return result, &domain.ValidationError{Field: "Idempotency-Key", Message: "Некорректный ключ импорта."}
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		return result, err
	}
	if (len(items) == 0 && review == nil) || len(items) > domain.MaxBankItems {
		return result, &domain.ValidationError{Field: "items", Message: "Выберите от 1 до 500 покупок."}
	}
	for _, item := range items {
		if err := domain.ValidateBankItem(item); err != nil {
			return result, err
		}
	}
	// Legacy imports hashed just the items. Preserve replay for those keys.
	var payload any = items
	if review != nil {
		if err := review.Validate(items); err != nil {
			return result, err
		}
		payload = struct {
			Items  []domain.BankItem
			Review domain.BankReconciliation
		}{items, *review}
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return result, err
	}
	digest := sha256.Sum256(data)
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return result, err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return result, err
	}
	if err := s.requireActiveOwnerTx(ctx, tx); err != nil {
		return result, err
	}
	if err := s.checkCurrency(ctx, tx, "RUB"); err != nil {
		return result, err
	}
	carID := s.scope.CarID
	var matches bool
	batch := &result.Batch
	err = tx.QueryRowContext(ctx, `
		SELECT i.id, i.created_at, imported, linked, skipped, COALESCE(m.month, ''), request_digest = ? AND undone = 0 AND
		       imported + linked = (SELECT COUNT(*) FROM bank_operations o WHERE o.car_id = i.car_id AND o.batch_id = i.id)
		FROM bank_imports i LEFT JOIN bank_months m ON m.batch_id = i.id AND m.car_id = i.car_id
		WHERE i.car_id = ? AND request_key = ?`, digest[:], carID, key).
		Scan(&batch.ID, &batch.CreatedAt, &batch.Imported, &batch.Linked, &result.Skipped, &batch.ReconciledMonth, &matches)
	if err == nil {
		if !matches || (review != nil && batch.ReconciledMonth != review.Month) {
			return domain.BankResult{}, ErrIdempotencyConflict
		}
		return result, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return result, err
	}

	var claimed bool
	err = tx.QueryRowContext(ctx, `SELECT EXISTS (
		SELECT 1 FROM expenses WHERE car_id = ?1 AND idempotency_key = ?2
		UNION ALL SELECT 1 FROM receipt_expense_batches WHERE car_id = ?1 AND request_key = ?2
	)`, carID, key).Scan(&claimed)
	if err != nil {
		return result, err
	}
	if claimed {
		return result, ErrIdempotencyConflict
	}

	if review != nil {
		revisions, err := bankMonthRevisions(ctx, tx, carID, review.Month, review.Month)
		if err != nil {
			return result, err
		}
		if revisions[review.Month] != *review.Revision {
			return result, &domain.ValidationError{Field: "revision", Message: "Журнал изменился. Откройте выписку заново и повторите сверку."}
		}
	}
	batch.CreatedAt = domain.Timestamp()
	err = tx.QueryRowContext(ctx, `
		INSERT INTO bank_imports(car_id, request_key, request_digest, created_at)
		VALUES (?, ?, ?, ?) RETURNING id`, carID, key, digest[:], batch.CreatedAt).Scan(&batch.ID)
	if err != nil {
		return result, err
	}
	ctx = withImportWebhooks(ctx)
	// Keep the last remembered rule per merchant in input order. PostgreSQL
	// has no insertion-order key on bank_operations.
	remembered := make(map[string]string)
	for _, item := range items {
		skipped, err := s.importBankItem(ctx, tx, batch.ID, item)
		if err != nil {
			return domain.BankResult{}, err
		}
		if s.isPG() && !skipped && item.Remember {
			merchant := domain.BankMerchantKey(item.Merchant)
			if previous, ok := remembered[merchant]; ok {
				if _, err := tx.ExecContext(ctx, `UPDATE bank_operations SET rule_category = NULL
					WHERE car_id = ? AND batch_id = ? AND fingerprint = ?`, carID, batch.ID, previous); err != nil {
					return domain.BankResult{}, err
				}
			}
			remembered[merchant] = item.Fingerprint
		}
		switch {
		case skipped:
			result.Skipped++
		case item.LinkExpenseID != 0:
			batch.Linked++
		default:
			batch.Imported++
		}
	}
	if _, err := tx.ExecContext(ctx, `
		UPDATE bank_imports SET imported = ?, linked = ?, skipped = ? WHERE car_id = ? AND id = ?`,
		batch.Imported, batch.Linked, result.Skipped, carID, batch.ID); err != nil {
		return domain.BankResult{}, err
	}
	if review != nil {
		if err := reconcileBankMonth(ctx, tx, s.isPG(), carID, *review, *batch); err != nil {
			return domain.BankResult{}, err
		}
		batch.ReconciledMonth = review.Month
		if userID, ok := actorID(ctx); ok {
			if err := recordRetentionWrite(ctx, tx, userID, carID, RetentionMonthlyReconciled, batch.ID, review.Month, batch.CreatedAt); err != nil {
				return domain.BankResult{}, err
			}
		}
	}
	return result, tx.Commit()
}

func reconcileBankMonth(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, review domain.BankReconciliation, batch domain.BankBatch) error {
	if batch.Imported+batch.Linked == 0 {
		// For an already matched statement only a fingerprint leaves the device.
		var matched bool
		err := tx.QueryRowContext(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM bank_operations b
				JOIN expenses e ON e.car_id = b.car_id AND e.id = b.expense_id
				WHERE b.car_id = ? AND b.fingerprint = ? AND b.bank <> 'notice'
				  AND substr(b.operation_date, 1, 7) = ?
				  AND (e.entry_date = b.operation_date OR (
					`+bankReceipt+` AND abs(`+sqlDayDifference(pg, "e.entry_date", "b.operation_date")+`) <= 2
				  ))
				  AND e.amount_kopecks = b.amount_kopecks
			)`, carID, review.ExistingFingerprint, review.Month).Scan(&matched)
		if err != nil {
			return err
		}
		if !matched {
			return &domain.ValidationError{Field: "existingFingerprint", Message: "Не найдено совпадение с выпиской. Повторите сверку."}
		}
	}
	_, err := tx.ExecContext(ctx, `
		INSERT INTO bank_months(car_id, month, revision, batch_id) VALUES (?, ?, 1, ?)
		ON CONFLICT(car_id, month) DO UPDATE SET revision = bank_months.revision + 1, batch_id = excluded.batch_id`,
		carID, review.Month, batch.ID)
	return err
}

func (s *ExpenseRepo) importBankItem(ctx context.Context, tx *sql.Tx, batchID int64, item domain.BankItem) (skipped bool, err error) {
	carID := s.scope.CarID
	// Compare against the original purchase, even if its expense was later edited.
	var matches bool
	err = tx.QueryRowContext(ctx, `
		SELECT bank = ? AND operation_date = ? AND amount_kopecks = ? AND (CAST(? AS BIGINT) = 0 OR expense_id = ?)
		FROM bank_operations WHERE car_id = ? AND fingerprint = ?`,
		item.Bank, item.Date, item.AmountKopecks, item.LinkExpenseID, item.LinkExpenseID, carID, item.Fingerprint).Scan(&matches)
	if err == nil {
		if !matches {
			return false, &domain.ValidationError{Field: "fingerprint", Message: "Операция уже учтена с другими данными. Повторите сверку."}
		}
		return true, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return false, err
	}

	expenseID := item.LinkExpenseID
	if expenseID == 0 {
		if err := checkImportedMileage(ctx, tx, carID, item.Date, item.OdometerKm); err != nil {
			return false, err
		}
		expense := domain.Expense{
			Date: item.Date, Amount: item.AmountKopecks, Category: item.Category, Comment: item.Merchant,
			Source: domain.EntrySource(item.Bank), ExternalTransactionID: &item.Fingerprint, OdometerKm: item.OdometerKm,
		}
		if item.Category == domain.Fuel {
			expense.TankStatus = domain.TankUnknown
		}
		saved, err := s.insertExpense(ctx, tx, expense, "")
		if err != nil {
			return false, err
		}
		expenseID = saved.ID
	} else {
		err = tx.QueryRowContext(ctx, `SELECT EXISTS (
			SELECT 1 FROM expenses e
			WHERE e.car_id = ?1 AND e.id = ?2 AND e.amount_kopecks = ?4
			AND (e.entry_date = ?3 OR (
				?5 <> 'notice' AND e.category = ?6 AND `+bankReceipt+`
				AND abs(`+sqlDayDifference(s.isPG(), "e.entry_date", "?3")+`) <= 2
			))
			AND NOT EXISTS (
				SELECT 1 FROM bank_operations b WHERE b.car_id = e.car_id AND b.expense_id = e.id
				AND ((b.bank = 'notice') = (?5 = 'notice') OR (b.batch_id = ?7 AND b.created_expense = 1))
			)
		)`, carID, expenseID, item.Date, item.AmountKopecks, item.Bank, item.Category, batchID).Scan(&matches)
		if err != nil {
			return false, err
		}
		if !matches {
			return false, &domain.ValidationError{Field: "linkExpenseId", Message: "Расход не найден, изменился или уже связан. Повторите сверку."}
		}
	}

	var rule *domain.Category
	if item.Remember {
		rule = &item.Category
	}
	_, err = tx.ExecContext(ctx, `
		INSERT INTO bank_operations(car_id, batch_id, expense_id, fingerprint, bank, operation_date,
			operation_time, amount_kopecks, merchant, rule_category, created_expense)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		carID, batchID, expenseID, item.Fingerprint, item.Bank, item.Date, item.Time, item.AmountKopecks,
		item.Merchant, rule, flagInt(item.LinkExpenseID == 0))
	return false, err
}

func (s *ExpenseRepo) UndoBank(ctx context.Context, id int64) error {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := s.lockCarForWrite(ctx, tx); err != nil {
		return err
	}
	if err := s.requireActiveOwnerTx(ctx, tx); err != nil {
		return err
	}

	carID := s.scope.CarID
	var undone bool
	err = tx.QueryRowContext(ctx, `SELECT undone FROM bank_imports WHERE car_id = ? AND id = ?`, carID, id).Scan(&undone)
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil || undone {
		return err
	}
	last, err := lastBankBatch(ctx, tx, carID)
	if err != nil {
		return err
	}
	if last == nil || last.ID != id {
		return &domain.ValidationError{Field: "batchId", Message: "Отменить можно только последний импорт."}
	}

	ids, err := queryItems(ctx, tx, func(row scanner) (int64, error) {
		var expenseID int64
		err := row.Scan(&expenseID)
		return expenseID, err
	}, `SELECT expense_id FROM bank_operations WHERE car_id = ? AND batch_id = ? AND created_expense = 1
		ORDER BY expense_id LIMIT ?`, carID, id, importWebhookLimit)
	if err != nil {
		return err
	}
	ctx = withImportWebhooks(ctx)
	for _, expenseID := range ids {
		if err := enqueueRecordWebhook(ctx, tx, carID, domain.WebhookEventExpenseDeleted, expenseID); err != nil {
			return err
		}
	}

	// Foreign keys clean up the operation for each deleted expense. If any
	// expense is missing, has edits or has dependants, roll back the whole undo.
	result, err := tx.ExecContext(ctx, `
		DELETE FROM expenses WHERE car_id = ?1 AND updated_at = created_at AND id IN (
			SELECT expense_id FROM bank_operations
			WHERE car_id = ?1 AND batch_id = ?2 AND created_expense = 1
		)
		AND NOT (`+expenseHasDependents+`)
		AND NOT (`+expenseHasRecurringConfirmation+`)
		AND NOT (`+expenseHasOutgoingLinks+`)
		AND NOT (`+expenseHasAttachments+`)
		AND NOT EXISTS (SELECT 1 FROM inbound_email_drafts WHERE car_id = ?1 AND expense_id = expenses.id)
		AND NOT EXISTS (SELECT 1 FROM telegram_intake_batches WHERE car_id = ?1 AND expense_id = expenses.id)
		AND NOT EXISTS (SELECT 1 FROM bank_operations WHERE car_id = ?1 AND expense_id = expenses.id AND created_expense = 0)`, carID, id)
	if err != nil {
		return err
	}
	deleted, err := result.RowsAffected()
	if err != nil {
		return err
	}
	result, err = tx.ExecContext(ctx, `DELETE FROM bank_operations WHERE car_id = ? AND batch_id = ? AND created_expense = 0`, carID, id)
	if err != nil {
		return err
	}
	unlinked, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if deleted != int64(last.Imported) || unlinked != int64(last.Linked) {
		return &domain.ValidationError{Field: "batchId", Message: "После импорта расходы изменили, удалили или связали с другими записями. Отмена недоступна."}
	}
	// A review of previously linked purchases has no operations of its own.
	if _, err := tx.ExecContext(ctx, `
		UPDATE bank_months SET batch_id = NULL, revision = revision + 1 WHERE car_id = ? AND batch_id = ?`, carID, id); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE bank_imports SET undone = 1 WHERE car_id = ? AND id = ?`, carID, id); err != nil {
		return err
	}
	if deleted > 0 {
		if err := reconcileOdometer(ctx, tx, carID); err != nil {
			return err
		}
	}
	return tx.Commit()
}
