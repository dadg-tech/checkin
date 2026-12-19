package garagemcp

import (
	"context"
	"slices"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type overviewInput struct {
	Limit  *int `json:"limit,omitempty" jsonschema:"Number of cars, 1–100. Default 50."`
	Offset int  `json:"offset,omitempty" jsonschema:"Number of cars to skip, starting at zero."`
}

type carBrief struct {
	Currency          string                     `json:"currency"`
	ID                int64                      `json:"id"`
	Name              string                     `json:"name"`
	ArchivedAt        *string                    `json:"archivedAt"`
	OdometerKm        int64                      `json:"odometerKm"`
	OdometerUpdatedAt *string                    `json:"odometerUpdatedAt"`
	OverdueCount      int                        `json:"overdueCount"`
	DueSoonCount      int                        `json:"dueSoonCount"`
	OpenIssueCount    int                        `json:"openIssueCount"`
	Maintenance       readPage[maintenanceEntry] `json:"maintenance"`
	OpenIssues        readPage[domain.CarIssue]  `json:"openIssues"`
}

func (a *adapter) garageOverview(ctx context.Context, _ *mcp.CallToolRequest, in overviewInput) (*mcp.CallToolResult, readPage[carBrief], error) {
	var out readPage[carBrief]
	limit, err := (readListInput{Limit: in.Limit}).limit()
	if err != nil {
		return nil, out, err
	}
	if in.Offset < 0 {
		return nil, out, &domain.ValidationError{Field: "offset", Message: "must be non-negative"}
	}
	cars, err := a.listCars(ctx, false)
	if err != nil {
		return nil, out, err
	}
	batch := page(cars.Items[min(in.Offset, len(cars.Items)):], limit)
	out.HasMore = batch.HasMore
	out.Items = make([]carBrief, 0, len(batch.Items))
	for _, c := range batch.Items {
		car, err := a.carStore(ctx, &c.ID, "get_garage_overview")
		if err != nil {
			return nil, readPage[carBrief]{}, err
		}
		brief, err := readBrief(ctx, car, 3)
		if err != nil {
			return nil, readPage[carBrief]{}, readError("get_garage_overview", err)
		}
		out.Items = append(out.Items, brief)
	}
	return nil, out, nil
}

func readBrief(ctx context.Context, car *store.CarStore, limit int) (carBrief, error) {
	c, items, err := car.Maintenance(ctx, domain.Today())
	if err != nil {
		return carBrief{}, err
	}
	issues, err := car.Issues(ctx, "open")
	if err != nil {
		return carBrief{}, err
	}
	out := carBrief{
		Currency: c.Currency,
		ID:       c.ID, Name: c.Name, ArchivedAt: c.ArchivedAt, OdometerKm: c.OdometerKm, OdometerUpdatedAt: c.OdometerUpdatedAt,
		OpenIssueCount: len(issues), OpenIssues: page(issues, limit),
		Maintenance: readPage[maintenanceEntry]{Items: make([]maintenanceEntry, 0, min(limit, len(items))), HasMore: len(items) > limit},
	}
	for i := range out.OpenIssues.Items {
		out.OpenIssues.Items[i].CreatedBy = nil
	}
	for _, item := range items {
		switch item.Status {
		case domain.MaintenanceOverdue:
			out.OverdueCount++
		case domain.MaintenanceDueSoon:
			out.DueSoonCount++
		}
		if len(out.Maintenance.Items) >= limit {
			continue
		}
		if c.OdometerUpdatedAt == nil {
			item.KmRemaining = nil
		}
		item.CreatedBy = nil
		out.Maintenance.Items = append(out.Maintenance.Items, maintenanceEntry{item, kopecks(item.ExpectedAmountKopecks), kopecks(item.LastAmountKopecks)})
	}
	return out, nil
}

type serviceVisit struct {
	carBrief
	Symptoms         readPage[domain.Symptom]  `json:"symptoms"`
	ActiveWarranties readPage[domain.Warranty] `json:"activeWarranties"`
	ServiceMap       serviceMap                `json:"serviceMap"`
}

func readServiceVisit(ctx context.Context, car *store.CarStore, in readListInput) (serviceVisit, error) {
	var out serviceVisit
	limit, err := in.limit()
	if err != nil {
		return out, err
	}
	out.carBrief, err = readBrief(ctx, car, limit)
	if err != nil {
		return out, err
	}
	symptoms, err := car.Symptoms(ctx)
	if err != nil {
		return out, err
	}
	out.Symptoms = page(symptoms, limit)
	warranties, err := car.Warranties(ctx, domain.Today())
	if err != nil {
		return out, err
	}
	out.ActiveWarranties = page(slices.DeleteFunc(warranties, func(w domain.Warranty) bool { return w.Expired }), limit)
	out.ServiceMap, err = readServiceMap(ctx, car, in)
	return out, err
}
