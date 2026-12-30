package ownership

import "checkin/server/internal/domain"

// PeriodSpec selects an ownership summary period and its reference month.
type PeriodSpec struct {
	Month  string
	Period domain.SummaryPeriod
}

// ResolvePeriod defaults to an all-time summary and uses currentMonth when no month is supplied.
func ResolvePeriod(spec PeriodSpec, currentMonth string) (string, domain.SummaryPeriod, error) {
	period := spec.Period
	switch period {
	case "":
		period = domain.SummaryAll
	case domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll:
	default:
		return "", "", &domain.ValidationError{Field: "period", Message: "expected month, year or all"}
	}
	month := spec.Month
	if month == "" {
		month = currentMonth
	}
	if _, err := domain.ParseMonth(month); err != nil {
		return "", "", err
	}
	return month, period, nil
}
