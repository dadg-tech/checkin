package store

import (
	"context"
	"database/sql"
	"errors"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

var (
	ErrTemplateOccurrenceUnavailable = errors.New("recurring template occurrence unavailable")
	ErrTemplateRevisionChanged       = errors.New("recurring template revision changed")
)

func (s *ReminderRepo) ConfirmRecurringTemplate(ctx context.Context, id int64, key, expectedDueDate, expectedRevision string, now time.Time, selections ...int64) (expenseID int64, created bool, err error) {
	if key == "" {
		return 0, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Укажите ключ записи."}
	}
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	t, err := s.writableTemplate(ctx, tx, id)
	if err != nil {
		return 0, false, err
	}
	var recordedDueDate string
	err = tx.QueryRowContext(ctx, `
		SELECT c.expense_id, c.due_date FROM recurring_template_confirmations c
		JOIN expenses e ON e.id = c.expense_id AND e.car_id = ?
		WHERE c.template_id = ? AND c.request_key = ?`,
		s.scope.CarID, id, key).Scan(&expenseID, &recordedDueDate)
	if err == nil {
		if expectedDueDate != "" && expectedDueDate != recordedDueDate ||
			len(selections) > 0 && selections[0] > 0 && selections[0] != expenseID {
			return 0, false, ErrIdempotencyConflict
		}
		return expenseID, false, nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return 0, false, err
	}
	due, err := templateOccurrence(t, expectedDueDate, expectedRevision, now)
	if err != nil {
		return 0, false, err
	}
	if t.Amount == nil {
		return 0, false, &domain.ValidationError{Field: "amountKopecks", Message: "Укажите сумму регулярного платежа."}
	}
	payment := domain.Expense{
		Date: *t.NextDueDate, Category: t.Category, Amount: *t.Amount, LitersML: t.LitersML,
		Comment: t.Comment, Source: domain.Manual,
	}
	if len(selections) == 0 || selections[0] > 0 {
		candidates, err := s.recurringPaymentCandidates(ctx, tx, payment, t.ScheduledOccurrence(due))
		if err != nil {
			return 0, false, err
		}
		if len(selections) > 0 && slices.ContainsFunc(candidates, func(candidate RecurringPaymentCandidate) bool {
			return candidate.ID == selections[0]
		}) {
			if err := s.requireAuthor(ctx, tx, "expenses", selections[0]); err != nil {
				return 0, false, err
			}
			expenseID = selections[0]
		} else if len(candidates) > 0 || len(selections) > 0 {
			return 0, false, &RecurringPaymentMatchError{Candidates: candidates}
		}
	}
	created = expenseID == 0
	if created {
		expense, err := s.createCarExpense(ctx, tx, payment, &id)
		if err != nil {
			return 0, false, err
		}
		expenseID = expense.ID
	} else if _, err := tx.ExecContext(ctx, `
		UPDATE expense_templates SET use_count = use_count + 1, last_used_at = ?
		WHERE car_id = ? AND id = ?`, domain.Timestamp(), s.scope.CarID, id); err != nil {
		return 0, false, err
	}
	confirmed := now.Format(time.DateOnly)
	t.LastConfirmedDate = &confirmed
	if err := s.advanceTemplate(ctx, tx, &t, due); err != nil {
		return 0, false, err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO recurring_template_confirmations (template_id, request_key, due_date, expense_id) VALUES (?, ?, ?, ?)`,
		id, key, due.Format(time.DateOnly), expenseID); err != nil {
		return 0, false, err
	}
	return expenseID, created, tx.Commit()
}

type RecurringPaymentCandidate struct {
	ID      int64              `json:"id"`
	Date    string             `json:"date"`
	Comment string             `json:"comment"`
	Source  domain.EntrySource `json:"source"`
}

type RecurringPaymentMatchError struct {
	Candidates []RecurringPaymentCandidate
}

func (*RecurringPaymentMatchError) Error() string { return "possible duplicate recurring payment" }

func (s *ReminderRepo) recurringPaymentCandidates(ctx context.Context, tx *sql.Tx, payment domain.Expense, original string) ([]RecurringPaymentCandidate, error) {
	return queryItems(ctx, tx, func(row scanner) (RecurringPaymentCandidate, error) {
		var candidate RecurringPaymentCandidate
		err := row.Scan(&candidate.ID, &candidate.Date, &candidate.Comment, &candidate.Source)
		return candidate, err
	}, `
		SELECT e.id, e.entry_date, e.comment, e.source FROM expenses e
		WHERE e.car_id = ? AND e.entry_date IN (?, ?) AND e.category = ? AND e.amount_kopecks = ?
			AND e.refund_of_expense_id IS NULL
			AND NOT EXISTS (SELECT 1 FROM expenses refund WHERE refund.refund_of_expense_id = e.id)
			AND NOT EXISTS (SELECT 1 FROM recurring_template_confirmations c WHERE c.expense_id = e.id)
		ORDER BY e.entry_date DESC, e.id DESC`, s.scope.CarID, payment.Date, original, payment.Category, payment.Amount)
}

func (s *ReminderRepo) SkipRecurringTemplate(ctx context.Context, id int64, expectedDueDate, expectedRevision string, now time.Time) (domain.ExpenseTemplate, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	defer tx.Rollback()
	t, err := s.writableTemplate(ctx, tx, id)
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	if err := domain.ValidateDate("dueDate", expectedDueDate); err != nil {
		return domain.ExpenseTemplate{}, err
	}
	if expectedRevision == "" && expectedDueDate <= now.Format(time.DateOnly) &&
		t.NextDueDate != nil && expectedDueDate < *t.NextDueDate {
		return t, nil
	}
	due, err := templateOccurrence(t, expectedDueDate, expectedRevision, now)
	if expectedRevision == "" && errors.Is(err, ErrTemplateOccurrenceUnavailable) {
		return domain.ExpenseTemplate{}, &domain.ValidationError{Field: "dueDate", Message: "Укажите дату текущего платежа, срок которого уже наступил."}
	}
	if err != nil {
		return domain.ExpenseTemplate{}, err
	}
	if err := s.advanceTemplate(ctx, tx, &t, due); err != nil {
		return domain.ExpenseTemplate{}, err
	}
	return t, tx.Commit()
}

func templateOccurrence(t domain.ExpenseTemplate, expectedDueDate, expectedRevision string, now time.Time) (time.Time, error) {
	if expectedRevision != "" {
		if t.LastProcessedDueDate != nil && expectedDueDate <= *t.LastProcessedDueDate {
			return time.Time{}, ErrTemplateOccurrenceUnavailable
		}
		if expectedRevision != t.RecurringRevision() {
			return time.Time{}, ErrTemplateRevisionChanged
		}
	}
	if t.RecurrenceKind == "" || t.NextDueDate == nil || *t.NextDueDate > now.Format(time.DateOnly) ||
		expectedDueDate != "" && expectedDueDate != *t.NextDueDate {
		return time.Time{}, ErrTemplateOccurrenceUnavailable
	}
	return time.Parse(time.DateOnly, *t.NextDueDate)
}

func (s *ReminderRepo) advanceTemplate(ctx context.Context, tx *sql.Tx, t *domain.ExpenseTemplate, due time.Time) error {
	next := t.RecurrenceOnOrAfter(due.AddDate(0, 0, 1))
	t.NextDueDate = &next
	t.LastProcessedDueDate = new(due.Format(time.DateOnly))
	t.UpdatedAt = domain.Timestamp()
	_, err := tx.ExecContext(ctx, `
		UPDATE expense_templates SET next_due_date = ?, last_processed_due_date = ?, last_confirmed_date = ?, updated_at = ?
		WHERE car_id = ? AND id = ?`, next, t.LastProcessedDueDate, t.LastConfirmedDate, t.UpdatedAt, s.scope.CarID, t.ID)
	return err
}

// Ambiguous Telegram deliveries remain fenced by the outbox for that occurrence.
const unremindedRecurringTemplate = `recurrence_kind <> '' AND last_reminded_date IS DISTINCT FROM next_due_date
 AND NOT EXISTS (SELECT 1 FROM reminder_outbox
   WHERE car_id = expense_templates.car_id AND state = 'uncertain'
     AND dedup_key = 'recurring:' || expense_templates.id || ':' || expense_templates.next_due_date)`

func (s *ReminderRepo) DueRecurringTemplates(ctx context.Context, today string) ([]domain.ExpenseTemplate, error) {
	return queryItems(ctx, s.DB, scanTemplate, `
  SELECT `+templateColumns+` FROM expense_templates
  WHERE car_id = ? AND next_due_date <= ? AND recurrence_kind <> ''
    AND last_reminded_date IS DISTINCT FROM next_due_date
  ORDER BY next_due_date, id`, s.scope.CarID, today)
}
