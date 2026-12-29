package garagemcp

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type importRowInput struct {
	Date     string `json:"date" jsonschema:"Expense date in YYYY-MM-DD or YYYY-MM with datePrecision month, no later than today."`
	Category string `json:"category" jsonschema:"Expense category: fuel, service, wash, parking, insurance, tires, or other."`
	expenseFields
}

type previewImportInput struct {
	CarID domain.CarID     `json:"carId" jsonschema:"ID of the active car you can edit."`
	Rows  []importRowInput `json:"rows" jsonschema:"Expense rows to validate, deduplicate and preview before writing."`
}

type commitImportInput struct {
	CarID          domain.CarID `json:"carId" jsonschema:"ID of the active car containing the preview."`
	ImportID       int64        `json:"importId" jsonschema:"ID returned by preview_import_expenses."`
	SkipRows       []int        `json:"skipRows,omitempty" jsonschema:"Optional 1-based row numbers to skip. Duplicates and invalid rows are never created."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters). Reuse it to retry this same commit."`
}

type importStatusInput struct {
	CarID    domain.CarID `json:"carId" jsonschema:"ID of the car containing the import."`
	ImportID int64        `json:"importId" jsonschema:"ID returned by preview_import_expenses."`
}

type rollbackImportInput struct {
	CarID          domain.CarID `json:"carId" jsonschema:"ID of the car containing the import."`
	ImportID       int64        `json:"importId" jsonschema:"ID of the committed import to roll back."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Required non-blank client key (up to 128 characters). Reuse it to retry this same rollback."`
}

type importActionResult struct {
	store.MCPImportStatus
	Replayed bool `json:"replayed"`
}

func importRow(row importRowInput) store.MCPImportInputRow {
	patch, err := row.expenseFields.changes(&row.Date, &row.Category)
	if err != nil {
		return store.MCPImportInputRow{Error: importValidationError(err)}
	}
	expense, err := patch.Expense()
	if err != nil {
		return store.MCPImportInputRow{Error: importValidationError(err)}
	}
	return store.MCPImportInputRow{Expense: expense}
}

func importValidationError(err error) *store.MCPImportRowError {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		return &store.MCPImportRowError{Field: validation.Field, Message: validation.Message}
	}
	return &store.MCPImportRowError{Message: err.Error()}
}

func mapImportError(tool string, err error) error {
	var validation *domain.ValidationError
	if errors.As(err, &validation) {
		return validation
	}
	if errors.Is(err, store.ErrNotFound) {
		return errors.New("import not found for this car and actor")
	}
	if errors.Is(err, store.ErrRecordForbidden) {
		return errors.New("family editors can only change their own records")
	}
	if errors.Is(err, store.ErrIdempotencyConflict) {
		return errors.New("idempotencyKey: already used for an import action with different data")
	}
	return mapWriteError(tool, err)
}

func importTool(name, title, description string, readOnly, destructive, idempotent bool) *mcp.Tool {
	openWorld := false
	return &mcp.Tool{
		Meta:        appMeta(name),
		Name:        name,
		Title:       title,
		Description: description,
		Annotations: &mcp.ToolAnnotations{
			ReadOnlyHint:    readOnly,
			DestructiveHint: &destructive,
			IdempotentHint:  idempotent,
			OpenWorldHint:   &openWorld,
		},
	}
}

func (a *adapter) importStore(ctx context.Context, carID *domain.CarID, tool string) (mcpImportWriteStore, error) {
	return a.carStore(ctx, carID, tool)
}

func (a *adapter) registerImports(server *mcp.Server) {
	mcp.AddTool(server, importTool("preview_import_expenses", "Preview expense import",
		"Validate, deduplicate and total a list of expenses without writing them. Returns a durable expiring importId and per-row statuses (ready, possible, duplicate, invalid). Confirm the preview with the user before commit_import_expenses.",
		false, false, false), a.previewImportExpenses)
	mcp.AddTool(server, importTool("commit_import_expenses", "Commit expense import",
		"Atomically write the selected rows of a previewed import and return a per-row report (created, skipped, duplicate, error). Duplicates are rechecked against the current journal. Replaying the same idempotencyKey returns the same import without creating records twice.",
		false, false, true), a.commitImportExpenses)
	mcp.AddTool(server, importTool("get_import_status", "Get import status",
		"Read an import preview or committed report by importId, including row statuses and totals. Only the actor who created the import can read it.",
		true, false, true), a.getImportStatus)
	mcp.AddTool(server, importTool("rollback_import", "Roll back expense import",
		"Delete the expenses created by your committed import, refusing the whole rollback if any row was edited, deleted, linked, or has attachments. Only the actor who created the import can roll it back.",
		false, true, true), a.rollbackImport)
}

func (a *adapter) previewImportExpenses(ctx context.Context, _ *mcp.CallToolRequest, in previewImportInput) (*mcp.CallToolResult, store.MCPImportStatus, error) {
	const tool = "preview_import_expenses"
	car, err := a.importStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, store.MCPImportStatus{}, mapImportError(tool, err)
	}
	rows := make([]store.MCPImportInputRow, len(in.Rows))
	for i, row := range in.Rows {
		rows[i] = importRow(row)
	}
	result, err := car.MCPPreviewImport(ctx, rows)
	if err != nil {
		return nil, store.MCPImportStatus{}, mapImportError(tool, err)
	}
	return nil, result, nil
}

func (a *adapter) commitImportExpenses(ctx context.Context, _ *mcp.CallToolRequest, in commitImportInput) (*mcp.CallToolResult, importActionResult, error) {
	const tool = "commit_import_expenses"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, importActionResult{}, err
	}
	car, err := a.importStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, importActionResult{}, mapImportError(tool, err)
	}
	status, created, err := car.MCPCommitImport(ctx, in.ImportID, in.SkipRows, key)
	if err != nil {
		return nil, importActionResult{}, mapImportError(tool, err)
	}
	return nil, importActionResult{MCPImportStatus: status, Replayed: !created}, nil
}

func (a *adapter) getImportStatus(ctx context.Context, _ *mcp.CallToolRequest, in importStatusInput) (*mcp.CallToolResult, store.MCPImportStatus, error) {
	const tool = "get_import_status"
	car, err := a.carReadStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, store.MCPImportStatus{}, mapImportError(tool, err)
	}
	status, err := car.MCPImportStatus(ctx, in.ImportID)
	if err != nil {
		return nil, store.MCPImportStatus{}, mapImportError(tool, err)
	}
	return nil, status, nil
}

func (a *adapter) rollbackImport(ctx context.Context, _ *mcp.CallToolRequest, in rollbackImportInput) (*mcp.CallToolResult, importActionResult, error) {
	const tool = "rollback_import"
	key, err := mcpIdempotencyKey(tool, in.IdempotencyKey)
	if err != nil {
		return nil, importActionResult{}, err
	}
	car, err := a.importStore(ctx, &in.CarID, tool)
	if err != nil {
		return nil, importActionResult{}, mapImportError(tool, err)
	}
	status, created, err := car.MCPRollbackImport(ctx, in.ImportID, key)
	if err != nil {
		return nil, importActionResult{}, mapImportError(tool, err)
	}
	return nil, importActionResult{MCPImportStatus: status, Replayed: !created}, nil
}
