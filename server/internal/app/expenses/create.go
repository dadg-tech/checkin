// Package expenses coordinates individual expense writes for the current car.
package expenses

import (
	"context"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

var ErrServicePaymentsChanged = errors.New("matching service payments changed")

// Draft preserves the channel's date defaults and field clearing conventions.
// Apply translates the input to a domain.ExpensePatch and applies it.
type Draft struct {
	DefaultDate      string
	DefaultPrecision domain.DatePrecision
	Apply            func(*domain.Expense) error
}

func (d Draft) Prepare() (domain.Expense, error) {
	e := domain.NewExpense(d.DefaultDate)
	e.DatePrecision = d.DefaultPrecision
	if err := d.Apply(&e); err != nil {
		return domain.Expense{}, err
	}
	return e, nil
}

type Command struct {
	Draft                   Draft
	Key                     string
	TemplateID              *int64
	Attachment              *domain.Attachment
	ExpectedServicePayments *int
}

// ExpenseWriter owns the atomic write, including replay lookup and checks
// against current payments. Replays return the original receipt and false.
// A receipt can be a full expense or just its ID, even after deletion.
type ExpenseWriter[T any] func(context.Context, domain.Expense) (T, bool, error)

func CreateExpense[T any](ctx context.Context, cmd Command, write ExpenseWriter[T]) (T, bool, error) {
	var zero T
	if cmd.Attachment != nil && strings.TrimSpace(cmd.Key) == "" {
		return zero, false, &domain.ValidationError{Field: "Idempotency-Key", Message: "Для загрузки файла нужен ключ записи."}
	}
	if cmd.TemplateID != nil && *cmd.TemplateID <= 0 {
		return zero, false, &domain.ValidationError{Field: "templateId", Message: "Укажите допустимый ID шаблона."}
	}
	e, err := cmd.Draft.Prepare()
	if err != nil {
		return zero, false, err
	}
	if err := ValidateExpectedPayments(e, cmd.ExpectedServicePayments); err != nil {
		return zero, false, err
	}
	return write(ctx, e)
}

// ValidateExpectedPayments also protects callers that write an existing draft directly.
func ValidateExpectedPayments(e domain.Expense, expected *int) error {
	if expected != nil && (*expected < 0 || e.Category != domain.Service) {
		return &domain.ValidationError{Field: "expectedServicePayments", Message: "Для визита на сервис укажите число совпадающих платежей от нуля."}
	}
	return nil
}
