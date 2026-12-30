package garagemcp

import (
	"context"
	"math/big"

	"checkin/server/internal/domain"
)

type forecastEntryView struct {
	ItemID        int64   `json:"itemId"`
	Title         string  `json:"title"`
	Date          string  `json:"date"`
	AmountKopecks *string `json:"amountKopecks"`
	Source        string  `json:"source"`
	Reason        string  `json:"reason"`
}

type forecastView struct {
	AsOf                  string              `json:"asOf"`
	Until                 string              `json:"until"`
	Entries               []forecastEntryView `json:"entries"`
	TotalKopecks          string              `json:"totalKopecks"`
	MonthlyReserveKopecks *string             `json:"monthlyReserveKopecks"`
	UnknownCount          int                 `json:"unknownCount"`
	MissingTarget         []string            `json:"missingTarget"`
	Unscheduled           []string            `json:"unscheduled"`
	CalendarOnly          []string            `json:"calendarOnly"`
	Incomplete            bool                `json:"incomplete"`
}

func forecastViewFrom(forecast domain.Forecast) forecastView {
	out := forecastView{
		AsOf: forecast.AsOf, Until: forecast.Until,
		Entries:               make([]forecastEntryView, 0, len(forecast.Entries)),
		TotalKopecks:          bigString(forecast.TotalKopecks),
		MonthlyReserveKopecks: totalKopecks(forecast.MonthlyReserveKopecks),
		UnknownCount:          forecast.UnknownCount,
		MissingTarget:         append([]string{}, forecast.MissingTarget...),
		Unscheduled:           append([]string{}, forecast.Unscheduled...),
		CalendarOnly:          append([]string{}, forecast.CalendarOnly...),
		Incomplete:            forecast.Incomplete,
	}
	for _, entry := range forecast.Entries {
		out.Entries = append(out.Entries, forecastEntryView{
			ItemID: entry.ItemID, Title: entry.Title, Date: entry.Date,
			AmountKopecks: kopecks(entry.AmountKopecks), Source: entry.Source, Reason: entry.Reason,
		})
	}
	return out
}

type normReasonView struct {
	Category     domain.Category `json:"category"`
	TotalKopecks string          `json:"totalKopecks"`
}

type monthlyNormView struct {
	RegularKopecks string          `json:"regularKopecks"`
	ReserveKopecks string          `json:"reserveKopecks"`
	OneOffKopecks  string          `json:"oneOffKopecks"`
	TotalKopecks   string          `json:"totalKopecks"`
	HistoryMonths  int             `json:"historyMonths"`
	Reason         *normReasonView `json:"reason"`
}

func monthlyNormViewFrom(norm *domain.MonthlyNorm) *monthlyNormView {
	if norm == nil {
		return nil
	}
	out := &monthlyNormView{
		RegularKopecks: bigString(norm.RegularKopecks), ReserveKopecks: bigString(norm.ReserveKopecks), OneOffKopecks: bigString(norm.OneOffKopecks),
		TotalKopecks: bigString(norm.TotalKopecks), HistoryMonths: norm.HistoryMonths,
	}
	if norm.Reason != nil {
		out.Reason = &normReasonView{norm.Reason.Category, bigString(norm.Reason.TotalKopecks)}
	}
	return out
}

type expenseForecastMonthView struct {
	Month                string  `json:"month"`
	RecurringBaseKopecks *string `json:"recurringBaseKopecks"`
	PlannedKopecks       string  `json:"plannedKopecks"`
	TotalKopecks         string  `json:"totalKopecks"`
	UnknownCount         int     `json:"unknownCount"`
}

func expenseForecastMonthsView(months []domain.ExpenseForecastMonth) []expenseForecastMonthView {
	out := make([]expenseForecastMonthView, 0, len(months))
	for _, month := range months {
		out = append(out, expenseForecastMonthView{
			Month: month.Month, RecurringBaseKopecks: totalKopecks(month.RecurringBaseKopecks),
			PlannedKopecks: bigString(month.PlannedKopecks), TotalKopecks: bigString(month.TotalKopecks),
			UnknownCount: month.UnknownCount,
		})
	}
	return out
}

type expenseForecastResult struct {
	Month       string                     `json:"month"`
	Currency    string                     `json:"currency"`
	MonthlyNorm *monthlyNormView           `json:"monthlyNorm"`
	Forecast    forecastView               `json:"forecast"`
	Months      []expenseForecastMonthView `json:"months"`
}

func readExpenseForecast(ctx context.Context, car garageCarReadStore, _ readCarInput) (expenseForecastResult, error) {
	month := domain.CurrentMonth()
	summary, err := car.SummaryForPeriod(ctx, month, domain.SummaryMonth)
	if err != nil {
		return expenseForecastResult{}, err
	}
	if summary.Forecast == nil {
		return expenseForecastResult{Month: summary.Month, Currency: "RUB", Months: []expenseForecastMonthView{},
			Forecast: forecastView{Entries: []forecastEntryView{}, MissingTarget: []string{}, Unscheduled: []string{}, CalendarOnly: []string{}}}, nil
	}
	var base *big.Int
	if summary.MonthlyNorm != nil {
		base = summary.MonthlyNorm.RegularKopecks
	}
	return expenseForecastResult{
		Month: summary.Month, Currency: "RUB", MonthlyNorm: monthlyNormViewFrom(summary.MonthlyNorm),
		Forecast: forecastViewFrom(*summary.Forecast),
		Months:   expenseForecastMonthsView(domain.ExpenseForecastMonths(base, *summary.Forecast)),
	}, nil
}

type maintenanceForecastResult struct {
	AsOf              string                     `json:"asOf"`
	Until             string                     `json:"until"`
	Currency          string                     `json:"currency"`
	OdometerKm        int64                      `json:"odometerKm"`
	OdometerUpdatedAt *string                    `json:"odometerUpdatedAt"`
	OverdueCount      int                        `json:"overdueCount"`
	DueSoonCount      int                        `json:"dueSoonCount"`
	OKCount           int                        `json:"okCount"`
	Forecast          forecastView               `json:"forecast"`
	Items             readPage[maintenanceEntry] `json:"items"`
}

func readMaintenanceForecast(ctx context.Context, car garageCarReadStore, in readListInput) (maintenanceForecastResult, error) {
	limit, err := in.limit()
	if err != nil {
		return maintenanceForecastResult{}, err
	}
	today := domain.Today()
	c, items, err := car.Maintenance(ctx, today)
	if err != nil {
		return maintenanceForecastResult{}, err
	}
	forecast, err := car.ForecastAt(ctx, today)
	if err != nil {
		return maintenanceForecastResult{}, err
	}
	out := maintenanceForecastResult{
		AsOf: forecast.AsOf, Until: forecast.Until, Currency: "RUB",
		OdometerKm: c.OdometerKm, OdometerUpdatedAt: c.OdometerUpdatedAt,
		Forecast: forecastViewFrom(forecast),
		Items:    readPage[maintenanceEntry]{Items: make([]maintenanceEntry, 0, min(limit, len(items))), HasMore: len(items) > limit},
	}
	for _, item := range items {
		switch item.Status {
		case domain.MaintenanceOverdue:
			out.OverdueCount++
		case domain.MaintenanceDueSoon:
			out.DueSoonCount++
		default:
			out.OKCount++
		}
		if len(out.Items.Items) >= limit {
			continue
		}
		if c.OdometerUpdatedAt == nil {
			item.KmRemaining = nil
		}
		item.CreatedBy = nil
		out.Items.Items = append(out.Items.Items, maintenanceEntry{
			MaintenanceItem: item, ExpectedAmountKopecks: kopecks(item.ExpectedAmountKopecks), LastAmountKopecks: kopecks(item.LastAmountKopecks),
		})
	}
	return out, nil
}

type vehicleHealth struct {
	Car                   carDetails                 `json:"car"`
	OverdueCount          int                        `json:"overdueCount"`
	DueSoonCount          int                        `json:"dueSoonCount"`
	OKCount               int                        `json:"okCount"`
	Maintenance           readPage[maintenanceEntry] `json:"maintenance"`
	OpenIssueCount        int                        `json:"openIssueCount"`
	ResolvedIssueCount    int                        `json:"resolvedIssueCount"`
	HighSeverityOpenCount int                        `json:"highSeverityOpenCount"`
	OpenIssues            readPage[domain.CarIssue]  `json:"openIssues"`
	ActiveWarranties      int                        `json:"activeWarranties"`
	ExpiredWarranties     int                        `json:"expiredWarranties"`
}

func readVehicleHealth(ctx context.Context, car garageCarReadStore, in readListInput) (vehicleHealth, error) {
	limit, err := in.limit()
	if err != nil {
		return vehicleHealth{}, err
	}
	today := domain.Today()
	c, items, err := car.Maintenance(ctx, today)
	if err != nil {
		return vehicleHealth{}, err
	}
	details, err := readCar(ctx, car, readCarInput{})
	if err != nil {
		return vehicleHealth{}, err
	}
	issues, err := car.Issues(ctx, "all")
	if err != nil {
		return vehicleHealth{}, err
	}
	warranties, err := car.Warranties(ctx, today)
	if err != nil {
		return vehicleHealth{}, err
	}
	out := vehicleHealth{
		Car:         details,
		Maintenance: readPage[maintenanceEntry]{Items: make([]maintenanceEntry, 0, min(limit, len(items))), HasMore: len(items) > limit},
		OpenIssues:  readPage[domain.CarIssue]{Items: make([]domain.CarIssue, 0, min(limit, len(issues))), HasMore: len(issues) > limit},
	}
	for _, item := range items {
		switch item.Status {
		case domain.MaintenanceOverdue:
			out.OverdueCount++
		case domain.MaintenanceDueSoon:
			out.DueSoonCount++
		default:
			out.OKCount++
		}
		if len(out.Maintenance.Items) < limit {
			if c.OdometerUpdatedAt == nil {
				item.KmRemaining = nil
			}
			item.CreatedBy = nil
			out.Maintenance.Items = append(out.Maintenance.Items, maintenanceEntry{
				MaintenanceItem: item, ExpectedAmountKopecks: kopecks(item.ExpectedAmountKopecks), LastAmountKopecks: kopecks(item.LastAmountKopecks),
			})
		}
	}
	for _, issue := range issues {
		if issue.Status == domain.IssueOpen {
			out.OpenIssueCount++
			if issue.Severity == domain.SeverityHigh {
				out.HighSeverityOpenCount++
			}
			if len(out.OpenIssues.Items) < limit {
				issue.CreatedBy = nil
				out.OpenIssues.Items = append(out.OpenIssues.Items, issue)
			}
		} else {
			out.ResolvedIssueCount++
		}
	}
	out.OpenIssues.HasMore = out.OpenIssueCount > len(out.OpenIssues.Items)
	for _, warranty := range warranties {
		if warranty.Expired {
			out.ExpiredWarranties++
		} else {
			out.ActiveWarranties++
		}
	}
	return out, nil
}
