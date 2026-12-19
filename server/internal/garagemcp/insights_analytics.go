package garagemcp

import (
	"context"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type analyticsInput struct {
	readCarInput
	Month       string           `json:"month,omitempty" jsonschema:"Calendar month YYYY-MM, default current month. Omit if using from and to."`
	From        string           `json:"from,omitempty" jsonschema:"First day YYYY-MM-DD. Requires to."`
	To          string           `json:"to,omitempty" jsonschema:"Last day YYYY-MM-DD. Requires from."`
	CompareFrom string           `json:"compareFrom,omitempty" jsonschema:"Optional comparison start YYYY-MM-DD. Requires compareTo."`
	CompareTo   string           `json:"compareTo,omitempty" jsonschema:"Optional comparison end YYYY-MM-DD. Requires compareFrom."`
	Category    *domain.Category `json:"category,omitempty" jsonschema:"Filter comparison only: fuel, service, wash, parking, insurance or other."`
}

type expenseMonth struct {
	domain.MonthlyExpensePoint
	TotalKopecks string `json:"totalKopecks"`
}

type periodTotals struct {
	domain.PeriodTotals
	TotalKopecks string `json:"totalKopecks"`
}

type categoryChange struct {
	domain.CategoryComparison
	CurrentKopecks  string `json:"currentKopecks"`
	PreviousKopecks string `json:"previousKopecks"`
	DeltaKopecks    string `json:"deltaKopecks"`
}

type periodAnalytics struct {
	Months         []expenseMonth   `json:"months"`
	Current        periodTotals     `json:"current"`
	Previous       periodTotals     `json:"previous"`
	DeltaKopecks   string           `json:"deltaKopecks"`
	DeltaPercent   *int64           `json:"deltaPercent"`
	CategoryFilter *domain.Category `json:"categoryFilter"`
	ByCategory     []categoryChange `json:"byCategory"`
}

func (in *analyticsInput) validate() (time.Time, error) {
	if in.Category != nil && !in.Category.Valid() {
		return time.Time{}, &domain.ValidationError{Field: "category", Message: "unsupported category"}
	}
	if in.From != "" || in.To != "" {
		if in.Month != "" {
			return time.Time{}, &domain.ValidationError{Field: "month", Message: "choose month or a date range"}
		}
		if err := domain.ValidateDate("from", in.From); err != nil {
			return time.Time{}, err
		}
		if err := domain.ValidateDate("to", in.To); err != nil {
			return time.Time{}, err
		}
		if in.To < in.From {
			return time.Time{}, &domain.ValidationError{Field: "to", Message: "must not be earlier than from"}
		}
		in.Month = in.To[:7]
	} else if in.Month == "" {
		in.Month = domain.CurrentMonth()
	}
	month, err := domain.ParseMonth(in.Month)
	if err != nil {
		return time.Time{}, err
	}
	if month.AddDate(0, 1-domain.MonthlyExpenseMonths, 0).Year() < 1 {
		return time.Time{}, &domain.ValidationError{Field: "month", Message: "must be at least 0001-12"}
	}
	if in.From == "" {
		in.From = month.Format(time.DateOnly)
		in.To = month.AddDate(0, 1, -1).Format(time.DateOnly)
	}
	if in.CompareFrom == "" && in.CompareTo == "" {
		in.CompareFrom, in.CompareTo = domain.ComputeComparisonPeriod(in.From, in.To)
	}
	if err := domain.ValidateDate("compareFrom", in.CompareFrom); err != nil {
		return time.Time{}, err
	}
	if err := domain.ValidateDate("compareTo", in.CompareTo); err != nil {
		return time.Time{}, err
	}
	if in.CompareTo < in.CompareFrom {
		return time.Time{}, &domain.ValidationError{Field: "compareTo", Message: "must not be earlier than compareFrom"}
	}
	return month, nil
}

func readPeriodAnalytics(ctx context.Context, car *store.CarStore, in analyticsInput) (periodAnalytics, error) {
	var out periodAnalytics
	month, err := in.validate()
	if err != nil {
		return out, err
	}
	points, err := car.MonthlyExpenses(ctx, month)
	if err != nil {
		return out, err
	}
	comparison, err := car.CompareExpenses(ctx, in.From, in.To, in.CompareFrom, in.CompareTo, in.Category)
	if err != nil {
		return out, err
	}
	out.Current = periodTotals{comparison.Current, comparison.Current.TotalKopecks.String()}
	out.Previous = periodTotals{comparison.Previous, comparison.Previous.TotalKopecks.String()}
	out.DeltaKopecks = comparison.DeltaKopecks.String()
	out.DeltaPercent = comparison.DeltaPercent
	out.CategoryFilter = comparison.CategoryFilter
	out.ByCategory = make([]categoryChange, 0, len(comparison.ByCategory))
	for _, c := range comparison.ByCategory {
		out.ByCategory = append(out.ByCategory, categoryChange{c, c.CurrentKopecks.String(), c.PreviousKopecks.String(), c.DeltaKopecks.String()})
	}
	for _, p := range points {
		out.Months = append(out.Months, expenseMonth{p, p.TotalKopecks.String()})
	}
	return out, nil
}
