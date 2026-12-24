package garagemcp

import (
	"context"
	"slices"
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/market"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func (a *adapter) registerInsights(server *mcp.Server) {
	mcp.AddTool(server, readTool("get_garage_overview", "Garage overview",
		"Read accessible cars, active first, with mileage, counts, the three nearest deadlines and three newest open issues per car. Maintenance cost strings use hundredths of that car currency. Use offset to continue."), a.garageOverview)
	addCarRead(server, a, readTool("prepare_service_visit", "Prepare a service visit",
		"Use for maintenance recommendations based on real deadlines and preparing a visit. Do not diagnose faults. Read open issues, symptoms, upcoming maintenance, active warranties and the service map including recent work in logs. Limit applies per section."), readServiceVisit)
	addCarRead(server, a, readTool("get_period_analytics", "Compare spending",
		"Compare a calendar month or inclusive date range with the preceding or specified period. Months always cover all categories for 12 months through the end month. Money is in kopeck strings."), readPeriodAnalytics)
	addCarRead(server, a, readTool("get_symptoms", "Symptom diary",
		"Read the latest notes and recording types, without media files."), readItems(garageCarReadStore.Symptoms))
	addCarRead(server, a, readTool("get_service_map", "Service map",
		"Read vehicle zone assignments, recent work and standalone service expenses. Limit applies separately to logs, standalone expenses and each assignment type. Do not count work and linked payments twice."), readServiceMap)
	addCarRead(server, a, readTool("get_tires", "Tires",
		"Read tire sets and the latest seasonal changeovers. Limit applies to changeovers."), readTires)
	addCarRead(server, a, readTool("get_warranties", "Warranties",
		"Read active and expired warranties, newest first, with date and mileage limits."), readWarranties)
	addCarRead(server, a, readTool("get_parts_plan", "Planned parts",
		"Read the owner's saved parts candidates, newest first. These are not confirmed purchases or verified fitments."), readItems(garageCarReadStore.PartsPlan))
	addCarRead(server, a, readTool("get_inspections", "Inspection history",
		"Read completed checklists and failed item indexes, newest first."), readItems(garageCarReadStore.Inspections))
	addCarRead(server, a, readTool("get_reminders", "Pending reminders",
		"Read unsent one-time reminders including future dates, earliest first."), readReminders)
	addCarRead(server, a, readTool("get_market_valuation", "Saved market valuation",
		"Read cached monthly listing prices for the watched model and year, without refreshing. A null watch means no saved valuation. Prices are Russian market quotes in RUB kopeck strings."), readMarketValuation)
}

func page[T any](items []T, limit int) readPage[T] {
	return readPage[T]{Items: items[:min(limit, len(items))], HasMore: len(items) > limit}
}

func readItems[T any](load func(garageCarReadStore, context.Context) ([]T, error)) func(context.Context, garageCarReadStore, readListInput) (readPage[T], error) {
	return func(ctx context.Context, car garageCarReadStore, in readListInput) (readPage[T], error) {
		limit, err := in.limit()
		if err != nil {
			return readPage[T]{}, err
		}
		items, err := load(car, ctx)
		return page(items, limit), err
	}
}

func readReminders(ctx context.Context, car garageCarReadStore, in readListInput) (readPage[store.PendingReminder], error) {
	limit, err := in.limit()
	if err != nil {
		return readPage[store.PendingReminder]{}, err
	}
	items, err := car.PendingReminders(ctx, limit+1)
	return page(items, limit), err
}

func readWarranties(ctx context.Context, car garageCarReadStore, in readListInput) (readPage[domain.Warranty], error) {
	limit, err := in.limit()
	if err != nil {
		return readPage[domain.Warranty]{}, err
	}
	items, err := car.Warranties(ctx, domain.Today())
	return page(items, limit), err
}

type tireList struct {
	domain.Tires
	HasMore bool `json:"hasMore"`
}

func readTires(ctx context.Context, car garageCarReadStore, in readListInput) (tireList, error) {
	limit, err := in.limit()
	if err != nil {
		return tireList{}, err
	}
	tires, err := car.Tires(ctx)
	if carGrant(ctx).TokenID != 0 {
		for i := range tires.Sets {
			tires.Sets[i].StorageLocation = ""
		}
	}
	changes := page(tires.Changeovers, limit)
	tires.Changeovers = changes.Items
	return tireList{tires, changes.HasMore}, err
}

type marketMonth struct {
	market.Point
	PriceKopecks string `json:"priceKopecks"`
}

type marketWatch struct {
	Currency  string        `json:"currency"`
	Model     market.Model  `json:"model"`
	Year      int           `json:"year"`
	Months    []marketMonth `json:"months"`
	UpdatedAt string        `json:"updatedAt"`
	Stale     bool          `json:"stale"`
	SourceURL string        `json:"sourceUrl"`
}

type marketValuation struct {
	Watch *marketWatch `json:"watch"`
}

func readMarketValuation(ctx context.Context, car garageCarReadStore, _ readCarInput) (marketValuation, error) {
	w, err := car.MarketWatch(ctx)
	if err != nil || w == nil {
		return marketValuation{}, err
	}
	out := marketWatch{
		Currency: "RUB", Model: w.Model, Year: w.Year, UpdatedAt: w.UpdatedAt.Format(time.RFC3339Nano),
		Stale: time.Since(w.UpdatedAt) >= 24*time.Hour, SourceURL: market.SourceURL(w.Model.ID, w.Year),
		Months: make([]marketMonth, 0, len(w.Months)),
	}
	for _, p := range w.Months {
		out.Months = append(out.Months, marketMonth{p, strconv.FormatInt(p.PriceKopecks, 10)})
	}
	return marketValuation{&out}, nil
}

type mapReceipt struct {
	ExpenseID     int64  `json:"expenseId"`
	AmountKopecks string `json:"amountKopecks"`
	Shared        bool   `json:"shared"`
}

type mapLog struct {
	serviceEntry
	Receipt *mapReceipt `json:"receipt,omitempty"`
}

type serviceMap struct {
	Assignments []store.ZoneAssignment `json:"assignments"`
	Logs        []mapLog               `json:"logs"`
	Expenses    []expenseEntry         `json:"expenses"`
	HasMore     bool                   `json:"hasMore"`
}

func readServiceMap(ctx context.Context, car garageCarReadStore, in readListInput) (serviceMap, error) {
	limit, err := in.limit()
	if err != nil {
		return serviceMap{}, err
	}
	data, err := car.ServiceMap(ctx)
	if err != nil {
		return serviceMap{}, err
	}
	out := serviceMap{
		Logs:        make([]mapLog, 0, min(limit, len(data.Logs))),
		Expenses:    make([]expenseEntry, 0, min(limit, len(data.Expenses))),
		Assignments: make([]store.ZoneAssignment, 0, min(limit, len(data.Assignments))),
		HasMore:     len(data.Logs) > limit || len(data.Expenses) > limit,
	}
	for _, l := range data.Logs[:min(limit, len(data.Logs))] {
		l.CreatedBy = nil
		entry := mapLog{serviceEntry: serviceEntry{l.ServiceLog, kopecks(l.Amount)}}
		if r := l.Receipt; r != nil {
			entry.Receipt = &mapReceipt{r.ExpenseID, strconv.FormatInt(int64(r.Amount), 10), r.Shared}
		}
		out.Logs = append(out.Logs, entry)
	}
	for _, e := range data.Expenses[:min(limit, len(data.Expenses))] {
		e.CreatedBy = nil
		out.Expenses = append(out.Expenses, expenseEntry{Expense: e, Amount: strconv.FormatInt(int64(e.Amount), 10), LitersML: e.LitersML, LineItems: projectExpenseLineItems(e.LineItems)})
	}
	// Bound each target independently so an extensive work history cannot
	// hide the zone of a new symptom or open issue.
	counts := make(map[string]int)
	for _, entry := range slices.Backward(data.Assignments) {
		if counts[entry.Target] >= limit {
			out.HasMore = true
			continue
		}
		counts[entry.Target]++
		out.Assignments = append(out.Assignments, entry)
	}
	return out, nil
}
