package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/domain"
)

// These predicates correlate to the outer expenses row. Bank undo checks
// the entire batch in one DELETE, while MCP checks each row before archiving.
const expenseHasRecurringConfirmation = `EXISTS (
	SELECT 1 FROM recurring_template_confirmations c WHERE c.expense_id = expenses.id
)`

const expenseHasDependents = `EXISTS (
	SELECT 1 FROM service_logs WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM work_orders WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM service_payment_links WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM warranties WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM retrofit_project_expenses WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM tire_sets WHERE car_id = expenses.car_id AND purchase_expense_id = expenses.id
	UNION ALL SELECT 1 FROM supplies WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM expense_links WHERE car_id = expenses.car_id AND target_id = expenses.id AND target_type IN ('expense','work_order')
	UNION ALL SELECT 1 FROM expenses child WHERE child.car_id = expenses.car_id AND child.refund_of_expense_id = expenses.id
)`

const expenseHasOutgoingLinks = `expenses.refund_of_expense_id IS NOT NULL OR EXISTS (
	SELECT 1 FROM expense_links WHERE car_id = expenses.car_id AND expense_id = expenses.id
)`

const expenseHasAttachments = `EXISTS (
	SELECT 1 FROM attachments WHERE car_id = expenses.car_id AND expense_id = expenses.id
)`

// Bank undo removes its own operations. MCP must leave any bank match intact.
func mcpLinkedPayment(pg bool) string {
	return expenseHasDependents + ` OR EXISTS (
	SELECT 1 FROM bank_operations WHERE car_id = expenses.car_id AND expense_id = expenses.id
	UNION ALL SELECT 1 FROM telegram_intake_batches b
	JOIN ` + sqlJSONEachInts(pg, "b.service_log_ids", "ids") + ` ON TRUE
	JOIN service_logs sl ON sl.car_id = b.car_id AND sl.id = ids.value
	WHERE b.car_id = expenses.car_id AND b.expense_id = expenses.id
)`

}

var errExpenseAttachments = &domain.ValidationError{Field: "expenseId", Message: "delete expenses with attachments in the app"}

func (s *carCore) requireArchivableExpense(ctx context.Context, tx *sql.Tx, id int64) error {
	if err := s.requirePaymentAuthor(ctx, tx, id); err != nil {
		return err
	}
	return checkExpenseLinks(ctx, tx, s.isPG(), s.scope.CarID, id, true)
}

func (s *ExpenseRepo) requireStandaloneExpense(ctx context.Context, tx *sql.Tx, id int64) error {
	return checkExpenseLinks(ctx, tx, s.isPG(), s.scope.CarID, id, false)
}

// Edits preserve attachments and outgoing links. The archive only stores
// the expense and its mileage, so it cannot restore those links.
func checkExpenseLinks(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, id int64, archive bool) error {
	var linked, attached bool
	err := tx.QueryRowContext(ctx, `
		SELECT (`+mcpLinkedPayment(pg)+`) OR (?3 AND ((`+expenseHasOutgoingLinks+`) OR (`+expenseHasRecurringConfirmation+`))),
		       ?3 AND (`+expenseHasAttachments+`)
		FROM expenses WHERE car_id = ?1 AND id = ?2`, carID, id, archive).Scan(&linked, &attached)
	if err == sql.ErrNoRows {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	if attached {
		return errExpenseAttachments
	}
	if linked {
		return &domain.ValidationError{Field: "expenseId", Message: "change linked payments in the app"}
	}
	return nil
}
