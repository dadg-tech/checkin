package store

import (
	"cmp"
	"context"
	"database/sql"
	"slices"

	"checkin/server/internal/domain"
)

const (
	TimelineExpense        = "expense"
	TimelineService        = "service"
	TimelineReading        = "reading"
	TimelineIssue          = "issue"
	TimelineInspection     = "inspection"
	TimelineTireChangeover = "tire_changeover"
)

type TimelineEntry struct {
	Type              string
	ID                int64
	Date              string
	DatePrecision     domain.DatePrecision
	RefundOfExpenseID *int64
	Title             string
	Comment           string
	Category          domain.Category
	Kind              string
	Status            string
	Severity          string
	Season            string
	Source            string
	Amount            *domain.Kopecks
	OdometerKm        *int64
	LitersML          *int64
	ExpenseID         *int64
	ItemCount         int
	FailedCount       int
}

type TimelinePage struct {
	Year           string
	AvailableYears []string
	Total          int
	Offset         int
	Items          []TimelineEntry
	HasMore        bool
}

func (s *CarStore) TimelinePage(ctx context.Context, year string, limit, offset int) (TimelinePage, error) {
	history, err := s.History(ctx, year)
	if err != nil {
		return TimelinePage{}, err
	}
	events := make([]TimelineEntry, 0, len(history.Expenses)+len(history.ServiceLogs)+len(history.Readings)+
		len(history.Issues)+len(history.Inspections)+len(history.Changeovers))
	for _, expense := range history.Expenses {
		amount := expense.Amount
		events = append(events, TimelineEntry{
			Type: TimelineExpense, ID: expense.ID, Date: expense.Date,
			DatePrecision: expense.DatePrecision, RefundOfExpenseID: expense.RefundOfExpenseID,
			Title: domain.CategoryLabelRU(expense.Category), Comment: expense.Comment,
			Category: expense.Category, Source: string(expense.Source), Amount: &amount,
			OdometerKm: expense.OdometerKm, LitersML: expense.LitersML,
		})
	}
	for _, log := range history.ServiceLogs {
		events = append(events, TimelineEntry{
			Type: TimelineService, ID: log.ID, Date: log.DoneDate, Title: log.Title,
			Comment: log.Comment, Kind: string(log.Kind), Amount: log.Amount,
			OdometerKm: log.OdometerKm, ExpenseID: log.ExpenseID,
		})
	}
	for _, reading := range history.Readings {
		km := reading.OdometerKm
		events = append(events, TimelineEntry{
			Type: TimelineReading, ID: reading.ID, Date: reading.RecordedDate,
			Source: reading.Source, OdometerKm: &km,
		})
	}
	for _, issue := range history.Issues {
		events = append(events, TimelineEntry{
			Type: TimelineIssue, ID: issue.ID, Date: issue.ReportedDate, Title: issue.Title,
			Status: string(issue.Status), Severity: string(issue.Severity),
			OdometerKm: issue.ReportedOdometerKm,
		})
	}
	for _, inspection := range history.Inspections {
		events = append(events, TimelineEntry{
			Type: TimelineInspection, ID: inspection.ID, Date: inspection.Date, Title: inspection.Name,
			OdometerKm: inspection.OdometerKm, ItemCount: len(inspection.Items), FailedCount: len(inspection.FailedIndexes),
		})
	}
	for _, changeover := range history.Changeovers {
		km := changeover.OdometerKm
		events = append(events, TimelineEntry{
			Type: TimelineTireChangeover, ID: changeover.ID, Date: changeover.Date,
			Season: string(changeover.Season), OdometerKm: &km,
		})
	}
	slices.SortStableFunc(events, func(a, b TimelineEntry) int {
		return cmp.Or(
			cmp.Compare(b.Date, a.Date),
			cmp.Compare(a.Type, b.Type),
			cmp.Compare(b.ID, a.ID),
		)
	})
	if offset < 0 {
		offset = 0
	}
	if offset > len(events) {
		offset = len(events)
	}
	if limit < 0 {
		limit = 0
	}
	page := TimelinePage{
		Year: history.Year, AvailableYears: history.AvailableYears, Total: len(events),
		Offset: offset, Items: []TimelineEntry{},
	}
	end := min(offset+limit, len(events))
	page.Items = append(page.Items, events[offset:end]...)
	page.HasMore = end < len(events)
	return page, nil
}

func (s *CarStore) ForecastAt(ctx context.Context, today string) (domain.Forecast, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.Forecast{}, err
	}
	defer tx.Rollback()
	return queryForecast(ctx, tx, s.scope.CarID, today)
}
