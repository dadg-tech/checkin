package store

import (
	"context"
	"database/sql"

	"checkin/server/internal/app/expenses"
	"checkin/server/internal/domain"
)

// ExpenseChanges uses nil to leave a value unchanged. The receipt hashes exact
// integer units, so retries may use either supported currency representation.
type ExpenseChanges struct {
	Date                  *string
	Category              *domain.Category
	Subcategory           *string `json:",omitempty"`
	Amount                *domain.Kopecks
	LitersML              *int64
	OdometerKm            *int64
	IsFullTank            *bool
	TankStatus            *domain.TankStatus    `json:",omitempty"`
	DatePrecision         *domain.DatePrecision `json:",omitempty"`
	Comment               *string
	Source                *domain.EntrySource       `json:",omitempty"`
	ExternalTransactionID *string                   `json:",omitempty"`
	LineItems             *[]domain.ExpenseLineItem `json:",omitempty"`
	RefundOfExpenseID     *int64                    `json:",omitempty"`
	RefundReason          *string                   `json:",omitempty"`
	Links                 *[]domain.ExpenseLink     `json:",omitempty"`
}

func (p ExpenseChanges) empty() bool {
	return p.Date == nil && p.Category == nil && p.Subcategory == nil && p.Amount == nil &&
		p.LitersML == nil && p.OdometerKm == nil && p.IsFullTank == nil && p.TankStatus == nil &&
		p.DatePrecision == nil && p.Comment == nil && p.Source == nil && p.ExternalTransactionID == nil &&
		p.LineItems == nil && p.RefundOfExpenseID == nil && p.RefundReason == nil && p.Links == nil
}

func (p ExpenseChanges) hasNewFields() bool {
	return p.Source != nil || p.ExternalTransactionID != nil || p.DatePrecision != nil ||
		p.TankStatus != nil || p.Subcategory != nil || p.LineItems != nil ||
		p.RefundOfExpenseID != nil || p.RefundReason != nil || p.Links != nil
}

func expenseField[T any](value *T) domain.ExpenseField[T] {
	return domain.ExpenseField[T]{Set: value != nil, Value: value}
}

func (p ExpenseChanges) apply(e *domain.Expense) error {
	patch := domain.ExpensePatch{
		Category: p.Category, Subcategory: p.Subcategory, Amount: p.Amount,
		Date: p.Date, DatePrecision: p.DatePrecision, Comment: p.Comment, Source: p.Source,
		IsFullTank: p.IsFullTank, TankStatus: p.TankStatus,
		LitersML: expenseField(p.LitersML), OdometerKm: expenseField(p.OdometerKm),
		ExternalTransactionID: expenseField(p.ExternalTransactionID),
		LineItems:             expenseField(p.LineItems), Links: expenseField(p.Links),
		RefundOfExpenseID: expenseField(p.RefundOfExpenseID), RefundReason: expenseField(p.RefundReason),
	}
	if patch.TargetCategory(e.Category) != domain.Fuel {
		if p.IsFullTank != nil || p.LitersML != nil || (p.TankStatus != nil && *p.TankStatus != domain.TankFull) {
			return &domain.ValidationError{Field: "category", Message: "litersMl and isFullTank require the fuel category"}
		}
		if e.Category == domain.Fuel {
			patch.LitersML.Set = true // MCP clears omitted volume when leaving fuel.
		}
	} else {
		if p.TankStatus != nil && !p.TankStatus.Valid() {
			return &domain.ValidationError{Field: "tankStatus", Message: "expected full, partial or unknown"}
		}
		if domain.ValidateTankChange(p.IsFullTank, p.TankStatus) != nil {
			return &domain.ValidationError{Field: "tankStatus", Message: "tankStatus conflicts with isFullTank"}
		}
		if p.LitersML != nil && *p.LitersML <= 0 {
			return &domain.ValidationError{Field: "litersMl", Message: "must be a positive integer in milliliters"}
		}
	}
	if id := p.RefundOfExpenseID; id != nil {
		if *id < 0 {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "must be a positive expense ID"}
		}
		if *id == 0 {
			patch.RefundOfExpenseID.Value = nil
		}
	}
	return patch.Apply(e)
}

func (p ExpenseChanges) draft() expenses.Draft {
	return expenses.Draft{DefaultPrecision: domain.DateDay, Apply: p.apply}
}

func (p ExpenseChanges) Expense() (domain.Expense, error) {
	return p.draft().Prepare()
}

// Keep the addition receipt after deletion so a delayed retry cannot recreate
// the expense. Older versions only stored the key on the expense itself.
func (s *ExpenseRepo) MCPAddExpense(ctx context.Context, changes ExpenseChanges, key string) (int64, bool, error) {
	cmd := expenses.Command{Draft: changes.draft(), Key: key}
	return expenses.CreateExpense(ctx, cmd, func(ctx context.Context, e domain.Expense) (int64, bool, error) {
		return s.writeMCPExpense(ctx, e, key, changes.hasNewFields())
	})
}

func (s *ExpenseRepo) writeMCPExpense(ctx context.Context, e domain.Expense, key string, extended bool) (int64, bool, error) {
	tx, err := s.DB.BeginTx(ctx, nil)
	if err != nil {
		return 0, false, err
	}
	defer tx.Rollback()
	inserted := false
	var input any
	if !extended {
		input = []any{s.scope.ActorID, e.Date, e.Category, e.Amount, e.LitersML, e.OdometerKm, e.IsFullTank, e.Comment}
	} else {
		input = []any{"expense-v2", s.scope.ActorID, e.Date, e.DatePrecision, e.Category, e.Subcategory, e.Amount,
			e.LitersML, e.OdometerKm, e.IsFullTank, e.TankStatus, e.MissedPrevious, e.Comment, e.Source,
			e.ExternalTransactionID, e.LineItems, e.RefundOfExpenseID, e.RefundReason, e.Links}
	}
	id, _, err := s.recordActionTx(ctx, tx, key, input, func(tx *sql.Tx) (int64, error) {
		saved, created, err := s.createExpenseWithTemplate(ctx, tx, e, key, nil)
		if err != nil {
			return 0, err
		}
		if created {
			inserted = true
			return saved.ID, s.requireActiveCarTx(ctx, tx)
		}
		author := s.scope.UserID
		if saved.CreatedBy != nil {
			author = saved.CreatedBy.ID
		}
		if author != s.scope.ActorID || !domain.SameExpenseFields(saved, e) {
			return 0, ErrIdempotencyConflict
		}
		return saved.ID, nil
	})
	if err != nil {
		return 0, false, err
	}
	return id, inserted, tx.Commit()
}

func (s *ExpenseRepo) MCPUpdateExpense(ctx context.Context, id int64, patch ExpenseChanges, key string) (int64, bool, error) {
	if patch.empty() {
		return 0, false, &domain.ValidationError{Field: "expense", Message: "supply at least one field to change"}
	}
	return s.mcpAction(ctx, key, id, []any{s.scope.ActorID, patch}, func(tx *sql.Tx) (int64, error) {
		e, err := s.updateExpenseTx(ctx, tx, id, nil, func(e *domain.Expense) error {
			if err := s.requireStandaloneExpense(ctx, tx, id); err != nil {
				return err
			}
			return patch.apply(e)
		})
		return e.ID, err
	})
}

func (s *ExpenseRepo) MCPDeleteExpense(ctx context.Context, id int64, key string) (int64, bool, error) {
	return s.mcpAction(ctx, key, id, s.scope.ActorID, func(tx *sql.Tx) (int64, error) {
		if err := s.requireArchivableExpense(ctx, tx, id); err != nil {
			return 0, err
		}
		if err := s.archiveRecordTx(ctx, tx, RecordTypeExpense, id); err != nil {
			return 0, err
		}
		if err := reconcileOdometer(ctx, tx, s.scope.CarID); err != nil {
			return 0, err
		}
		return id, nil
	})
}
