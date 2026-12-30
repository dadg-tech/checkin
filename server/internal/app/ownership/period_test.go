package ownership

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestResolvePeriod(t *testing.T) {
	t.Parallel()

	const currentMonth = "2026-01"
	tests := []struct {
		name   string
		spec   PeriodSpec
		month  string
		period domain.SummaryPeriod
	}{
		{"default", PeriodSpec{}, currentMonth, domain.SummaryAll},
		{"month with default reference", PeriodSpec{Period: domain.SummaryMonth}, currentMonth, domain.SummaryMonth},
		{"year with explicit reference", PeriodSpec{Month: "2025-08", Period: domain.SummaryYear}, "2025-08", domain.SummaryYear},
		{"all with explicit reference", PeriodSpec{Month: "2025-08", Period: domain.SummaryAll}, "2025-08", domain.SummaryAll},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			month, period, err := ResolvePeriod(tt.spec, currentMonth)
			if err != nil || month != tt.month || period != tt.period {
				t.Fatalf("ResolvePeriod(%+v, %q) = (%q, %q, %v), want (%q, %q, nil)",
					tt.spec, currentMonth, month, period, err, tt.month, tt.period)
			}
		})
	}
}

func TestResolvePeriodValidation(t *testing.T) {
	t.Parallel()

	tests := []struct {
		name    string
		spec    PeriodSpec
		wantErr domain.ValidationError
	}{
		{
			"invalid period takes precedence",
			PeriodSpec{Month: "invalid", Period: "quarter"},
			domain.ValidationError{Field: "period", Message: "expected month, year or all"},
		},
		{
			"invalid month with all period",
			PeriodSpec{Month: "2025-13", Period: domain.SummaryAll},
			domain.ValidationError{Field: "month", Message: "Укажите месяц в формате ГГГГ-ММ."},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			month, period, err := ResolvePeriod(tt.spec, "2026-01")
			var validationErr *domain.ValidationError
			if month != "" || period != "" || !errors.As(err, &validationErr) || *validationErr != tt.wantErr {
				t.Fatalf("ResolvePeriod(%+v) = (%q, %q, %v), want empty values and %q",
					tt.spec, month, period, err, tt.wantErr.Error())
			}
		})
	}
}
