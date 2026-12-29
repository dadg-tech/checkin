package garagemcp

import (
	"context"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type updateTireSetInput struct {
	carEditTarget
	Season            string  `json:"season" jsonschema:"Tire set to update: summer or winter."`
	Model             string  `json:"model,omitempty" jsonschema:"Tire model, up to 120 characters."`
	Size              string  `json:"size,omitempty" jsonschema:"Tire size, up to 80 characters."`
	PurchaseDate      *string `json:"purchaseDate,omitempty" jsonschema:"Purchase date in YYYY-MM-DD format."`
	PurchaseExpenseID *int64  `json:"purchaseExpenseId,omitempty" jsonschema:"Optional standalone expense for the tire purchase."`
	LifespanKm        *int64  `json:"lifespanKm,omitempty" jsonschema:"Expected tire set lifespan in kilometers, with purchaseExpenseId."`
	StorageLocation   string  `json:"storageLocation,omitempty" jsonschema:"Where the set is stored, up to 160 characters."`
}

func updateTireSet(ctx context.Context, car mcpManagementWriteStore, in updateTireSetInput, key string) (int64, bool, error) {
	return car.MCPUpdateTireSet(ctx, domain.TireSeason(strings.TrimSpace(in.Season)), domain.TireSetDetails{
		Model: strings.TrimSpace(in.Model), Size: strings.TrimSpace(in.Size), PurchaseDate: in.PurchaseDate,
		PurchaseExpenseID: in.PurchaseExpenseID, LifespanKm: in.LifespanKm,
		StorageLocation: strings.TrimSpace(in.StorageLocation),
	}, key)
}

type addReminderInput struct {
	carEditTarget
	Title string `json:"title" jsonschema:"What to remind the owner about, up to 120 characters."`
	Date  string `json:"date" jsonschema:"Calendar date in the garage server's timezone, YYYY-MM-DD."`
}

func addReminder(ctx context.Context, car mcpManagementWriteStore, in addReminderInput, key string) (int64, bool, error) {
	return car.CreateReminder(ctx, in.Title, strings.TrimSpace(in.Date), key)
}

type updateReminderInput struct {
	carEditTarget
	ReminderID int64   `json:"reminderId" jsonschema:"ID of the pending reminder to change."`
	Title      *string `json:"title,omitempty" jsonschema:"New reminder text, up to 120 characters."`
	Date       *string `json:"date,omitempty" jsonschema:"New date in YYYY-MM-DD format, today or later."`
}

func updateReminder(ctx context.Context, car mcpManagementWriteStore, in updateReminderInput, key string) (int64, bool, error) {
	title := in.Title
	if title != nil {
		title = trimStringPtr(title)
	}
	date := trimStringPtr(in.Date)
	return car.MCPUpdateReminder(ctx, in.ReminderID, store.MCPReminderPatch{Title: title, Date: date}, key, domain.Today())
}

type deleteReminderInput struct {
	carEditTarget
	ReminderID int64 `json:"reminderId" jsonschema:"ID of the pending reminder to delete."`
}

func deleteReminder(ctx context.Context, car mcpManagementWriteStore, in deleteReminderInput, key string) (int64, bool, error) {
	return car.MCPDeleteReminder(ctx, in.ReminderID, key)
}

type addMaintenanceInput struct {
	carEditTarget
	Kind                  string               `json:"kind" jsonschema:"maintenance item kind: service or document."`
	Title                 string               `json:"title" jsonschema:"Maintenance or document title, up to 120 characters."`
	Notes                 string               `json:"notes,omitempty" jsonschema:"Optional notes, up to 500 characters."`
	IntervalMonths        *int64               `json:"intervalMonths,omitempty" jsonschema:"Service interval in months (1–120)."`
	IntervalKm            *int64               `json:"intervalKm,omitempty" jsonschema:"Service interval in kilometers (100–500000)."`
	LastDoneDate          *string              `json:"lastDoneDate,omitempty" jsonschema:"Last completion date in YYYY-MM-DD format."`
	LastDoneOdometerKm    *int64               `json:"lastDoneOdometerKm,omitempty" jsonschema:"Odometer at the last completion (1–9999999 km)."`
	DueDate               *string              `json:"dueDate,omitempty" jsonschema:"Next due date in YYYY-MM-DD format."`
	DueOdometerKm         *int64               `json:"dueOdometerKm,omitempty" jsonschema:"Next due odometer (1–9999999 km)."`
	ExpectedAmountKopecks *domain.Kopecks      `json:"expectedAmountKopecks,omitempty" jsonschema:"Optional expected cost in kopecks."`
	RemindDaysBefore      *int64               `json:"remindDaysBefore,omitempty" jsonschema:"Remind this many days before the due date (0–365)."`
	RemindKmBefore        *int64               `json:"remindKmBefore,omitempty" jsonschema:"Remind this many kilometers before the due mileage (0–50000)."`
	Zones                 []domain.ServiceZone `json:"zones,omitempty" jsonschema:"Optional vehicle zones for a service item."`
}

func addMaintenance(ctx context.Context, car mcpManagementWriteStore, in addMaintenanceInput, key string) (int64, bool, error) {
	kind := domain.MaintenanceKind(strings.TrimSpace(in.Kind))
	item := domain.NewMaintenance(kind)
	item.Title = strings.TrimSpace(in.Title)
	item.Notes = in.Notes
	item.IntervalMonths = in.IntervalMonths
	item.IntervalKm = in.IntervalKm
	item.LastDoneDate = trimStringPtr(in.LastDoneDate)
	item.LastDoneOdometerKm = in.LastDoneOdometerKm
	item.DueDate = trimStringPtr(in.DueDate)
	item.DueOdometerKm = in.DueOdometerKm
	item.ExpectedAmountKopecks = in.ExpectedAmountKopecks
	if in.RemindDaysBefore != nil {
		item.RemindDaysBefore = *in.RemindDaysBefore
	}
	if in.RemindKmBefore != nil {
		item.RemindKmBefore = *in.RemindKmBefore
	}
	return car.MCPAddMaintenance(ctx, item, domain.Today(), in.Zones, key)
}

type updateMaintenanceInput struct {
	carEditTarget
	MaintenanceItemID     int64           `json:"maintenanceItemId" jsonschema:"ID of the maintenance item to change."`
	Kind                  *string         `json:"kind,omitempty" jsonschema:"service or document."`
	Title                 *string         `json:"title,omitempty" jsonschema:"New title, up to 120 characters."`
	Notes                 *string         `json:"notes,omitempty" jsonschema:"New notes, up to 500 characters."`
	IntervalMonths        *int64          `json:"intervalMonths,omitempty" jsonschema:"Service interval in months (1–120)."`
	IntervalKm            *int64          `json:"intervalKm,omitempty" jsonschema:"Service interval in kilometers (100–500000)."`
	LastDoneDate          *string         `json:"lastDoneDate,omitempty" jsonschema:"Last completion date in YYYY-MM-DD format."`
	LastDoneOdometerKm    *int64          `json:"lastDoneOdometerKm,omitempty" jsonschema:"Odometer at the last completion (1–9999999 km)."`
	DueDate               *string         `json:"dueDate,omitempty" jsonschema:"Next due date in YYYY-MM-DD format."`
	DueOdometerKm         *int64          `json:"dueOdometerKm,omitempty" jsonschema:"Next due odometer (1–9999999 km)."`
	ExpectedAmountKopecks *domain.Kopecks `json:"expectedAmountKopecks,omitempty" jsonschema:"Expected cost in kopecks."`
	RemindDaysBefore      *int64          `json:"remindDaysBefore,omitempty" jsonschema:"Remind this many days before the due date (0–365)."`
	RemindKmBefore        *int64          `json:"remindKmBefore,omitempty" jsonschema:"Remind this many kilometers before the due mileage (0–50000)."`
}

func updateMaintenance(ctx context.Context, car mcpManagementWriteStore, in updateMaintenanceInput, key string) (int64, bool, error) {
	var kind *domain.MaintenanceKind
	if in.Kind != nil {
		value := domain.MaintenanceKind(strings.TrimSpace(*in.Kind))
		kind = &value
	}
	return car.MCPUpdateMaintenance(ctx, in.MaintenanceItemID, store.MCPMaintenancePatch{
		Kind: kind, Title: in.Title, Notes: in.Notes, IntervalMonths: in.IntervalMonths,
		IntervalKm: in.IntervalKm, LastDoneDate: trimStringPtr(in.LastDoneDate),
		LastDoneOdometerKm: in.LastDoneOdometerKm, DueDate: trimStringPtr(in.DueDate),
		DueOdometerKm: in.DueOdometerKm, ExpectedAmountKopecks: in.ExpectedAmountKopecks,
		RemindDaysBefore: in.RemindDaysBefore, RemindKmBefore: in.RemindKmBefore,
	}, key, domain.Today())
}

type updateIssueInput struct {
	carEditTarget
	IssueID            int64   `json:"issueId" jsonschema:"ID of the vehicle issue to change."`
	Title              *string `json:"title,omitempty" jsonschema:"New title, up to 120 characters."`
	Description        *string `json:"description,omitempty" jsonschema:"New description, up to 1000 characters."`
	Severity           *string `json:"severity,omitempty" jsonschema:"low, medium or high."`
	ReportedDate       *string `json:"reportedDate,omitempty" jsonschema:"Date noticed in YYYY-MM-DD format, no later than today."`
	ReportedOdometerKm *int64  `json:"reportedOdometerKm,omitempty" jsonschema:"Odometer when noticed (1–9999999 km)."`
	MaintenanceItemID  *int64  `json:"maintenanceItemId,omitempty" jsonschema:"Optional linked maintenance item ID."`
}

func updateIssue(ctx context.Context, car mcpManagementWriteStore, in updateIssueInput, key string) (int64, bool, error) {
	var severity *domain.IssueSeverity
	if in.Severity != nil {
		value := domain.IssueSeverity(strings.TrimSpace(*in.Severity))
		severity = &value
	}
	return car.MCPUpdateIssue(ctx, in.IssueID, store.MCPIssuePatch{
		Title: in.Title, Description: in.Description, Severity: severity,
		ReportedDate: trimStringPtr(in.ReportedDate), ReportedOdometerKm: in.ReportedOdometerKm,
		MaintenanceItemID: in.MaintenanceItemID,
	}, key)
}

type reopenIssueInput struct {
	carEditTarget
	IssueID int64 `json:"issueId" jsonschema:"ID of the resolved vehicle issue to reopen."`
}

func reopenIssue(ctx context.Context, car mcpManagementWriteStore, in reopenIssueInput, key string) (int64, bool, error) {
	return car.MCPReopenIssue(ctx, in.IssueID, key)
}

type addPartInput struct {
	carEditTarget
	Zone          string          `json:"zone" jsonschema:"Vehicle zone: engine, transmission, front, rear, brakes, wheels, body or electrical."`
	Name          string          `json:"name" jsonschema:"Part name, up to 120 characters."`
	SKU           string          `json:"sku" jsonschema:"Part article or SKU, up to 80 characters."`
	Manufacturer  string          `json:"manufacturer,omitempty" jsonschema:"Optional manufacturer, up to 80 characters."`
	Side          string          `json:"side,omitempty" jsonschema:"Optional side: left or right."`
	Axle          string          `json:"axle,omitempty" jsonschema:"Optional axle: front or rear."`
	PurchaseURL   string          `json:"purchaseUrl,omitempty" jsonschema:"Optional HTTPS product link."`
	ServiceLogID  *int64          `json:"serviceLogId,omitempty" jsonschema:"Completed service or repair log ID. Omit to save the part in the purchase plan."`
	AmountKopecks *domain.Kopecks `json:"amountKopecks,omitempty" jsonschema:"Optional informational part price in kopecks; requires serviceLogId."`
}

func addPart(ctx context.Context, car mcpManagementWriteStore, in addPartInput, key string) (string, bool, error) {
	candidate := store.PartCandidateInput{
		Zone: domain.ServiceZone(strings.TrimSpace(in.Zone)), Name: in.Name, SKU: in.SKU,
		PurchaseURL: in.PurchaseURL, Manufacturer: in.Manufacturer, Side: in.Side, Axle: in.Axle,
	}
	if in.ServiceLogID != nil {
		return car.MCPAddInstalledPart(ctx, store.PartInput{
			ServiceLogID: *in.ServiceLogID, Zone: candidate.Zone, Name: candidate.Name, SKU: candidate.SKU,
			Amount: in.AmountKopecks, PurchaseURL: candidate.PurchaseURL, Manufacturer: candidate.Manufacturer,
			Side: candidate.Side, Axle: candidate.Axle,
		}, key)
	}
	if in.AmountKopecks != nil {
		return "", false, &domain.ValidationError{Field: "serviceLogId", Message: "Для цены укажите выполненную работу."}
	}
	return car.MCPAddPartCandidate(ctx, candidate, key)
}

type updatePartInput struct {
	carEditTarget
	PartID        string          `json:"partId" jsonschema:"UUID of the installed part or planned part candidate."`
	Zone          *string         `json:"zone,omitempty" jsonschema:"Vehicle zone."`
	Name          *string         `json:"name,omitempty" jsonschema:"Part name, up to 120 characters."`
	SKU           *string         `json:"sku,omitempty" jsonschema:"Part article or SKU, up to 80 characters."`
	Manufacturer  *string         `json:"manufacturer,omitempty" jsonschema:"Manufacturer, up to 80 characters."`
	Side          *string         `json:"side,omitempty" jsonschema:"left or right, or empty to clear."`
	Axle          *string         `json:"axle,omitempty" jsonschema:"front or rear, or empty to clear."`
	PurchaseURL   *string         `json:"purchaseUrl,omitempty" jsonschema:"HTTPS product link, or empty to clear."`
	ServiceLogID  *int64          `json:"serviceLogId,omitempty" jsonschema:"Completed service or repair log ID for an installed part."`
	AmountKopecks *domain.Kopecks `json:"amountKopecks,omitempty" jsonschema:"Informational part price in kopecks."`
}

func updatePart(ctx context.Context, car mcpManagementWriteStore, in updatePartInput, key string) (string, bool, error) {
	var zone *domain.ServiceZone
	if in.Zone != nil {
		value := domain.ServiceZone(strings.TrimSpace(*in.Zone))
		zone = &value
	}
	return car.MCPUpdatePart(ctx, in.PartID, store.MCPPartPatch{
		Zone: zone, Name: in.Name, SKU: in.SKU, Manufacturer: in.Manufacturer, Side: in.Side,
		Axle: in.Axle, PurchaseURL: in.PurchaseURL, ServiceLogID: in.ServiceLogID, Amount: in.AmountKopecks,
	}, key)
}

type markPartPurchasedInput struct {
	carEditTarget
	PartID        string          `json:"partId" jsonschema:"UUID of the planned part candidate to mark purchased."`
	ServiceLogID  *int64          `json:"serviceLogId,omitempty" jsonschema:"Completed service or repair log ID to attach the purchased part to."`
	AmountKopecks *domain.Kopecks `json:"amountKopecks,omitempty" jsonschema:"Optional informational price in kopecks; requires serviceLogId."`
}

func markPartPurchased(ctx context.Context, car mcpManagementWriteStore, in markPartPurchasedInput, key string) (string, bool, error) {
	return car.MCPMarkPartPurchased(ctx, in.PartID, in.ServiceLogID, in.AmountKopecks, key)
}

type addWarrantyInput struct {
	carEditTarget
	ExpenseID    *int64 `json:"expenseId,omitempty" jsonschema:"Expense ID to cover. Supply exactly one of expenseId or serviceLogId."`
	ServiceLogID *int64 `json:"serviceLogId,omitempty" jsonschema:"Service or repair log ID to cover. Supply exactly one of expenseId or serviceLogId."`
	Title        string `json:"title" jsonschema:"Part or work title, up to 120 characters."`
	StartDate    string `json:"startDate" jsonschema:"Warranty start date in YYYY-MM-DD format, no later than today."`
	Months       int64  `json:"months" jsonschema:"Warranty term in months (1–120)."`
	StartKm      *int64 `json:"startKm,omitempty" jsonschema:"Optional starting odometer for a mileage limit."`
	DistanceKm   *int64 `json:"distanceKm,omitempty" jsonschema:"Optional covered mileage together with startKm."`
}

func addWarranty(ctx context.Context, car mcpManagementWriteStore, in addWarrantyInput, key string) (string, bool, error) {
	return car.MCPAddWarranty(ctx, domain.WarrantyInput{
		ExpenseID: in.ExpenseID, ServiceLogID: in.ServiceLogID, Title: in.Title,
		StartDate: strings.TrimSpace(in.StartDate), Months: in.Months, StartKm: in.StartKm, DistanceKm: in.DistanceKm,
	}, key, domain.MaxClientToday())
}

type updateWarrantyInput struct {
	carEditTarget
	WarrantyID   string  `json:"warrantyId" jsonschema:"UUID of the warranty to change."`
	ExpenseID    *int64  `json:"expenseId,omitempty" jsonschema:"Must match the existing expense target if supplied."`
	ServiceLogID *int64  `json:"serviceLogId,omitempty" jsonschema:"Must match the existing service log target if supplied."`
	Title        *string `json:"title,omitempty" jsonschema:"New title, up to 120 characters."`
	StartDate    *string `json:"startDate,omitempty" jsonschema:"New start date in YYYY-MM-DD format, no later than today."`
	Months       *int64  `json:"months,omitempty" jsonschema:"New term in months (1–120)."`
	StartKm      *int64  `json:"startKm,omitempty" jsonschema:"New starting odometer."`
	DistanceKm   *int64  `json:"distanceKm,omitempty" jsonschema:"New covered mileage together with startKm."`
}

func updateWarranty(ctx context.Context, car mcpManagementWriteStore, in updateWarrantyInput, key string) (string, bool, error) {
	return car.MCPUpdateWarranty(ctx, in.WarrantyID, store.MCPWarrantyPatch{
		ExpenseID: in.ExpenseID, ServiceLogID: in.ServiceLogID, Title: in.Title,
		StartDate: trimStringPtr(in.StartDate), Months: in.Months, StartKm: in.StartKm, DistanceKm: in.DistanceKm,
	}, key, domain.MaxClientToday())
}

type createInspectionInput struct {
	carEditTarget
	Name  string   `json:"name" jsonschema:"Inspection checklist name, up to 60 characters."`
	Items []string `json:"items" jsonschema:"1–50 unique checklist items, each up to 120 characters."`
}

func createInspection(ctx context.Context, car mcpManagementWriteStore, in createInspectionInput, key string) (int64, bool, error) {
	return car.MCPCreateInspectionChecklist(ctx, domain.Checklist{Name: in.Name, Items: in.Items}, key)
}

type completeInspectionInput struct {
	carEditTarget
	TemplateID    int64 `json:"templateId" jsonschema:"ID of the inspection checklist to complete."`
	FailedIndexes []int `json:"failedIndexes" jsonschema:"Zero-based checklist item indexes marked not OK. Pass [] when everything is OK."`
}

func completeInspection(ctx context.Context, car mcpManagementWriteStore, in completeInspectionInput, key string) (int64, bool, error) {
	return car.MCPCompleteInspection(ctx, in.TemplateID, in.FailedIndexes, key, domain.Today())
}

type addSymptomInput struct {
	carEditTarget
	Note  string               `json:"note" jsonschema:"Symptom description, up to 500 characters."`
	Date  string               `json:"date,omitempty" jsonschema:"Date noticed in YYYY-MM-DD format, defaults to today."`
	Zones []domain.ServiceZone `json:"zones,omitempty" jsonschema:"Optional vehicle zones."`
}

func addSymptom(ctx context.Context, car mcpManagementWriteStore, in addSymptomInput, key string) (int64, bool, error) {
	return car.MCPAddSymptom(ctx, domain.Symptom{Note: in.Note, Date: strings.TrimSpace(in.Date)}, key, in.Zones)
}

type updateSymptomInput struct {
	carEditTarget
	SymptomID  int64                 `json:"symptomId" jsonschema:"ID of the symptom entry to change."`
	Note       *string               `json:"note,omitempty" jsonschema:"New symptom description, up to 500 characters."`
	Date       *string               `json:"date,omitempty" jsonschema:"New date in YYYY-MM-DD format, no later than today."`
	OdometerKm *int64                `json:"odometerKm,omitempty" jsonschema:"Odometer reading (1–9999999 km)."`
	Zones      *[]domain.ServiceZone `json:"zones,omitempty" jsonschema:"Replacement vehicle zones; [] clears them."`
}

func updateSymptom(ctx context.Context, car mcpManagementWriteStore, in updateSymptomInput, key string) (int64, bool, error) {
	return car.MCPUpdateSymptom(ctx, in.SymptomID, store.MCPSymptomPatch{
		Note: in.Note, Date: trimStringPtr(in.Date), OdometerKm: in.OdometerKm, Zones: in.Zones,
	}, key)
}

func trimStringPtr(value *string) *string {
	if value == nil {
		return nil
	}
	trimmed := strings.TrimSpace(*value)
	return &trimmed
}

type stringReceipt struct {
	ID      string `json:"id"`
	Created bool   `json:"created"`
}

func (a *adapter) registerManagement(server *mcp.Server) {
	addAction(server, a, managementWritePort, "update_tire_set", "Update tire set",
		"Replace the saved details of the summer or winter tire set. Ask for the car, season and details first. Returns the car ID with created=false on replay.", updateTireSet)
	addAction(server, a, managementWritePort, "add_reminder", "Add reminder",
		"Schedule one Telegram reminder for today or a future date. Same as create_reminder with an explicit carId. Returns the reminder ID.", addReminder)
	addAction(server, a, managementWritePort, "update_reminder", "Update reminder",
		"Change the title or date of a pending reminder. Sent reminders cannot be edited. Returns the reminder ID.", updateReminder)
	addAction(server, a, managementWritePort, "delete_reminder", "Delete reminder",
		"Delete a pending reminder before it is sent. Sent reminders cannot be deleted. Returns the reminder ID.", deleteReminder)
	addAction(server, a, managementWritePort, "add_maintenance", "Add maintenance item",
		"Add a service or document deadline with its schedule. Ask for the car, kind, title and deadline or interval first.", addMaintenance)
	addAction(server, a, managementWritePort, "update_maintenance", "Update maintenance item",
		"Change supplied fields of a maintenance item. Omitted fields stay unchanged. Returns the item ID.", updateMaintenance)
	addAction(server, a, managementWritePort, "update_issue", "Update issue",
		"Change supplied fields of a vehicle issue. Omitted fields stay unchanged. Returns the issue ID.", updateIssue)
	addAction(server, a, managementWritePort, "reopen_issue", "Reopen issue",
		"Reopen a resolved issue while keeping its repair log and expenses in history. Returns the issue ID.", reopenIssue)
	addStringAction(server, a, managementWritePort, "add_part", "Add part",
		"Add a part to the purchase plan, or to a completed service or repair when serviceLogId is supplied. Returns the part UUID.", addPart)
	addStringAction(server, a, managementWritePort, "update_part", "Update part",
		"Change supplied fields of an installed part or planned part. Omitted fields stay unchanged. Returns the part UUID.", updatePart)
	addStringAction(server, a, managementWritePort, "mark_part_purchased", "Mark part purchased",
		"Remove a planned part from the purchase plan, optionally attaching it to a completed service or repair log. Returns the part UUID.", markPartPurchased)
	addStringAction(server, a, managementWritePort, "add_warranty", "Add warranty",
		"Add a warranty linked to exactly one expense or service log. Ask for the target, title, start date and months first. Returns the warranty UUID.", addWarranty)
	addStringAction(server, a, managementWritePort, "update_warranty", "Update warranty",
		"Change supplied fields of a warranty without changing its target. Returns the warranty UUID.", updateWarranty)
	addAction(server, a, managementWritePort, "create_inspection", "Create inspection checklist",
		"Save a reusable inspection checklist template. Use complete_inspection to record its results.", createInspection)
	addAction(server, a, managementWritePort, "complete_inspection", "Complete inspection",
		"Record a completed inspection from a saved checklist template. Failed items create open issues. Returns the inspection ID.", completeInspection)
	addAction(server, a, managementWritePort, "add_symptom", "Add symptom",
		"Add a symptom diary entry using the car's current odometer. Returns the symptom ID.", addSymptom)
	addAction(server, a, managementWritePort, "update_symptom", "Update symptom",
		"Change supplied fields of a symptom diary entry. Omitted fields stay unchanged. Returns the symptom ID.", updateSymptom)
}

func addStringAction[In interface{ request() actionRequest }, P any](
	server *mcp.Server, a *adapter, port func(garageCarStore) P, name, title, description string,
	apply func(context.Context, P, In, string) (string, bool, error),
) {
	registerAction(server, a, name, title, description, false, port, apply,
		func(id string, created bool) stringReceipt { return stringReceipt{ID: id, Created: created} })
}

type odometerHistoryInput struct {
	readDatesInput
}

func readOdometerHistory(ctx context.Context, car garageCarReadStore, in odometerHistoryInput) (readPage[domain.Reading], error) {
	var out readPage[domain.Reading]
	limit, err := in.validate()
	if err != nil {
		return out, err
	}
	readings, err := car.Readings(ctx)
	if err != nil {
		return out, err
	}
	filtered := make([]domain.Reading, 0, len(readings))
	for _, reading := range readings {
		if in.From != "" && reading.RecordedDate < in.From {
			continue
		}
		if in.To != "" && reading.RecordedDate > in.To {
			continue
		}
		reading.CreatedBy = nil
		filtered = append(filtered, reading)
	}
	out.HasMore = len(filtered) > limit
	out.Items = filtered[:min(limit, len(filtered))]
	return out, nil
}

func (a *adapter) registerOdometerHistory(server *mcp.Server) {
	addCarRead(server, a, readTool("get_odometer_history", "Odometer history",
		"Read recorded odometer readings newest first, optionally filtered by inclusive dates. Limit applies to readings."), readOdometerHistory)
}
