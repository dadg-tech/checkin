package garagemcp

import (
	"context"
	"errors"
	"log/slog"
	"math/big"
	"slices"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type readCarInput struct {
	CarID *domain.CarID `json:"carId,omitempty" jsonschema:"ID of a car you can access. Omit to use the first active car."`
}

func (in readCarInput) requestedCar() *domain.CarID { return in.CarID }

type readListInput struct {
	readCarInput
	Limit *int `json:"limit,omitempty" jsonschema:"Number of records to return, 1–100. Default 50."`
}

func (in readListInput) limit() (int, error) {
	if in.Limit == nil {
		return 50, nil
	}
	if *in.Limit < 1 || *in.Limit > 100 {
		return 0, &domain.ValidationError{Field: "limit", Message: "must be between 1 and 100"}
	}
	return *in.Limit, nil
}

type readDatesInput struct {
	readListInput
	From string `json:"from,omitempty" jsonschema:"First date, YYYY-MM-DD, inclusive."`
	To   string `json:"to,omitempty" jsonschema:"Last date, YYYY-MM-DD, inclusive."`
}

func (in readDatesInput) validate() (int, error) {
	if in.From != "" {
		if err := domain.ValidateDate("from", in.From); err != nil {
			return 0, err
		}
	}
	if in.To != "" {
		if err := domain.ValidateDate("to", in.To); err != nil {
			return 0, err
		}
		if in.To < in.From {
			return 0, &domain.ValidationError{Field: "to", Message: "must not be earlier than from"}
		}
	}
	return in.limit()
}

type readPage[T any] struct {
	Items   []T  `json:"items"`
	HasMore bool `json:"hasMore"`
}

func readTool(name, title, description string) *mcp.Tool {
	openWorld, destructive := false, false
	return &mcp.Tool{
		Meta: appMeta(name),
		Name: name, Title: title, Description: description,
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, DestructiveHint: &destructive, OpenWorldHint: &openWorld},
	}
}

func readError(tool string, err error) error {
	var invalid *domain.ValidationError
	if err == nil || errors.As(err, &invalid) {
		return err
	}
	if errors.Is(err, store.ErrCarForbidden) {
		return errors.New("only the garage owner can do that")
	}
	slog.Error("mcp read tool failed", "tool", tool, "error", err)
	return errors.New("failed to read garage data")
}

func addCarRead[In interface{ requestedCar() *domain.CarID }, Out any](
	server *mcp.Server, a *adapter, tool *mcp.Tool,
	load func(context.Context, garageCarReadStore, In) (Out, error),
) {
	mcp.AddTool(server, tool, func(ctx context.Context, _ *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Out, error) {
		car, err := a.carReadStore(ctx, in.requestedCar(), tool.Name)
		if err != nil {
			var zero Out
			return nil, zero, err
		}
		out, err := load(ctx, car, in)
		return nil, out, readError(tool.Name, err)
	})
}

func (a *adapter) registerReadTools(server *mcp.Server) {
	addCarRead(server, a, readTool("get_car", "Get car",
		"Read vehicle details and the latest odometer reading. A null odometerUpdatedAt means no reading."), readCar)
	addCarRead(server, a, readTool("get_summary", "Summarize costs",
		"Read totals for a month, year or all time. Monthly summaries include the live three-month average maintenance reserve and the current month's spending norm when available: regular run-rate expenses plus the maintenance reserve, with regular, reserve, one-off and total components. Money is in exact integer kopeck strings."), readSummary)
	addCarRead(server, a, readTool("get_expenses", "Find expenses",
		"Find expenses, newest first. Narrow the date range if hasMore. Amounts are integer kopeck strings and fuel volume is in milliliters."), readExpenses)
	addCarRead(server, a, readTool("get_maintenance", "Get maintenance schedule",
		"Read service and document deadlines, most urgent first. Estimated dates are forecasts. Cost strings use hundredths of currency. For example, 12550 with currency EUR means EUR 125.50."), readMaintenance)
	addCarRead(server, a, readTool("get_service_history", "Find completed work",
		"Search service, repair and document records, newest first. Narrow the date range if hasMore. Costs are integer kopeck strings."), readServiceHistory)
	addCarRead(server, a, readTool("get_fuel_stats", "Get fuel statistics",
		"Read the latest full-tank interval and fuel price, plus history points, newest first. Dates filter points only, defaulting to the last year. Limit applies per series. Prices are integer kopeck strings."), readFuelStats)
	addCarRead(server, a, readTool("get_issues", "List vehicle issues",
		"List open and resolved vehicle issues, open first."), readIssues)
}

func (a *adapter) registerPassportTool(server *mcp.Server) {
	addCarRead(server, a, readTool("get_car_passport", "Get vehicle passport", "Read the full structured passport: VIN, plate, engine, trim, color, production date, country, ownership details, insurance policies and custom rows. Requires passport scope."),
		func(ctx context.Context, car garageCarReadStore, _ readCarInput) (mcpCarPassport, error) {
			passport, err := car.CarPassport(ctx)
			return passportForMCP(passport), err
		})
}

type listedCar struct {
	ID                domain.CarID `json:"id"`
	Name              string       `json:"name"`
	Currency          string       `json:"currency"`
	ArchivedAt        *string      `json:"archivedAt"`
	OnboardingPending bool         `json:"onboardingPending,omitempty"`
	AccessRole        string       `json:"accessRole,omitempty"`
	OwnerDisplayName  string       `json:"ownerDisplayName,omitempty"`
}

type carList struct {
	Items []listedCar `json:"items"`
}

func (a *adapter) listCars(ctx context.Context, includeOwner bool) (carList, error) {
	userID, ok := ctx.Value(authenticatedUserKey{}).(domain.UserID)
	if !ok {
		return carList{}, errors.New("authentication required")
	}
	cars, err := a.store.Cars(ctx, userID)
	if err != nil {
		return carList{}, readError("list_cars", err)
	}
	out := carList{Items: make([]listedCar, 0, len(cars))}
	grant := carGrant(ctx)
	for _, c := range cars {
		if !grant.Allows(c.ID) || (grant.TokenID != 0 && c.AccessRole != domain.RoleOwner) {
			continue
		}
		item := listedCar{
			ID:                c.ID,
			Name:              c.Name,
			Currency:          c.Currency,
			ArchivedAt:        c.ArchivedAt,
			OnboardingPending: c.OnboardingPending && c.ArchivedAt == nil,
			AccessRole:        string(c.AccessRole),
		}
		if includeOwner {
			item.OwnerDisplayName = c.OwnerDisplayName
		}
		out.Items = append(out.Items, item)
	}
	return out, nil
}

type carDetails struct {
	ID                int64   `json:"id"`
	Name              string  `json:"name"`
	Spec              string  `json:"spec"`
	OdometerKm        int64   `json:"odometerKm"`
	OdometerUpdatedAt *string `json:"odometerUpdatedAt"`
	ArchivedAt        *string `json:"archivedAt"`
	Currency          string  `json:"currency"`
}

func readCar(ctx context.Context, car garageCarReadStore, _ readCarInput) (carDetails, error) {
	c, err := car.Car(ctx)
	if err != nil {
		return carDetails{}, err
	}
	return carDetails{c.ID, c.Name, c.Spec, c.OdometerKm, c.OdometerUpdatedAt, c.ArchivedAt, c.Currency}, nil
}

// JSON numbers can lose integer precision in MCP clients, even for individual expenses.
func kopecks(k *domain.Kopecks) *string {
	if k == nil {
		return nil
	}
	return new(strconv.FormatInt(int64(*k), 10))
}

func totalKopecks(k *big.Int) *string {
	if k == nil {
		return nil
	}
	return new(k.String())
}

type summaryInput struct {
	readCarInput
	Month  string               `json:"month,omitempty" jsonschema:"YYYY-MM, default current month. For year, use any month of that year."`
	Period domain.SummaryPeriod `json:"period,omitempty" jsonschema:"month (default), year or all."`
}

type categoryTotals struct {
	domain.CategorySummary
	TotalKopecks string `json:"totalKopecks"`
}

type costSummary struct {
	Period                    domain.SummaryPeriod `json:"period"`
	Month                     string               `json:"month"`
	TotalKopecks              string               `json:"totalKopecks"`
	EntryCount                int64                `json:"entryCount"`
	FuelCount                 int64                `json:"fuelCount"`
	TotalLiters               float64              `json:"totalLiters"`
	DistanceKm                *int64               `json:"distanceKm"`
	CostPerKmKopecks          *string              `json:"costPerKmKopecks"`
	CostPerDayKopecks         *string              `json:"costPerDayKopecks"`
	ByCategory                []categoryTotals     `json:"byCategory"`
	MonthlyReserveKopecks     *string              `json:"monthlyReserveKopecks,omitempty"`
	MonthlyNormKopecks        *string              `json:"monthlyNormKopecks,omitempty"`
	MonthlyNormRegularKopecks *string              `json:"monthlyNormRegularKopecks,omitempty"`
	MonthlyNormReserveKopecks *string              `json:"monthlyNormReserveKopecks,omitempty"`
	MonthlyNormOneOffKopecks  *string              `json:"monthlyNormOneOffKopecks,omitempty"`
}

func readSummary(ctx context.Context, car garageCarReadStore, in summaryInput) (costSummary, error) {
	if in.Month == "" {
		in.Month = domain.CurrentMonth()
	}
	switch in.Period {
	case "":
		in.Period = domain.SummaryMonth
	case domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll:
	default:
		return costSummary{}, &domain.ValidationError{Field: "period", Message: "expected month, year or all"}
	}
	s, err := car.SummaryForPeriod(ctx, in.Month, in.Period)
	if err != nil {
		return costSummary{}, err
	}
	out := costSummary{
		Period: in.Period, Month: s.Month, TotalKopecks: s.TotalKopecks.String(), EntryCount: s.EntryCount,
		FuelCount: s.FuelCount, TotalLiters: s.TotalLiters, DistanceKm: s.DistanceKm,
		CostPerKmKopecks: totalKopecks(s.CostPerKmKopecks), CostPerDayKopecks: totalKopecks(s.CostPerDayKopecks),
		ByCategory: make([]categoryTotals, 0, len(s.ByCategory)),
	}
	if s.Forecast != nil && len(s.Forecast.Entries) > s.Forecast.UnknownCount {
		out.MonthlyReserveKopecks = totalKopecks(s.Forecast.MonthlyReserveKopecks)
	}
	if s.MonthlyNorm != nil {
		out.MonthlyNormKopecks = totalKopecks(s.MonthlyNorm.TotalKopecks)
		out.MonthlyNormRegularKopecks = totalKopecks(s.MonthlyNorm.RegularKopecks)
		out.MonthlyNormReserveKopecks = totalKopecks(s.MonthlyNorm.ReserveKopecks)
		out.MonthlyNormOneOffKopecks = totalKopecks(s.MonthlyNorm.OneOffKopecks)
	}
	for _, group := range s.ByCategory {
		out.ByCategory = append(out.ByCategory, categoryTotals{group, group.TotalKopecks.String()})
	}
	return out, nil
}

type historyInput struct {
	readDatesInput
	Query string `json:"query,omitempty" jsonschema:"Case-insensitive substring, up to 120 characters."`
}

func (in historyInput) filter(scope domain.SearchScope) (domain.SearchFilter, error) {
	limit, err := in.validate()
	if err != nil {
		return domain.SearchFilter{}, err
	}
	query := strings.TrimSpace(in.Query)
	if err := domain.ValidateLength("query", query, 120); err != nil {
		return domain.SearchFilter{}, err
	}
	// One extra row distinguishes a complete answer from a truncated search.
	return domain.SearchFilter{Scope: scope, Query: query, From: in.From, To: in.To, Limit: limit + 1}, nil
}

type expensesInput struct {
	historyInput
	Category *domain.Category `json:"category,omitempty" jsonschema:"fuel, service, wash, parking, insurance, tires or other."`
}

type expenseLineItem struct {
	Kind             string  `json:"kind"`
	Name             string  `json:"name"`
	Quantity         float64 `json:"quantity"`
	Unit             string  `json:"unit,omitempty"`
	UnitPriceKopecks *string `json:"unitPriceKopecks,omitempty"`
	AmountKopecks    string  `json:"amountKopecks"`
}

type expenseEntry struct {
	domain.Expense
	Amount    string            `json:"amountKopecks"`
	LitersML  *int64            `json:"litersMl"`
	LineItems []expenseLineItem `json:"lineItems"`
}

func projectExpenseLineItems(items []domain.ExpenseLineItem) []expenseLineItem {
	out := make([]expenseLineItem, 0, len(items))
	for _, item := range items {
		out = append(out, expenseLineItem{
			Kind: item.Kind, Name: item.Name, Quantity: item.Quantity, Unit: item.Unit,
			UnitPriceKopecks: kopecks(item.UnitPriceKopecks),
			AmountKopecks:    strconv.FormatInt(int64(item.AmountKopecks), 10),
		})
	}
	return out
}

func readExpenses(ctx context.Context, car garageCarReadStore, in expensesInput) (readPage[expenseEntry], error) {
	var out readPage[expenseEntry]
	f, err := in.filter(domain.SearchExpenses)
	if err != nil {
		return out, err
	}
	if in.Category != nil && !in.Category.Valid() {
		return out, &domain.ValidationError{Field: "category", Message: "unsupported category"}
	}
	f.Category = in.Category
	result, err := car.Search(ctx, f)
	if err != nil {
		return out, err
	}
	out.HasMore = len(result.Expenses) == f.Limit
	out.Items = make([]expenseEntry, 0, len(result.Expenses))
	for _, e := range result.Expenses[:min(len(result.Expenses), f.Limit-1)] {
		out.Items = append(out.Items, expenseEntry{
			Expense: e, Amount: strconv.FormatInt(int64(e.Amount), 10), LitersML: e.LitersML,
			LineItems: projectExpenseLineItems(e.LineItems),
		})
	}
	return out, nil
}

type serviceEntry struct {
	domain.ServiceLog
	Amount *string `json:"amountKopecks"`
}

func readServiceHistory(ctx context.Context, car garageCarReadStore, in historyInput) (readPage[serviceEntry], error) {
	var out readPage[serviceEntry]
	f, err := in.filter(domain.SearchServiceLogs)
	if err != nil {
		return out, err
	}
	result, err := car.Search(ctx, f)
	if err != nil {
		return out, err
	}
	out.HasMore = len(result.ServiceLogs) == f.Limit
	out.Items = make([]serviceEntry, 0, len(result.ServiceLogs))
	for _, log := range result.ServiceLogs[:min(len(result.ServiceLogs), f.Limit-1)] {
		log.CreatedBy = nil
		out.Items = append(out.Items, serviceEntry{log, kopecks(log.Amount)})
	}
	return out, nil
}

type maintenanceEntry struct {
	domain.MaintenanceItem
	ExpectedAmountKopecks *string `json:"expectedAmountKopecks"`
	LastAmountKopecks     *string `json:"lastAmountKopecks"`
}

type maintenanceList struct {
	Currency string `json:"currency"`
	readPage[maintenanceEntry]
	OdometerKm        int64   `json:"odometerKm"`
	OdometerUpdatedAt *string `json:"odometerUpdatedAt"`
}

func readMaintenance(ctx context.Context, car garageCarReadStore, in readListInput) (maintenanceList, error) {
	var out maintenanceList
	limit, err := in.limit()
	if err != nil {
		return out, err
	}
	c, items, err := car.Maintenance(ctx, domain.Today())
	if err != nil {
		return out, err
	}
	out.Currency = c.Currency
	out.OdometerKm, out.OdometerUpdatedAt = c.OdometerKm, c.OdometerUpdatedAt
	out.HasMore = len(items) > limit
	out.Items = make([]maintenanceEntry, 0, min(limit, len(items)))
	for _, item := range items[:min(limit, len(items))] {
		if c.OdometerUpdatedAt == nil {
			item.KmRemaining = nil
		}
		item.CreatedBy = nil
		out.Items = append(out.Items, maintenanceEntry{item, kopecks(item.ExpectedAmountKopecks), kopecks(item.LastAmountKopecks)})
	}
	return out, nil
}

type fuelPrice struct {
	domain.FuelPricePoint
	PricePerLiterKopecks string `json:"pricePerLiterKopecks"`
}

type fuelStatistics struct {
	AvgLitersPer100Km        *float64                      `json:"avgLitersPer100Km"`
	LastPricePerLiterKopecks *string                       `json:"lastPricePerLiterKopecks"`
	Prices                   []fuelPrice                   `json:"prices"`
	Consumption              []domain.FuelConsumptionPoint `json:"consumption"`
	HasMore                  bool                          `json:"hasMore"`
}

func readFuelStats(ctx context.Context, car garageCarReadStore, in readDatesInput) (fuelStatistics, error) {
	var out fuelStatistics
	if in.To == "" {
		in.To = domain.Today()
	}
	limit, err := in.validate()
	if err != nil {
		return out, err
	}
	if in.From == "" {
		in.From = max("0001-01-01", domain.AddCalendarDays(domain.AddCalendarMonths(in.To, -12), 1))
	}
	c, err := car.Car(ctx)
	if err != nil {
		return out, err
	}
	history, err := car.FuelHistory(ctx, in.From, in.To)
	if err != nil {
		return out, err
	}
	out.AvgLitersPer100Km, out.LastPricePerLiterKopecks = c.FuelStats.AvgLitersPer100Km, totalKopecks(c.FuelStats.LastPricePerLiterKopecks)
	out.HasMore = len(history.Prices) > limit || len(history.Consumption) > limit
	slices.Reverse(history.Prices)
	slices.Reverse(history.Consumption)
	out.Prices = make([]fuelPrice, 0, min(limit, len(history.Prices)))
	for _, point := range history.Prices[:min(limit, len(history.Prices))] {
		out.Prices = append(out.Prices, fuelPrice{point, point.PricePerLiterKopecks.String()})
	}
	out.Consumption = history.Consumption[:min(limit, len(history.Consumption))]
	return out, nil
}

type issuesInput struct {
	readListInput
	Status string `json:"status,omitempty" jsonschema:"open, resolved or all (default)."`
}

func readIssues(ctx context.Context, car garageCarReadStore, in issuesInput) (readPage[domain.CarIssue], error) {
	var out readPage[domain.CarIssue]
	limit, err := in.limit()
	if err != nil {
		return out, err
	}
	items, err := car.Issues(ctx, in.Status)
	if err != nil {
		return out, err
	}
	out.HasMore = len(items) > limit
	out.Items = items[:min(limit, len(items))]
	return out, nil
}
