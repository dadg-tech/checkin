package garagemcp

import (
	"context"
	"errors"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type actionRequest struct {
	CarID          *domain.CarID `json:"carId" jsonschema:"Explicit ID of the active car. Reuse it for retries."`
	IdempotencyKey string        `json:"idempotencyKey" jsonschema:"Unique key up to 128 characters. Reuse only to retry this same action."`
}

func (in actionRequest) request() actionRequest { return in }

type actionWork struct {
	actionRequest
	DoneDate      string          `json:"doneDate" jsonschema:"Actual completion date in YYYY-MM-DD format, no later than today."`
	OdometerKm    *int64          `json:"odometerKm,omitempty" jsonschema:"Actual odometer reading at completion (1–9999999 km)."`
	AmountKopecks *domain.Kopecks `json:"amountKopecks,omitempty" jsonschema:"Positive integer cost in kopecks. Supplying it creates one linked expense."`
	Comment       string          `json:"comment,omitempty" jsonschema:"Plain text up to 500 characters."`
}

func (in actionWork) work() (domain.WorkInput, error) {
	done := strings.TrimSpace(in.DoneDate)
	if err := rejectFutureDate("doneDate", done); err != nil {
		return domain.WorkInput{}, err
	}
	if err := validateCSVText("comment", in.Comment); err != nil {
		return domain.WorkInput{}, err
	}
	return domain.WorkInput{DoneDate: done, OdometerKm: in.OdometerKm, Amount: in.AmountKopecks, Comment: in.Comment}, nil
}

type completeMaintenanceInput struct {
	actionWork
	ItemID            int64   `json:"maintenanceItemId" jsonschema:"ID of the maintenance item to complete."`
	NextDueDate       *string `json:"nextDueDate,omitempty" jsonschema:"Next due date in YYYY-MM-DD format. Defaults to the configured interval, if any."`
	NextDueOdometerKm *int64  `json:"nextDueOdometerKm,omitempty" jsonschema:"Next due mileage (1–9999999 km). Defaults to the configured interval, if any."`
}

type postponeMaintenanceInput struct {
	actionRequest
	ItemID        int64   `json:"maintenanceItemId" jsonschema:"ID of the maintenance item to reschedule."`
	DueDate       *string `json:"dueDate,omitempty" jsonschema:"New due date in YYYY-MM-DD format. Do not combine with postponeDays."`
	PostponeDays  *int64  `json:"postponeDays,omitempty" jsonschema:"Add 1–3650 days to the later of today and the current deadline."`
	DueOdometerKm *int64  `json:"dueOdometerKm,omitempty" jsonschema:"New due mileage (1–9999999 km). Do not combine with postponeKm."`
	PostponeKm    *int64  `json:"postponeKm,omitempty" jsonschema:"Add 100–500000 km to the greater of the current mileage and the current target."`
}

type resolveIssueInput struct {
	actionWork
	IssueID int64 `json:"issueId" jsonschema:"ID of the open issue to resolve."`
}

type reminderInput struct {
	actionRequest
	Title string `json:"title" jsonschema:"What to remind the owner about, up to 120 characters."`
	Date  string `json:"date" jsonschema:"Calendar date in the garage server's timezone, YYYY-MM-DD. No time of day."`
}

func (a *adapter) registerActionTools(server *mcp.Server) {
	addAction(server, a, managementWritePort, "create_reminder", "Schedule reminder", "Schedule one Telegram reminder for today or a future date. Delivery requires the reminder bot and a private chat. Does not alter maintenance deadlines.", createReminder)
	addAction(server, a, managementWritePort, "complete_maintenance", "Complete maintenance", "Mark work or a document as completed and recalculate its schedule. Returns the new service log ID.", completeMaintenance)
	addAction(server, a, managementWritePort, "postpone_maintenance", "Reschedule maintenance", "Change the actual maintenance deadline or mileage target. Provide at least one date, mileage or increment. Does not snooze a notification. Returns the item ID.", postponeMaintenance)
	addAction(server, a, managementWritePort, "resolve_issue", "Resolve issue", "Close an open issue, record a repair and update linked maintenance. Returns the new service log ID.", resolveIssue)
}

func createReminder(ctx context.Context, car mcpManagementWriteStore, in reminderInput, key string) (int64, bool, error) {
	return car.CreateReminder(ctx, in.Title, strings.TrimSpace(in.Date), key)
}

func addAction[In interface{ request() actionRequest }, P any](
	server *mcp.Server, a *adapter, port func(garageCarStore) P, name, title, description string,
	apply func(context.Context, P, In, string) (int64, bool, error),
) {
	registerAction(server, a, name, title, description, true, port, apply,
		func(id int64, created bool) writeReceipt { return writeReceipt{ID: id, Created: created} })
}

func registerAction[In interface{ request() actionRequest }, P, ID, Receipt any](
	server *mcp.Server, a *adapter, name, title, description string, requireCarID bool,
	port func(garageCarStore) P,
	apply func(context.Context, P, In, string) (ID, bool, error),
	makeReceipt func(ID, bool) Receipt,
) {
	tool := writeTool(name, title, description)
	*tool.Annotations.DestructiveHint = !strings.HasPrefix(name, "add_") && !strings.HasPrefix(name, "create_")
	mcp.AddTool(server, tool, func(ctx context.Context, _ *mcp.CallToolRequest, in In) (*mcp.CallToolResult, Receipt, error) {
		var empty Receipt
		req := in.request()
		if requireCarID && req.CarID == nil {
			return nil, empty, errors.New("carId is required")
		}
		key, err := mcpIdempotencyKey(name, req.IdempotencyKey)
		if err != nil {
			return nil, empty, err
		}
		car, err := a.carStore(ctx, req.CarID, name)
		if err != nil {
			return nil, empty, err
		}
		if writesRubleAmount(in) {
			if err := requireRubleLedger(ctx, car); err != nil {
				return nil, empty, mapWriteError(name, err)
			}
		}
		id, created, err := apply(ctx, port(car), in, key)
		switch {
		case errors.Is(err, store.ErrNotFound):
			return nil, empty, errors.New("record not found on an active car")
		case requireCarID && errors.Is(err, store.ErrAlreadyResolved):
			return nil, empty, errors.New("issue already resolved")
		case err != nil:
			return nil, empty, mapWriteError(name, err)
		}
		return nil, makeReceipt(id, created), nil
	})
}

func completeMaintenance(ctx context.Context, car mcpManagementWriteStore, in completeMaintenanceInput, key string) (int64, bool, error) {
	work, err := in.work()
	if err != nil {
		return 0, false, err
	}
	return car.MCPCompleteMaintenance(ctx, in.ItemID, domain.CompleteMaintenanceInput{
		WorkInput: work, NextDueDate: in.NextDueDate, NextDueOdometerKm: in.NextDueOdometerKm,
	}, key, domain.Today())
}

func postponeMaintenance(ctx context.Context, car mcpManagementWriteStore, in postponeMaintenanceInput, key string) (int64, bool, error) {
	return car.MCPPostponeMaintenance(ctx, in.ItemID, domain.PostponeMaintenanceInput{
		DueDate: in.DueDate, PostponeDays: in.PostponeDays, DueOdometerKm: in.DueOdometerKm, PostponeKm: in.PostponeKm,
	}, key, domain.Today())
}

func resolveIssue(ctx context.Context, car mcpManagementWriteStore, in resolveIssueInput, key string) (int64, bool, error) {
	work, err := in.work()
	if err != nil {
		return 0, false, err
	}
	return car.MCPResolveIssue(ctx, in.IssueID, domain.ResolveIssueInput{WorkInput: work}, key, domain.Today())
}
