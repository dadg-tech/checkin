package expenses

import (
	"context"

	"checkin/server/internal/domain"
)

// EditStore is bound to the same transaction that loaded the authorized expense.
type EditStore interface {
	ValidateReferences(context.Context, *domain.Expense) error
	CheckFuelCompletion(context.Context, domain.FuelCompletionCheck, domain.Expense) error
	LinkedPayment(context.Context, int64) (bool, error)
	SaveEdit(context.Context, domain.Expense, domain.Expense) (domain.Expense, error)
}

func EditExpense(ctx context.Context, store EditStore, original domain.Expense, completion *domain.FuelCompletionCheck, apply func(*domain.Expense) error) (domain.Expense, error) {
	e := original
	if err := apply(&e); err != nil {
		return domain.Expense{}, err
	}
	if err := domain.PrepareExpense(&e); err != nil {
		return domain.Expense{}, err
	}
	e.ID = original.ID
	if err := store.ValidateReferences(ctx, &e); err != nil {
		return domain.Expense{}, err
	}
	if completion != nil {
		// A retry after a lost response must not clear a later reconciliation.
		sameTrip := original.TripID == e.TripID || original.TripID != nil && e.TripID != nil && *original.TripID == *e.TripID
		if original.Category == domain.Fuel && sameTrip && domain.SameExpenseFields(original, e) {
			return original, nil
		}
		if err := store.CheckFuelCompletion(ctx, *completion, e); err != nil {
			return domain.Expense{}, err
		}
	}
	if original.Category == domain.Service && e.Category != domain.Service {
		linked, err := store.LinkedPayment(ctx, original.ID)
		if err != nil {
			return domain.Expense{}, err
		}
		if linked {
			return domain.Expense{}, &domain.ValidationError{Field: "category", Message: "Этот платёж уже привязан к работам. Сохраните категорию «ТО и ремонт»."}
		}
	}
	return store.SaveEdit(ctx, original, e)
}

// RefundStore returns the authorized original and totals excluding the edited row.
type RefundStore interface {
	RefundTarget(context.Context, int64) (amount domain.Kopecks, isRefund bool, err error)
	Refunded(context.Context, int64, int64) (domain.Kopecks, error)
}

func ValidateRefund(ctx context.Context, store RefundStore, e domain.Expense) error {
	if e.RefundOfExpenseID != nil {
		originalAmount, originalRefund, err := store.RefundTarget(ctx, *e.RefundOfExpenseID)
		if err != nil {
			return err
		}
		if originalRefund {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Возврат нельзя привязать к другому возврату."}
		}
		if *e.RefundOfExpenseID == e.ID {
			return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Возврат не может ссылаться на себя."}
		}
		if e.Amount > originalAmount {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Сумма возврата не может превышать сумму исходного расхода."}
		}

		already, err := store.Refunded(ctx, *e.RefundOfExpenseID, e.ID)
		if err != nil {
			return err
		}
		if e.Amount > originalAmount-already {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Сумма возвратов превышает сумму исходного расхода."}
		}
	}
	if e.ID != 0 {
		refunded, err := store.Refunded(ctx, e.ID, 0)
		if err != nil {
			return err
		}
		if refunded > 0 && (refunded > e.Amount || e.RefundOfExpenseID != nil) {
			return &domain.ValidationError{Field: "amountKopecks", Message: "Проверьте сумму и связанные возвраты."}
		}
	}

	return nil
}
