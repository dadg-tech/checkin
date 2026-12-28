package domain

import (
	"cmp"
	"math/big"
	"slices"
)

// Forecast mirrors buildForecast's default three-month horizon. Both the
// savings recommendation and this month's planned spending use these entries.
type Forecast struct {
	AsOf                  string                `json:"asOf"`
	Until                 string                `json:"until"`
	Entries               []ForecastEntry       `json:"entries"`
	EstimatedObligations  []EstimatedObligation `json:"estimatedObligations,omitempty"`
	TotalKopecks          *big.Int              `json:"totalKopecks"`
	MonthlyReserveKopecks *big.Int              `json:"monthlyReserveKopecks"`
	UnknownCount          int                   `json:"unknownCount"`
	MissingTarget         []string              `json:"missingTarget"`
	Unscheduled           []string              `json:"unscheduled"`
	CalendarOnly          []string              `json:"calendarOnly"`
	Incomplete            bool                  `json:"incomplete"`
}

type ForecastEntry struct {
	ItemID        int64    `json:"itemId"`
	Title         string   `json:"title"`
	Date          string   `json:"date"`
	AmountKopecks *Kopecks `json:"amountKopecks"`
	Source        string   `json:"source"`
	Reason        string   `json:"reason"`
}

// BuildForecast expects items evaluated against the car's current odometer.
// Estimated obligations (for example transport tax) join the same 90-day plan.
func BuildForecast(items []MaintenanceItem, pace MileageForecast, today string, obligations ...EstimatedObligation) Forecast {
	return BuildForecastMonths(items, pace, today, 3, obligations...)
}

// BuildForecastMonths projects the plan over an arbitrary month horizon.
func BuildForecastMonths(items []MaintenanceItem, pace MileageForecast, today string, months int, obligations ...EstimatedObligation) Forecast {
	if months < 1 {
		months = 3
	}
	plan := Forecast{
		AsOf:          today,
		Until:         AddCalendarDays(AddCalendarMonths(today, int64(months)), -1),
		Entries:       []ForecastEntry{},
		TotalKopecks:  new(big.Int),
		MissingTarget: []string{},
		Unscheduled:   []string{},
		CalendarOnly:  []string{},
	}
	for _, item := range items {
		plan.project(item, pace)
	}
	annualUntil := AddCalendarDays(AddCalendarMonths(today, 12), -1)
	for _, obligation := range obligations {
		if obligation.Date != "" && obligation.Date >= today && obligation.Date <= annualUntil && obligation.AmountKopecks > 0 {
			plan.EstimatedObligations = append(plan.EstimatedObligations, obligation)
		}
		plan.addObligation(obligation)
	}
	slices.SortFunc(plan.Entries, func(a, b ForecastEntry) int {
		return cmp.Or(cmp.Compare(a.Date, b.Date), cmp.Compare(a.ItemID, b.ItemID), cmp.Compare(a.Title, b.Title))
	})
	reserve := new(big.Int).Add(plan.TotalKopecks, big.NewInt(int64(months-1)))
	plan.MonthlyReserveKopecks = reserve.Quo(reserve, big.NewInt(int64(months)))
	plan.Incomplete = plan.UnknownCount+len(plan.MissingTarget)+len(plan.Unscheduled)+len(plan.CalendarOnly) > 0
	return plan
}

func (plan *Forecast) addObligation(obligation EstimatedObligation) {
	if obligation.Date == "" || obligation.Date < plan.AsOf || obligation.Date > plan.Until || obligation.AmountKopecks <= 0 {
		return
	}
	amount := obligation.AmountKopecks
	source, reason := obligation.Source, obligation.Reason
	if source == "" {
		source = "estimated"
	}
	if reason == "" {
		reason = "estimated"
	}
	plan.Entries = append(plan.Entries, ForecastEntry{
		Title: obligation.Title, Date: obligation.Date, AmountKopecks: &amount, Source: source, Reason: reason,
	})
	plan.TotalKopecks.Add(plan.TotalKopecks, big.NewInt(int64(amount)))
}

func (plan *Forecast) project(item MaintenanceItem, pace MileageForecast) {
	today := plan.AsOf
	calendar, distance := item.DueDate, item.KmRemaining
	if calendar == nil && distance == nil && item.EstimatedDueDate == nil {
		// Completed one-offs have neither a target nor an interval.
		if item.IntervalMonths != nil || item.IntervalKm != nil {
			plan.MissingTarget = append(plan.MissingTarget, item.Title)
		}
		return
	}

	entry := ForecastEntry{ItemID: item.ID, Title: item.Title, Source: "unknown"}
	if item.ExpectedAmountKopecks != nil {
		entry.AmountKopecks, entry.Source = item.ExpectedAmountKopecks, "plan"
	} else if item.LastAmountKopecks != nil {
		entry.AmountKopecks, entry.Source = item.LastAmountKopecks, "history"
	}
	mileage := item.EstimatedDueDate
	overdue := item.Status == MaintenanceOverdue
	for start := today; ; start = entry.Date {
		if mileage == nil && distance != nil {
			if *distance <= 0 {
				mileage = &start
			} else if days, ok := pace.daysUntil(*distance); ok && days <= 366 {
				mileage = new(AddCalendarDays(start, days))
			} else if !overdue && pace.km == 0 {
				if calendar == nil {
					plan.Unscheduled = append(plan.Unscheduled, item.Title)
				} else if !slices.Contains(plan.CalendarOnly, item.Title) {
					plan.CalendarOnly = append(plan.CalendarOnly, item.Title)
				}
			}
		}

		switch {
		case overdue:
			entry.Date, entry.Reason = today, "overdue"
		case mileage != nil && (calendar == nil || *mileage < *calendar):
			entry.Date, entry.Reason = max(*mileage, today), "mileage"
		case calendar != nil:
			entry.Date, entry.Reason = *calendar, "date"
		default:
			return
		}
		if entry.Date > plan.Until {
			return
		}
		plan.Entries = append(plan.Entries, entry)
		if entry.AmountKopecks == nil {
			plan.UnknownCount++
		} else {
			plan.TotalKopecks.Add(plan.TotalKopecks, big.NewInt(int64(*entry.AmountKopecks)))
		}
		if entry.Date == plan.Until {
			return
		}

		// Restart both intervals at the earlier deadline. Missed intervals
		// generate one payment today, regardless of how late the job is.
		overdue = false
		calendar, mileage, distance = nil, nil, nil
		if item.IntervalMonths != nil && *item.IntervalMonths > 0 {
			calendar = new(AddCalendarMonths(entry.Date, *item.IntervalMonths))
		}
		if item.IntervalKm != nil && *item.IntervalKm > 0 {
			distance = item.IntervalKm
		}
	}
}
