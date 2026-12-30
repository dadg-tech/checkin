package garagemcp

import (
	"context"

	"checkin/server/internal/domain"
)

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
