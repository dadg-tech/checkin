package expenses

import (
	"context"
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestCreateExpenseRejectsInvalidCommandsBeforeWriting(t *testing.T) {
	t.Parallel()
	draft := Draft{DefaultDate: "2026-12-11", Apply: func(e *domain.Expense) error {
		return (domain.ExpensePatch{Category: new(domain.Wash), Amount: new(domain.Kopecks(1200))}).Apply(e)
	}}
	for _, tc := range []struct {
		cmd   Command
		field string
	}{
		{Command{Draft: draft, Attachment: &domain.Attachment{}, Key: " "}, "Idempotency-Key"},
		{Command{Draft: draft, TemplateID: new(int64(0))}, "templateId"},
		{Command{Draft: draft, ExpectedServicePayments: new(0)}, "expectedServicePayments"},
	} {
		_, _, err := CreateExpense(t.Context(), tc.cmd, func(context.Context, domain.Expense) (int64, bool, error) {
			t.Fatal("invalid command reached writer")
			return 0, false, nil
		})
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.field {
			t.Fatalf("expected validation for %s, got %v", tc.field, err)
		}
	}
}

func TestCreateExpensePreservesReplay(t *testing.T) {
	t.Parallel()
	cmd := Command{Key: "example", Draft: Draft{
		DefaultDate: "2026-12-11", DefaultPrecision: domain.DateDay,
		Apply: func(e *domain.Expense) error {
			return (domain.ExpensePatch{Category: new(domain.Service), Amount: new(domain.Kopecks(1200))}).Apply(e)
		},
	}, ExpectedServicePayments: new(0)}
	id, created, err := CreateExpense(t.Context(), cmd, func(_ context.Context, e domain.Expense) (int64, bool, error) {
		if e.Date != "2026-12-11" || e.DatePrecision != domain.DateDay || e.Source != domain.Manual {
			t.Fatalf("lost defaults: %+v", e)
		}
		return 42, false, nil
	})
	if err != nil || created || id != 42 {
		t.Fatalf("replay: %d %v %v", id, created, err)
	}
}
