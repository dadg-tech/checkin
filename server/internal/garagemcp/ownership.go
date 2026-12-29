package garagemcp

import (
	"context"
	"math/big"
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func (a *adapter) registerOwnership(server *mcp.Server) {
	addCarRead(server, a, readTool("get_ownership_cost", "Total cost of ownership",
		"Read total cost of ownership for a period: cash fuel, wash, parking/tolls and one-off costs, accrued maintenance, insurance/documents and linked tire wear, plus optional saved market price change. Period defaults to all. Money is in exact kopeck strings. Safe fields only."), readOwnershipCost)
	addCarRead(server, a, readTool("get_cost_per_km", "Cost per kilometer",
		"Compare TCO and cash cost per kilometer over a period. Per-kilometer values are null unless two odometer readings show distance growth. Money is in exact kopeck strings. Period defaults to all."), readCostPerKm)
	addCarRead(server, a, readTool("get_expense_forecast", "Forecast expenses",
		"Read the current month's spending norm (recurring median plus annual costs divided by twelve and a separate reserve), the live three-month maintenance forecast and its monthly breakdown. Unknown-price jobs are counted, not estimated. Money is in kopeck strings."), readExpenseForecast)
	addCarRead(server, a, readTool("get_maintenance_forecast", "Forecast maintenance",
		"Read upcoming maintenance deadlines and the live three-month cost forecast with monthly reserve. Estimated mileage dates are forecasts; unknown costs are counted separately. Limit applies to plan items."), readMaintenanceForecast)
	addCarRead(server, a, readTool("get_vehicle_health", "Vehicle health summary",
		"Read current odometer, overdue/due-soon maintenance counts, open issues and warranty counts with bounded lists. Maintenance cost strings use hundredths of car.currency. Does not diagnose faults or read VIN/passport. Limit applies per list."), readVehicleHealth)
	addCarRead(server, a, readTool("get_car_timeline", "Car timeline",
		"Read one unified chronology of expenses, service logs, odometer readings, issues, inspections and tire changeovers for a calendar year, newest first. Defaults to the latest year with history; use offset to continue. Limit is 1–100, default 50."), readCarTimeline)
	addCarRead(server, a, readTool("get_ownership_report", "Ownership sale report",
		"Read a bounded report for preparing a sale: safe car details, ownership cost, cash summary, recent works, upcoming maintenance, open issues, warranty counts and saved market valuation/depreciation. Never includes VIN, plate or passport fields."), readOwnershipReport)
	mcp.AddTool(server, readTool("compare_ownership", "Compare ownership costs",
		"Compare TCO for up to 10 accessible cars. Pass unique carIds or omit them to compare up to limit accessible cars (default 5, max 10). Period defaults to all; money is in kopeck strings."), a.compareOwnership)
	addCarRead(server, a, readTool("get_depreciation", "Market depreciation",
		"Estimate market value change over a period from the saved monthly valuation: matching endpoint months or the latest completed-month trend for the current open month. Positive amountKopecks is a loss added to ownership cost; negative is growth. Stale caches are rejected."), readDepreciation)
	addGaragePrompt(server, "prepare_sale_report", "Подготовь отчёт к продаже",
		"Вызови get_ownership_report для выбранной машины. Укажи пробег, подтверждённые работы, состав расходов, стоимость километра и рыночную оценку. Отделяй факты от прогноза и амортизации, отметь неизвестные суммы и не выдумывай данные. Не включай VIN, госномер и поля паспорта, если пользователь явно не попросил и у тебя нет доступа passport.")
}

type ownershipPeriod struct {
	Month  string               `json:"month,omitempty" jsonschema:"Calendar month YYYY-MM for month or year periods, default current month. Ignored for all."`
	Period domain.SummaryPeriod `json:"period,omitempty" jsonschema:"month, year or all (default all)."`
}

func (in ownershipPeriod) resolve() (string, domain.SummaryPeriod, error) {
	period := in.Period
	switch period {
	case "":
		period = domain.SummaryAll
	case domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll:
	default:
		return "", "", &domain.ValidationError{Field: "period", Message: "expected month, year or all"}
	}
	month := in.Month
	if month == "" {
		month = domain.CurrentMonth()
	}
	if _, err := domain.ParseMonth(month); err != nil {
		return "", "", err
	}
	return month, period, nil
}

type ownershipCostInput struct {
	readCarInput
	ownershipPeriod
	IncludeDepreciation bool `json:"includeDepreciation,omitempty" jsonschema:"Include the saved market price change in TCO total when available. Default false."`
}

type depreciationInput struct {
	readCarInput
	ownershipPeriod
}

type ownershipMarketChange struct {
	AmountKopecks     string `json:"amountKopecks"`
	FromMonth         string `json:"fromMonth"`
	ThroughMonth      string `json:"throughMonth"`
	StartPriceKopecks string `json:"startPriceKopecks"`
	EndPriceKopecks   string `json:"endPriceKopecks"`
	Projected         bool   `json:"projected"`
}

type ownershipCostView struct {
	From                string  `json:"from"`
	Through             string  `json:"through"`
	Days                int64   `json:"days"`
	DistanceKm          *int64  `json:"distanceKm"`
	FuelWashKopecks     string  `json:"fuelWashKopecks"`
	ParkingKopecks      string  `json:"parkingKopecks"`
	OtherKopecks        string  `json:"otherKopecks"`
	RunningKopecks      string  `json:"runningKopecks"`
	MaintenanceKopecks  string  `json:"maintenanceKopecks"`
	ServiceKopecks      string  `json:"serviceKopecks"`
	InsuranceKopecks    string  `json:"insuranceKopecks"`
	TiresKopecks        string  `json:"tiresKopecks"`
	TireSets            int     `json:"tireSets"`
	TireMileageMissing  bool    `json:"tireMileageMissing"`
	MarketChangeKopecks *string `json:"marketChangeKopecks"`
	TotalKopecks        string  `json:"totalKopecks"`
	CostPerKmKopecks    *string `json:"costPerKmKopecks"`
	CostPerDayKopecks   *string `json:"costPerDayKopecks"`
}

type ownershipSnapshot struct {
	Summary        domain.Summary
	Watch          *store.MarketWatch
	WatchView      *marketWatch
	Stale          bool
	Change         *domain.MarketValueChange
	MarketIncluded bool
	Cost           *ownershipCostView
}

func bigString(value *big.Int) string {
	if value == nil {
		return "0"
	}
	return value.String()
}

func marketChangeView(change *domain.MarketValueChange) *ownershipMarketChange {
	if change == nil {
		return nil
	}
	return &ownershipMarketChange{
		AmountKopecks: bigString(change.AmountKopecks),
		FromMonth:     change.FromMonth, ThroughMonth: change.ThroughMonth,
		StartPriceKopecks: strconv.FormatInt(change.StartPriceKopecks, 10),
		EndPriceKopecks:   strconv.FormatInt(change.EndPriceKopecks, 10),
		Projected:         change.Projected,
	}
}

func ownershipCostViewFrom(cost *domain.OwnershipCost, change *domain.MarketValueChange, includeMarket bool) *ownershipCostView {
	if cost == nil {
		return nil
	}
	var priceChange *big.Int
	var includedChange *string
	if includeMarket && change != nil && change.AmountKopecks != nil {
		priceChange = change.AmountKopecks
		includedChange = totalKopecks(change.AmountKopecks)
	}
	rates := domain.OwnershipCostRates(cost, priceChange)
	var distance *int64
	if cost.DistanceKm != nil {
		km := *cost.DistanceKm
		distance = &km
	}
	return &ownershipCostView{
		From: cost.From, Through: cost.Through, Days: cost.Days, DistanceKm: distance,
		FuelWashKopecks: bigString(cost.FuelWashKopecks), ParkingKopecks: bigString(cost.ParkingKopecks), OtherKopecks: bigString(cost.OtherKopecks),
		RunningKopecks: bigString(rates.RunningKopecks), MaintenanceKopecks: bigString(rates.MaintenanceKopecks),
		ServiceKopecks: bigString(cost.ServiceKopecks), InsuranceKopecks: bigString(cost.InsuranceKopecks),
		TiresKopecks: bigString(cost.TiresKopecks), TireSets: cost.TireSets, TireMileageMissing: cost.TireMileageMissing,
		MarketChangeKopecks: includedChange, TotalKopecks: bigString(rates.TotalKopecks),
		CostPerKmKopecks: totalKopecks(rates.CostPerKmKopecks), CostPerDayKopecks: totalKopecks(rates.CostPerDayKopecks),
	}
}

func marketWatchView(watch *store.MarketWatch, stale bool) *marketWatch {
	if watch == nil {
		return nil
	}
	out := &marketWatch{
		Model: watch.Model, Year: watch.Year, UpdatedAt: watch.UpdatedAt.Format(time.RFC3339Nano),
		Stale: stale, SourceURL: market.SourceURL(watch.Model.ID, watch.Year),
		Months: make([]marketMonth, 0, len(watch.Months)),
	}
	for _, point := range watch.Months {
		out.Months = append(out.Months, marketMonth{point, strconv.FormatInt(point.PriceKopecks, 10)})
	}
	return out
}

func loadOwnershipSnapshot(ctx context.Context, car garageCarReadStore, month string, period domain.SummaryPeriod, includeMarket bool) (ownershipSnapshot, error) {
	summary, err := car.SummaryForPeriod(ctx, month, period)
	if err != nil {
		return ownershipSnapshot{}, err
	}
	snapshot := ownershipSnapshot{Summary: summary, MarketIncluded: includeMarket}
	watch, err := car.MarketWatch(ctx)
	if err != nil {
		return ownershipSnapshot{}, err
	}
	if watch != nil {
		snapshot.Watch = watch
		snapshot.Stale = time.Since(watch.UpdatedAt) >= 24*time.Hour
		snapshot.WatchView = marketWatchView(watch, snapshot.Stale)
		if summary.OwnershipCost != nil && !snapshot.Stale {
			quotes := make([]domain.MarketValueQuote, 0, len(watch.Months))
			for _, point := range watch.Months {
				quotes = append(quotes, domain.MarketValueQuote{Month: point.Month, PriceKopecks: point.PriceKopecks})
			}
			snapshot.Change = domain.OwnershipMarketChange(summary.OwnershipCost, false, domain.CurrentMonth(), quotes)
		}
	}
	snapshot.MarketIncluded = includeMarket && snapshot.Change != nil
	snapshot.Cost = ownershipCostViewFrom(summary.OwnershipCost, snapshot.Change, snapshot.MarketIncluded)
	return snapshot, nil
}

func depreciationReason(cost *domain.OwnershipCost, watch *store.MarketWatch, stale bool, change *domain.MarketValueChange) string {
	switch {
	case cost == nil:
		return "no_tracking_data"
	case watch == nil:
		return "no_saved_valuation"
	case stale:
		return "stale_valuation"
	case change == nil:
		return "insufficient_quotes"
	default:
		return ""
	}
}

type cashSummaryView struct {
	TotalKopecks      string  `json:"totalKopecks"`
	EntryCount        int64   `json:"entryCount"`
	FuelCount         int64   `json:"fuelCount"`
	ServiceVisitCount int64   `json:"serviceVisitCount"`
	TotalLiters       float64 `json:"totalLiters"`
	DistanceKm        *int64  `json:"distanceKm"`
	CostPerKmKopecks  *string `json:"costPerKmKopecks"`
	CostPerDayKopecks *string `json:"costPerDayKopecks"`
}

func cashSummaryViewFrom(summary domain.Summary) cashSummaryView {
	return cashSummaryView{
		TotalKopecks: bigString(summary.TotalKopecks), EntryCount: summary.EntryCount,
		FuelCount: summary.FuelCount, ServiceVisitCount: summary.ServiceVisitCount,
		TotalLiters: summary.TotalLiters, DistanceKm: summary.DistanceKm,
		CostPerKmKopecks: totalKopecks(summary.CostPerKmKopecks), CostPerDayKopecks: totalKopecks(summary.CostPerDayKopecks),
	}
}

type ownershipCostResult struct {
	Period            domain.SummaryPeriod   `json:"period"`
	Month             string                 `json:"month"`
	Currency          string                 `json:"currency"`
	TrackingStartedOn *string                `json:"trackingStartedOn"`
	CashTotalKopecks  string                 `json:"cashTotalKopecks"`
	EntryCount        int64                  `json:"entryCount"`
	OwnershipCost     *ownershipCostView     `json:"ownershipCost"`
	MarketChange      *ownershipMarketChange `json:"marketChange"`
	MarketIncluded    bool                   `json:"marketIncluded"`
}

func readOwnershipCost(ctx context.Context, car garageCarReadStore, in ownershipCostInput) (ownershipCostResult, error) {
	month, period, err := in.resolve()
	if err != nil {
		return ownershipCostResult{}, err
	}
	snapshot, err := loadOwnershipSnapshot(ctx, car, month, period, in.IncludeDepreciation)
	if err != nil {
		return ownershipCostResult{}, err
	}
	return ownershipCostResult{
		Period: period, Month: snapshot.Summary.Month, Currency: "RUB",
		TrackingStartedOn: snapshot.Summary.TrackingStartedOn,
		CashTotalKopecks:  bigString(snapshot.Summary.TotalKopecks), EntryCount: snapshot.Summary.EntryCount,
		OwnershipCost: snapshot.Cost, MarketChange: marketChangeView(snapshot.Change),
		MarketIncluded: snapshot.MarketIncluded,
	}, nil
}

type costPerKmResult struct {
	Period            domain.SummaryPeriod   `json:"period"`
	Month             string                 `json:"month"`
	Currency          string                 `json:"currency"`
	From              string                 `json:"from"`
	Through           string                 `json:"through"`
	Days              int64                  `json:"days"`
	DistanceKm        *int64                 `json:"distanceKm"`
	CostPerKmKopecks  *string                `json:"costPerKmKopecks"`
	CostPerDayKopecks *string                `json:"costPerDayKopecks"`
	Cash              cashSummaryView        `json:"cash"`
	OwnershipCost     *ownershipCostView     `json:"ownershipCost"`
	MarketChange      *ownershipMarketChange `json:"marketChange"`
	MarketIncluded    bool                   `json:"marketIncluded"`
}

func readCostPerKm(ctx context.Context, car garageCarReadStore, in ownershipCostInput) (costPerKmResult, error) {
	month, period, err := in.resolve()
	if err != nil {
		return costPerKmResult{}, err
	}
	snapshot, err := loadOwnershipSnapshot(ctx, car, month, period, in.IncludeDepreciation)
	if err != nil {
		return costPerKmResult{}, err
	}
	out := costPerKmResult{
		Period: period, Month: snapshot.Summary.Month, Currency: "RUB",
		Cash: cashSummaryViewFrom(snapshot.Summary), OwnershipCost: snapshot.Cost,
		MarketChange: marketChangeView(snapshot.Change), MarketIncluded: snapshot.MarketIncluded,
	}
	if snapshot.Summary.OwnershipCost != nil {
		cost := snapshot.Summary.OwnershipCost
		out.From, out.Through, out.Days, out.DistanceKm = cost.From, cost.Through, cost.Days, cost.DistanceKm
		if snapshot.Cost != nil {
			out.CostPerKmKopecks, out.CostPerDayKopecks = snapshot.Cost.CostPerKmKopecks, snapshot.Cost.CostPerDayKopecks
		}
	}
	return out, nil
}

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

type timelineInput struct {
	readCarInput
	Year   string `json:"year,omitempty" jsonschema:"Calendar year YYYY. Defaults to the latest year with history."`
	Limit  *int   `json:"limit,omitempty" jsonschema:"Events per page, 1–100. Default 50."`
	Offset int    `json:"offset,omitempty" jsonschema:"Events to skip, starting at zero."`
}

func (in timelineInput) validate() (int, error) {
	limit := 50
	if in.Limit != nil {
		if *in.Limit < 1 || *in.Limit > 100 {
			return 0, &domain.ValidationError{Field: "limit", Message: "must be between 1 and 100"}
		}
		limit = *in.Limit
	}
	if in.Offset < 0 {
		return 0, &domain.ValidationError{Field: "offset", Message: "must be non-negative"}
	}
	if in.Year != "" {
		if _, err := domain.ParseMonth(in.Year + "-01"); err != nil {
			return 0, &domain.ValidationError{Field: "year", Message: "expected YYYY"}
		}
	}
	return limit, nil
}

type timelineEventView struct {
	DatePrecision     domain.DatePrecision `json:"datePrecision,omitempty"`
	RefundOfExpenseID *int64               `json:"refundOfExpenseId,omitempty"`
	Type              string               `json:"type"`
	ID                int64                `json:"id"`
	Date              string               `json:"date"`
	Title             string               `json:"title,omitempty"`
	Comment           string               `json:"comment,omitempty"`
	Category          domain.Category      `json:"category,omitempty"`
	Kind              string               `json:"kind,omitempty"`
	Status            string               `json:"status,omitempty"`
	Severity          string               `json:"severity,omitempty"`
	Season            string               `json:"season,omitempty"`
	Source            string               `json:"source,omitempty"`
	AmountKopecks     *string              `json:"amountKopecks,omitempty"`
	OdometerKm        *int64               `json:"odometerKm,omitempty"`
	LitersMl          *int64               `json:"litersMl,omitempty"`
	ExpenseID         *int64               `json:"expenseId,omitempty"`
	ItemCount         int                  `json:"itemCount,omitempty"`
	FailedCount       int                  `json:"failedCount,omitempty"`
}

type timelinePageView struct {
	Year           string              `json:"year"`
	AvailableYears []string            `json:"availableYears"`
	Total          int                 `json:"total"`
	Limit          int                 `json:"limit"`
	Offset         int                 `json:"offset"`
	HasMore        bool                `json:"hasMore"`
	Items          []timelineEventView `json:"items"`
}

func readCarTimeline(ctx context.Context, car garageCarReadStore, in timelineInput) (timelinePageView, error) {
	limit, err := in.validate()
	if err != nil {
		return timelinePageView{}, err
	}
	page, err := car.TimelinePage(ctx, in.Year, limit, in.Offset)
	if err != nil {
		return timelinePageView{}, err
	}
	out := timelinePageView{
		Year: page.Year, AvailableYears: append([]string{}, page.AvailableYears...),
		Total: page.Total, Limit: limit, Offset: in.Offset, HasMore: page.HasMore,
		Items: make([]timelineEventView, 0, len(page.Items)),
	}
	for _, event := range page.Items {
		out.Items = append(out.Items, timelineEventView{
			DatePrecision: event.DatePrecision, RefundOfExpenseID: event.RefundOfExpenseID,
			Type: event.Type, ID: event.ID, Date: event.Date, Title: event.Title, Comment: event.Comment,
			Category: event.Category, Kind: event.Kind, Status: event.Status, Severity: event.Severity,
			Season: event.Season, Source: event.Source, AmountKopecks: kopecks(event.Amount),
			OdometerKm: event.OdometerKm, LitersMl: event.LitersML, ExpenseID: event.ExpenseID,
			ItemCount: event.ItemCount, FailedCount: event.FailedCount,
		})
	}
	return out, nil
}

type ownershipReport struct {
	AsOf               string                     `json:"asOf"`
	Currency           string                     `json:"currency"`
	Car                carDetails                 `json:"car"`
	Period             domain.SummaryPeriod       `json:"period"`
	Month              string                     `json:"month"`
	Cash               cashSummaryView            `json:"cash"`
	OwnershipCost      *ownershipCostView         `json:"ownershipCost"`
	Market             *marketWatch               `json:"market"`
	Depreciation       *ownershipMarketChange     `json:"depreciation"`
	DepreciationReason string                     `json:"depreciationReason,omitempty"`
	MarketIncluded     bool                       `json:"marketIncluded"`
	OverdueCount       int                        `json:"overdueCount"`
	DueSoonCount       int                        `json:"dueSoonCount"`
	Maintenance        readPage[maintenanceEntry] `json:"maintenance"`
	OpenIssueCount     int                        `json:"openIssueCount"`
	OpenIssues         readPage[domain.CarIssue]  `json:"openIssues"`
	ActiveWarranties   int                        `json:"activeWarranties"`
	ExpiredWarranties  int                        `json:"expiredWarranties"`
	RecentWorks        readPage[serviceEntry]     `json:"recentWorks"`
}

func readOwnershipReport(ctx context.Context, car garageCarReadStore, in ownershipCostInput) (ownershipReport, error) {
	month, period, err := in.resolve()
	if err != nil {
		return ownershipReport{}, err
	}
	details, err := readCar(ctx, car, readCarInput{})
	if err != nil {
		return ownershipReport{}, err
	}
	snapshot, err := loadOwnershipSnapshot(ctx, car, month, period, in.IncludeDepreciation)
	if err != nil {
		return ownershipReport{}, err
	}
	today := domain.Today()
	brief, err := readBrief(ctx, car, 5)
	if err != nil {
		return ownershipReport{}, err
	}
	warranties, err := car.Warranties(ctx, today)
	if err != nil {
		return ownershipReport{}, err
	}
	search, err := car.Search(ctx, domain.SearchFilter{Scope: domain.SearchServiceLogs, Limit: 6})
	if err != nil {
		return ownershipReport{}, err
	}
	works := make([]serviceEntry, 0, min(5, len(search.ServiceLogs)))
	for _, log := range search.ServiceLogs[:min(5, len(search.ServiceLogs))] {
		log.CreatedBy = nil
		works = append(works, serviceEntry{ServiceLog: log, Amount: kopecks(log.Amount)})
	}
	out := ownershipReport{
		AsOf: today, Currency: "RUB", Car: details, Period: period, Month: snapshot.Summary.Month,
		Cash: cashSummaryViewFrom(snapshot.Summary), OwnershipCost: snapshot.Cost,
		Market: snapshot.WatchView, Depreciation: marketChangeView(snapshot.Change),
		DepreciationReason: depreciationReason(snapshot.Summary.OwnershipCost, snapshot.Watch, snapshot.Stale, snapshot.Change),
		MarketIncluded:     snapshot.MarketIncluded,
		OverdueCount:       brief.OverdueCount, DueSoonCount: brief.DueSoonCount, Maintenance: brief.Maintenance,
		OpenIssueCount: brief.OpenIssueCount, OpenIssues: brief.OpenIssues,
		RecentWorks: readPage[serviceEntry]{Items: works, HasMore: len(search.ServiceLogs) > 5},
	}
	for _, warranty := range warranties {
		if warranty.Expired {
			out.ExpiredWarranties++
		} else {
			out.ActiveWarranties++
		}
	}
	return out, nil
}

type compareOwnershipInput struct {
	CarIDs              []domain.CarID       `json:"carIds,omitempty" jsonschema:"Optional unique car IDs to compare, at most 10. Omit to compare up to limit accessible cars."`
	Limit               *int                 `json:"limit,omitempty" jsonschema:"Maximum accessible cars when carIds is omitted, 1–10. Default 5."`
	Month               string               `json:"month,omitempty" jsonschema:"Calendar month YYYY-MM for month or year periods, default current month. Ignored for all."`
	Period              domain.SummaryPeriod `json:"period,omitempty" jsonschema:"month, year or all (default all)."`
	IncludeDepreciation bool                 `json:"includeDepreciation,omitempty" jsonschema:"Include saved market price change in each TCO total when available. Default false."`
}

func (in compareOwnershipInput) validate() (string, domain.SummaryPeriod, int, error) {
	month, period, err := ownershipPeriod{Month: in.Month, Period: in.Period}.resolve()
	if err != nil {
		return "", "", 0, err
	}
	limit := 5
	if in.Limit != nil {
		if *in.Limit < 1 || *in.Limit > 10 {
			return "", "", 0, &domain.ValidationError{Field: "limit", Message: "must be between 1 and 10"}
		}
		limit = *in.Limit
	}
	if len(in.CarIDs) > 10 {
		return "", "", 0, &domain.ValidationError{Field: "carIds", Message: "compare at most 10 cars"}
	}
	seen := make(map[domain.CarID]bool, len(in.CarIDs))
	for _, id := range in.CarIDs {
		if id <= 0 {
			return "", "", 0, &domain.ValidationError{Field: "carIds", Message: "car IDs must be positive"}
		}
		if seen[id] {
			return "", "", 0, &domain.ValidationError{Field: "carIds", Message: "car IDs must be unique"}
		}
		seen[id] = true
	}
	return month, period, limit, nil
}

type comparedOwnership struct {
	Car            carDetails             `json:"car"`
	OwnershipCost  *ownershipCostView     `json:"ownershipCost"`
	MarketChange   *ownershipMarketChange `json:"marketChange"`
	MarketIncluded bool                   `json:"marketIncluded"`
}

type compareOwnershipResult struct {
	Period   domain.SummaryPeriod `json:"period"`
	Month    string               `json:"month"`
	Currency string               `json:"currency"`
	HasMore  bool                 `json:"hasMore"`
	Items    []comparedOwnership  `json:"items"`
}

func (a *adapter) compareOwnership(ctx context.Context, _ *mcp.CallToolRequest, in compareOwnershipInput) (*mcp.CallToolResult, compareOwnershipResult, error) {
	month, period, limit, err := in.validate()
	if err != nil {
		return nil, compareOwnershipResult{}, err
	}
	ids := append([]domain.CarID{}, in.CarIDs...)
	hasMore := false
	if len(ids) == 0 {
		cars, err := a.listCars(ctx, false)
		if err != nil {
			return nil, compareOwnershipResult{}, err
		}
		for _, car := range cars.Items {
			if len(ids) >= limit {
				hasMore = true
				break
			}
			ids = append(ids, car.ID)
		}
	}
	out := compareOwnershipResult{
		Period: period, Month: month, Currency: "RUB", HasMore: hasMore,
		Items: make([]comparedOwnership, 0, len(ids)),
	}
	for _, id := range ids {
		car, err := a.carReadStore(ctx, &id, "compare_ownership")
		if err != nil {
			return nil, compareOwnershipResult{}, err
		}
		details, err := readCar(ctx, car, readCarInput{})
		if err != nil {
			return nil, compareOwnershipResult{}, readError("compare_ownership", err)
		}
		snapshot, err := loadOwnershipSnapshot(ctx, car, month, period, in.IncludeDepreciation)
		if err != nil {
			return nil, compareOwnershipResult{}, readError("compare_ownership", err)
		}
		out.Items = append(out.Items, comparedOwnership{
			Car: details, OwnershipCost: snapshot.Cost,
			MarketChange: marketChangeView(snapshot.Change), MarketIncluded: snapshot.MarketIncluded,
		})
	}
	return nil, out, nil
}

type depreciationResult struct {
	Period       domain.SummaryPeriod   `json:"period"`
	Month        string                 `json:"month"`
	Currency     string                 `json:"currency"`
	From         string                 `json:"from"`
	Through      string                 `json:"through"`
	Days         int64                  `json:"days"`
	DistanceKm   *int64                 `json:"distanceKm"`
	Market       *marketWatch           `json:"market"`
	Depreciation *ownershipMarketChange `json:"depreciation"`
	Reason       string                 `json:"reason,omitempty"`
}

func readDepreciation(ctx context.Context, car garageCarReadStore, in depreciationInput) (depreciationResult, error) {
	month, period, err := in.resolve()
	if err != nil {
		return depreciationResult{}, err
	}
	snapshot, err := loadOwnershipSnapshot(ctx, car, month, period, false)
	if err != nil {
		return depreciationResult{}, err
	}
	out := depreciationResult{
		Period: period, Month: snapshot.Summary.Month, Currency: "RUB",
		Market: snapshot.WatchView, Depreciation: marketChangeView(snapshot.Change),
		Reason: depreciationReason(snapshot.Summary.OwnershipCost, snapshot.Watch, snapshot.Stale, snapshot.Change),
	}
	if snapshot.Summary.OwnershipCost != nil {
		out.From = snapshot.Summary.OwnershipCost.From
		out.Through = snapshot.Summary.OwnershipCost.Through
		out.Days = snapshot.Summary.OwnershipCost.Days
		out.DistanceKm = snapshot.Summary.OwnershipCost.DistanceKm
	}
	return out, nil
}
