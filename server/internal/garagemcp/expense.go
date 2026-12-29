package garagemcp

import (
	"context"
	"errors"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type expenseFields struct {
	AmountKopecks         *domain.Kopecks           `json:"amountKopecks,omitempty" jsonschema:"Positive integer in kopecks (100 kopecks = 1 RUB). Use instead of amountRubles."`
	AmountRubles          *string                   `json:"amountRubles,omitempty" jsonschema:"Positive ruble amount as a decimal string with at most two fractional digits, e.g. 1250.50. Use instead of amountKopecks."`
	LitersML              *int64                    `json:"litersMl,omitempty" jsonschema:"Positive fuel volume in milliliters (42500 for 42.5 L)."`
	IsFullTank            *bool                     `json:"isFullTank,omitempty" jsonschema:"Fuel only. True for a full tank, false for partial refuelling. Deprecated alias for tankStatus full/partial; defaults to full on creation."`
	TankStatus            *string                   `json:"tankStatus,omitempty" jsonschema:"Fuel only: full, partial or unknown. Use unknown for bank statement rows where the tank state is unknown; unknown is excluded from consumption intervals."`
	OdometerKm            *int64                    `json:"odometerKm,omitempty" jsonschema:"Positive integer odometer reading in kilometers."`
	Comment               *string                   `json:"comment,omitempty" jsonschema:"Plain text up to 500 characters. An empty string clears the comment."`
	Source                *string                   `json:"source,omitempty" jsonschema:"Entry or bank source: manual, qr, photo, voice, sber, tbank, alfa, notice or bank. Defaults to manual."`
	ExternalTransactionID *string                   `json:"externalTransactionId,omitempty" jsonschema:"Stable bank or external transaction identifier up to 200 characters. Repeated writes with the same source and id reuse the existing expense."`
	DatePrecision         *string                   `json:"datePrecision,omitempty" jsonschema:"Date precision: day (default) or month. With month, date may be YYYY-MM; it is stored on the first day of that month."`
	Subcategory           *string                   `json:"subcategory,omitempty" jsonschema:"Optional expense subcategory up to 60 characters, e.g. tire_set or tires."`
	LineItems             *[]domain.ExpenseLineItem `json:"lineItems,omitempty" jsonschema:"Structured part, work or material positions: kind (part|work|material|other), name, quantity, optional unit and unitPriceKopecks, amountKopecks."`
	RefundOfExpenseID     *int64                    `json:"refundOfExpenseId,omitempty" jsonschema:"Expense ID this entry refunds. Use 0 to clear on update. A refund reduces reports and TCO instead of adding a new cost."`
	RefundReason          *string                   `json:"refundReason,omitempty" jsonschema:"Reason for the refund, required when refundOfExpenseId is set."`
	Links                 *[]domain.ExpenseLink     `json:"links,omitempty" jsonschema:"Typed links to related records: type, targetType (expense|service_log|work_order|attachment|part|line_item|document|supply|inspection|symptom|tire_set|external), targetId (positive integer, work_order uses expense ID and line_item uses one-based position). Use targetKey instead for an installed part UUID or tire_set season. Replaces the link list on update."`
}

var errExpenseAmount = errors.New("supply exactly one of amountRubles (for example \"1250.50\") or amountKopecks (125050)")

func (in expenseFields) changes(date, category *string) (store.ExpenseChanges, error) {
	patch := store.ExpenseChanges{
		Amount: in.AmountKopecks, LitersML: in.LitersML, IsFullTank: in.IsFullTank,
		OdometerKm: in.OdometerKm, Comment: in.Comment,
	}
	if in.AmountRubles != nil {
		if in.AmountKopecks != nil {
			return patch, errExpenseAmount
		}
		amount, err := domain.ParseAutomationRubles(*in.AmountRubles)
		if err != nil {
			return patch, &domain.ValidationError{Field: "amountRubles", Message: "use a positive decimal string such as 1250.50"}
		}
		patch.Amount = &amount
	}
	if in.Source != nil {
		source := domain.EntrySource(strings.TrimSpace(strings.ToLower(*in.Source)))
		if !source.Valid() {
			return patch, &domain.ValidationError{Field: "source", Message: "expected manual, qr, photo, voice, sber, tbank, alfa, notice or bank"}
		}
		patch.Source = &source
	}
	if in.ExternalTransactionID != nil {
		value := strings.TrimSpace(*in.ExternalTransactionID)
		if err := domain.ValidateLength("externalTransactionId", value, 200); err != nil {
			return patch, err
		}
		if strings.ContainsAny(value, "\r\n\x00") {
			return patch, &domain.ValidationError{Field: "externalTransactionId", Message: "must be a single line of plain text"}
		}
		patch.ExternalTransactionID = &value
	}
	var precision domain.DatePrecision
	precisionSet := false
	if in.DatePrecision != nil {
		precision = domain.DatePrecision(strings.ToLower(strings.TrimSpace(*in.DatePrecision)))
		if !precision.Valid() {
			return patch, &domain.ValidationError{Field: "datePrecision", Message: "expected day or month"}
		}
		precisionSet = true
		patch.DatePrecision = &precision
	}
	if in.TankStatus != nil {
		status := domain.TankStatus(strings.ToLower(strings.TrimSpace(*in.TankStatus)))
		if !status.Valid() {
			return patch, &domain.ValidationError{Field: "tankStatus", Message: "expected full, partial or unknown"}
		}
		if domain.ValidateTankChange(in.IsFullTank, &status) != nil {
			return patch, &domain.ValidationError{Field: "tankStatus", Message: "conflicts with isFullTank"}
		}
		patch.TankStatus = &status
	}
	if in.Subcategory != nil {
		value := strings.TrimSpace(*in.Subcategory)
		if err := domain.ValidateLength("subcategory", value, 60); err != nil {
			return patch, err
		}
		patch.Subcategory = &value
	}
	if in.RefundOfExpenseID != nil {
		value := *in.RefundOfExpenseID
		if value < 0 {
			return patch, &domain.ValidationError{Field: "refundOfExpenseId", Message: "must be a positive expense ID"}
		}
		patch.RefundOfExpenseID = &value
	}
	if in.RefundReason != nil {
		value := strings.TrimSpace(*in.RefundReason)
		if err := domain.ValidateLength("refundReason", value, 500); err != nil {
			return patch, err
		}
		patch.RefundReason = &value
	}
	if in.LineItems != nil {
		items := append([]domain.ExpenseLineItem(nil), (*in.LineItems)...)
		patch.LineItems = &items
	}
	if in.Links != nil {
		links := append([]domain.ExpenseLink(nil), (*in.Links)...)
		patch.Links = &links
	}
	if date != nil {
		dateValue := strings.TrimSpace(*date)
		if len(dateValue) == 7 {
			if _, err := domain.ParseMonth(dateValue); err != nil {
				return patch, &domain.ValidationError{Field: "date", Message: "use YYYY-MM or YYYY-MM-DD, no later than today"}
			}
			if dateValue > domain.MaxClientToday()[:7] {
				return patch, &domain.ValidationError{Field: "date", Message: "must not be a future date"}
			}
			if precisionSet && precision != domain.DateMonth {
				return patch, &domain.ValidationError{Field: "datePrecision", Message: "month date requires datePrecision month"}
			}
			if !precisionSet {
				precision = domain.DateMonth
				patch.DatePrecision = &precision
			}
		} else {
			if err := rejectFutureDate("date", dateValue); err != nil {
				return patch, err
			}
		}
		patch.Date = &dateValue
	}
	if category != nil {
		patch.Category = new(domain.Category(strings.TrimSpace(*category)))
	}
	if in.Comment != nil {
		if err := validateCSVText("comment", *in.Comment); err != nil {
			return patch, err
		}
	}
	return patch, nil
}

type expenseTarget struct {
	CarID          domain.CarID `json:"carId" jsonschema:"ID of the active car containing the expense."`
	ExpenseID      int64        `json:"expenseId" jsonschema:"ID of the expense on that car."`
	IdempotencyKey string       `json:"idempotencyKey" jsonschema:"Unique key up to 128 characters. Reuse only to retry this same action."`
}

func (in expenseTarget) request() actionRequest {
	return actionRequest{CarID: &in.CarID, IdempotencyKey: in.IdempotencyKey}
}

type updateExpenseInput struct {
	expenseTarget
	expenseFields
	Date     *string `json:"date,omitempty" jsonschema:"Corrected date in YYYY-MM-DD, or YYYY-MM with datePrecision month, no later than today."`
	Category *string `json:"category,omitempty" jsonschema:"fuel, service, wash, parking, insurance, tires, or other. Switching away from fuel clears refueling details."`
}

func (a *adapter) registerExpenseEdits(server *mcp.Server) {
	addAction(server, a, expensesWritePort, "update_expense", "Correct expense", "Change only the supplied fields on a standalone expense. Confirm the car, expense ID and changes with the user first.", updateExpense)
	addAction(server, a, expensesWritePort, "delete_expense", "Delete expense", "Archive a standalone expense without attachments. Restore it with restore_record. Confirm the car and expense ID with the user first.", deleteExpense)
}

func updateExpense(ctx context.Context, car mcpExpenseWriteStore, in updateExpenseInput, key string) (int64, bool, error) {
	patch, err := in.changes(in.Date, in.Category)
	if err != nil {
		return 0, false, err
	}
	return car.MCPUpdateExpense(ctx, in.ExpenseID, patch, key)
}

func deleteExpense(ctx context.Context, car mcpExpenseWriteStore, in expenseTarget, key string) (int64, bool, error) {
	return car.MCPDeleteExpense(ctx, in.ExpenseID, key)
}
