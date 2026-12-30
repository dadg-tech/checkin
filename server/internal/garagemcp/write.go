package garagemcp

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"unicode"
	"unicode/utf8"

	"checkin/server/internal/app/caraccess"
	"checkin/server/internal/app/mileage"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

const maxIdempotencyKeyRunes = 128

type addExpenseInput struct {
	CarID          *domain.CarID `json:"carId,omitempty" jsonschema:"Choose an active carId via list_cars. If omitted, defaults to the first active car. Use the same car for retries."`
	IdempotencyKey string        `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters) to safely deduplicate retries. Use a new key for each distinct expense."`
	Date           string        `json:"date" jsonschema:"Expense date in YYYY-MM-DD format."`
	Category       string        `json:"category" jsonschema:"Expense category: fuel, service, wash, parking, insurance, or other."`
	expenseFields
}

type writeReceipt struct {
	ID      int64 `json:"id"`
	Created bool  `json:"created"`
}

type addServiceLogInput struct {
	CarID          *domain.CarID `json:"carId,omitempty" jsonschema:"Choose an active carId via list_cars. If omitted, defaults to the first active car. Use the same car for retries."`
	IdempotencyKey string        `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters) to safely deduplicate retries. Use a new key for each distinct service log."`
	Kind           string        `json:"kind" jsonschema:"Work kind: service, repair, or document."`
	Title          string        `json:"title" jsonschema:"Short non-blank title of the work or document (up to 120 characters)."`
	DoneDate       string        `json:"doneDate" jsonschema:"Completion date in YYYY-MM-DD format."`
	AmountKopecks  *int64        `json:"amountKopecks,omitempty" jsonschema:"Optional positive integer cost in Russian kopecks (100 kopecks = 1 RUB). When supplied, a linked expense entry is created automatically."`
	OdometerKm     *int64        `json:"odometerKm,omitempty" jsonschema:"Optional positive integer odometer reading in kilometers (1 to 9999999)."`
	Comment        string        `json:"comment,omitempty" jsonschema:"Optional comment up to 500 characters."`
}

type addOdometerReadingInput struct {
	CarID          *domain.CarID `json:"carId,omitempty" jsonschema:"Choose an active carId via list_cars. If omitted, defaults to the first active car. Use the same car for retries."`
	IdempotencyKey string        `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters) to safely deduplicate retries. Use a new key for each distinct odometer reading."`
	RecordedDate   string        `json:"recordedDate" jsonschema:"Date the odometer reading was recorded in YYYY-MM-DD format."`
	OdometerKm     int64         `json:"odometerKm" jsonschema:"Positive integer odometer reading in kilometers (1 to 9999999)."`
}

type addTireChangeoverInput struct {
	CarID          domain.CarID `json:"carId" jsonschema:"ID of the active car you own, from list_cars."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters). Reuse it when retrying the same changeover."`
	Season         string       `json:"season" jsonschema:"Season of the set installed on the car: summer or winter."`
	Date           string       `json:"date" jsonschema:"Changeover date in YYYY-MM-DD format."`
	OdometerKm     int64        `json:"odometerKm" jsonschema:"Odometer reading at the changeover in kilometers (1 to 9999999)."`
}

type addOpenIssueInput struct {
	CarID              *domain.CarID `json:"carId,omitempty" jsonschema:"Choose an active carId via list_cars. If omitted, defaults to the first active car. Use the same car for retries."`
	IdempotencyKey     string        `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters) to safely deduplicate retries. Use a new key for each distinct issue."`
	Title              string        `json:"title" jsonschema:"Short non-blank issue title (up to 120 characters)."`
	Severity           string        `json:"severity" jsonschema:"Issue severity: low, medium, or high."`
	ReportedDate       string        `json:"reportedDate" jsonschema:"Date the issue was noticed in YYYY-MM-DD format."`
	Description        string        `json:"description,omitempty" jsonschema:"Optional issue details up to 1000 characters."`
	ReportedOdometerKm *int64        `json:"reportedOdometerKm,omitempty" jsonschema:"Optional positive integer odometer reading in kilometers (1 to 9999999)."`
}

func toolPermission(tool string) store.CarPerm {
	switch tool {
	case "get_car_cover_style", "get_car_passport", "get_attachments", "get_import_status", "get_record_history":
		return store.PermRead
	case "add_tire_changeover":
		return store.PermManage
	}
	switch toolScopes(tool) {
	case store.MCPRead:
		return store.PermRead
	case store.MCPWrite, store.MCPEditExpenses, store.MCPImportExpenses, store.MCPAttachments, store.MCPEditRecords:
		return store.PermRecord
	default:
		return store.PermManage
	}
}

func (a *adapter) authorizeCar(ctx context.Context, userID domain.UserID, id domain.CarID, perm store.CarPerm) (domain.CarScope, error) {
	refresh := a.refresh
	if refreshed, ok := ctx.Value(refreshedOwnerKey{}).(map[domain.UserID]struct{}); ok && refresh != nil {
		next := refresh
		refresh = func(refreshCtx context.Context, ownerID domain.UserID) error {
			if _, done := refreshed[ownerID]; done {
				return nil
			}
			return next(refreshCtx, ownerID)
		}
	}
	return caraccess.Authorize(ctx, a.store, refresh, userID, id, perm)
}

func (a *adapter) carReadStore(ctx context.Context, carID *domain.CarID, tool string) (garageCarReadStore, error) {
	return a.carStore(ctx, carID, tool)
}

func (a *adapter) carStore(ctx context.Context, carID *domain.CarID, tool string) (garageCarStore, error) {
	perm := toolPermission(tool)
	userID, ok := ctx.Value(authenticatedUserKey{}).(domain.UserID)
	if !ok {
		return nil, errors.New("authentication required")
	}
	grant := carGrant(ctx)
	var id domain.CarID
	if carID == nil && grant.TokenID != 0 {
		id = grant.Active
	} else if carID == nil {
		scope, err := a.store.ActiveCarScope(ctx, userID)
		if errors.Is(err, store.ErrNotFound) {
			if perm == store.PermRead {
				return nil, errors.New("no active car; specify carId for a car you can open")
			}
			return nil, errors.New("no active car; specify carId for a car you own")
		}
		if err != nil {
			return nil, mapWriteError(tool, err)
		}
		id = scope.CarID
	} else {
		if *carID <= 0 {
			return nil, &domain.ValidationError{Field: "carId", Message: "must be a positive integer"}
		}
		id = *carID
	}
	if !grant.Allows(id) {
		return nil, errors.New("car not found")
	}
	scope, err := a.authorizeCar(ctx, userID, id, perm)
	if errors.Is(err, store.ErrNotFound) || (err == nil && grant.TokenID != 0 && scope.UserID != userID) {
		return nil, errors.New("car not found")
	}
	if errors.Is(err, domain.ErrAccessReadOnly) {
		return nil, errAccessReadOnly
	}
	if errors.Is(err, store.ErrCarForbidden) {
		return nil, errors.New("only the garage owner can do that")
	}
	if err != nil {
		return nil, mapWriteError(tool, err)
	}
	car := a.forCar(scope)
	switch tool {
	case "add_expense", "preview_import_expenses", "commit_import_expenses", "get_import_status", "rollback_import",
		"compare_ownership", "summary", "service-book", "passport":
		err = requireRubleLedger(ctx, car)
	default:
		if readsRubleAmounts(tool) {
			err = requireRubleLedger(ctx, car)
		}
	}
	if err != nil {
		return nil, mapWriteError(tool, err)
	}
	return car, nil
}

var errAccessReadOnly = errors.New("READ_ONLY")

func (a *adapter) registerWriteTools(server *mcp.Server) {
	mcp.AddTool(server, writeTool("add_expense", "Add expense",
		"Append an expense with either amountRubles (decimal string) or amountKopecks (integer). Set isFullTank=false for partial fuel purchases. Retrying the same key and data returns the same ID with created=false."), a.addExpense)
	mcp.AddTool(server, writeTool("add_service_log", "Add service log",
		"Append completed service, repair, or document work and return its ID. When amountKopecks is provided, also creates a linked expense. Retrying the same key and data returns the same ID with created=false."), a.addServiceLog)
	mcp.AddTool(server, writeTool("add_odometer_reading", "Add odometer reading",
		"Append a manual odometer reading and return its ID. Retrying the same key and data returns the same ID with created=false."), a.addOdometerReading)
	mcp.AddTool(server, writeTool("add_tire_changeover", "Add seasonal tire changeover",
		"Record a seasonal tire changeover in the car's Tires history. Ask for the installed season, date, and odometer reading at the changeover if missing. Returns the record ID with created=false for an existing entry."), a.addTireChangeover)
	mcp.AddTool(server, writeTool("add_open_issue", "Add open issue",
		"Append a new open vehicle issue and return its ID. Retrying the same key and data returns the same ID with created=false."), a.addOpenIssue)
}

func (a *adapter) addExpense(ctx context.Context, _ *mcp.CallToolRequest, in addExpenseInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_expense"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	changes, err := in.changes(&in.Date, &in.Category)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	if changes.Amount == nil {
		return nil, writeReceipt{}, errExpenseAmount
	}
	car, err := a.carStore(ctx, in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	id, created, err := car.MCPAddExpense(ctx, changes, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: id, Created: created}, nil
}

func (a *adapter) addServiceLog(ctx context.Context, _ *mcp.CallToolRequest, in addServiceLogInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_service_log"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}

	var amount *domain.Kopecks
	if in.AmountKopecks != nil {
		v := domain.Kopecks(*in.AmountKopecks)
		amount = &v
	}
	input := domain.CreateServiceLogInput{
		Kind:  domain.ServiceLogKind(strings.TrimSpace(in.Kind)),
		Title: strings.TrimSpace(in.Title),
		WorkInput: domain.WorkInput{
			DoneDate:   strings.TrimSpace(in.DoneDate),
			OdometerKm: in.OdometerKm,
			Amount:     amount,
			Comment:    in.Comment,
		},
	}
	if err := validateCSVText("title", input.Title); err != nil {
		return nil, writeReceipt{}, err
	}
	if err := rejectFutureDate("doneDate", input.DoneDate); err != nil {
		return nil, writeReceipt{}, err
	}

	car, err := a.carStore(ctx, in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	if amount != nil {
		if err := requireRubleLedger(ctx, car); err != nil {
			return nil, writeReceipt{}, mapWriteError(tool, err)
		}
	}
	res, created, err := car.CreateServiceLog(ctx, input, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	log := res.Log
	if !created && (log.Kind != input.Kind || log.Title != input.Title || log.DoneDate != input.DoneDate ||
		log.Comment != input.Comment || !equalOptional(log.OdometerKm, input.OdometerKm) || !equalOptional(log.Amount, input.Amount)) {
		return nil, writeReceipt{}, mapWriteError(tool, store.ErrIdempotencyConflict)
	}
	return nil, writeReceipt{ID: log.ID, Created: created}, nil
}

func (a *adapter) addOdometerReading(ctx context.Context, _ *mcp.CallToolRequest, in addOdometerReadingInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_odometer_reading"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}

	recordedDate := strings.TrimSpace(in.RecordedDate)
	if err := domain.ValidateReading(in.OdometerKm, recordedDate); err != nil {
		return nil, writeReceipt{}, err
	}
	if err := rejectFutureDate("recordedDate", recordedDate); err != nil {
		return nil, writeReceipt{}, err
	}
	car, err := a.carStore(ctx, in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	reading, created, err := mileage.RecordWithKey(ctx, car, in.OdometerKm, recordedDate, key)
	if errors.Is(err, mileage.ErrReplayMismatch) {
		err = store.ErrIdempotencyConflict
	}
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: reading.ID, Created: created}, nil
}

func (a *adapter) addTireChangeover(ctx context.Context, _ *mcp.CallToolRequest, in addTireChangeoverInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_tire_changeover"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	car, err := a.carStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	change := domain.TireChangeoverInput{
		Season:     domain.TireSeason(strings.TrimSpace(in.Season)),
		Date:       strings.TrimSpace(in.Date),
		OdometerKm: in.OdometerKm,
	}
	id, created, err := car.MCPAddTireChangeover(ctx, change, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	return nil, writeReceipt{ID: id, Created: created}, nil
}

func (a *adapter) addOpenIssue(ctx context.Context, _ *mcp.CallToolRequest, in addOpenIssueInput) (*mcp.CallToolResult, writeReceipt, error) {
	const tool = "add_open_issue"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, writeReceipt{}, err
	}

	issue := domain.CarIssue{
		Title:              strings.TrimSpace(in.Title),
		Description:        in.Description,
		Severity:           domain.IssueSeverity(strings.TrimSpace(in.Severity)),
		ReportedDate:       strings.TrimSpace(in.ReportedDate),
		ReportedOdometerKm: in.ReportedOdometerKm,
	}
	if err := validateCSVText("title", issue.Title); err != nil {
		return nil, writeReceipt{}, err
	}
	if err := rejectFutureDate("reportedDate", issue.ReportedDate); err != nil {
		return nil, writeReceipt{}, err
	}

	car, err := a.carStore(ctx, in.CarID, tool)
	if err != nil {
		return nil, writeReceipt{}, err
	}
	saved, created, err := car.CreateIssueWithKey(ctx, issue, key)
	if err != nil {
		return nil, writeReceipt{}, mapWriteError(tool, err)
	}
	if !created && (saved.Title != issue.Title || saved.Description != issue.Description || saved.Severity != issue.Severity ||
		saved.ReportedDate != issue.ReportedDate || !equalOptional(saved.ReportedOdometerKm, issue.ReportedOdometerKm)) {
		return nil, writeReceipt{}, mapWriteError(tool, store.ErrIdempotencyConflict)
	}
	return nil, writeReceipt{ID: saved.ID, Created: created}, nil
}

func rejectFutureDate(field, date string) error {
	if date > domain.MaxClientToday() {
		return &domain.ValidationError{Field: field, Message: "must not be a future date"}
	}
	return nil
}

func mcpIdempotencyKey(tool, raw string) (string, error) {
	if utf8.RuneCountInString(raw) > maxIdempotencyKeyRunes {
		return "", &domain.ValidationError{Field: "idempotencyKey", Message: "must be at most 128 characters"}
	}
	key := strings.TrimSpace(raw)
	if key == "" {
		return "", &domain.ValidationError{Field: "idempotencyKey", Message: "must be a non-blank string up to 128 characters"}
	}
	sum := sha256.Sum256([]byte(key))
	return fmt.Sprintf("mcp:%s:%x", tool, sum), nil
}

func validateCSVText(field, value string) error {
	leading := strings.TrimLeftFunc(value, func(r rune) bool {
		return r == '\uFEFF' || unicode.IsSpace(r) && !strings.ContainsRune("\t\r\n", r)
	})
	first, _ := utf8.DecodeRuneInString(leading)
	if strings.ContainsRune("=+-@\t\r\n＝＋－＠", first) {
		return &domain.ValidationError{Field: field, Message: "use plain text at the start of a field that can be exported to CSV"}
	}
	return nil
}

func equalOptional[T comparable](a, b *T) bool {
	return a == b || a != nil && b != nil && *a == *b
}

func mapWriteError(tool string, err error) error {
	var valErr *domain.ValidationError
	if errors.As(err, &valErr) {
		return valErr
	}
	if errors.Is(err, store.ErrRecordForbidden) {
		return errors.New("family editors can only change their own records")
	}
	if errors.Is(err, store.ErrNotFound) {
		return errors.New("record or active car not found")
	}
	if errors.Is(err, store.ErrIdempotencyConflict) {
		return errors.New("idempotencyKey: already used for a record with different data")
	}
	if errors.Is(err, store.ErrMediaQuotaExceeded) {
		return errors.New("car media quota exceeded; remove files from this car and try again")
	}
	if errors.Is(err, store.ErrCarLimit) {
		return errors.New("active car limit reached; archive an active car first")
	}
	if errors.Is(err, store.ErrOnboardingClosed) {
		return errors.New("initial setup is already completed or the car is archived")
	}
	slog.Error("mcp write tool failed", "tool", tool, "error", err)
	return errors.New("failed to save record")
}

func writeTool(name, title, description string) *mcp.Tool {
	destructive := false
	openWorld := false
	return &mcp.Tool{
		Meta:        appMeta(name),
		Name:        name,
		Title:       title,
		Description: description,
		Annotations: &mcp.ToolAnnotations{
			ReadOnlyHint:    false,
			DestructiveHint: &destructive,
			IdempotentHint:  true,
			OpenWorldHint:   &openWorld,
		},
	}
}
