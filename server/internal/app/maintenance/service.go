// Package maintenance coordinates service records, their payments and schedules.
package maintenance

import (
	"context"
	"strings"

	"checkin/server/internal/domain"
)

type ServiceLogResult struct {
	Log     domain.ServiceLog `json:"log"`
	Expense *domain.Expense   `json:"expense"`
	Car     domain.Car        `json:"car"`
}

// LogWriter writes a job and its optional new expense in the same transaction.
type LogWriter interface {
	CreatePayment(context.Context, domain.Expense) (domain.Expense, error)
	SaveLog(context.Context, domain.ServiceLog, []domain.SupplyUse, *domain.Expense) (ServiceLogResult, error)
}

type WorkStore interface {
	LogWriter
	ClaimPayment(context.Context, int64) (domain.Kopecks, error)
}

type ServiceStore interface {
	WorkStore
	CheckMaintenanceLink(context.Context, *int64) error
	SetLogZones(context.Context, int64, []domain.ServiceZone) error
}

func CreateServiceLog(ctx context.Context, store ServiceStore, input domain.CreateServiceLogInput) (ServiceLogResult, error) {
	var result ServiceLogResult
	var err error
	input.Title = strings.TrimSpace(input.Title)
	if err = domain.ValidateCreateServiceLog(input); err != nil {
		return result, err
	}
	if err = store.CheckMaintenanceLink(ctx, input.MaintenanceItemID); err != nil {
		return result, err
	}
	log := NewServiceLog(input.Kind, input.Title, input.WorkInput)
	log.MaintenanceItemID = input.MaintenanceItemID
	result, err = RecordWork(ctx, store, log, input.WorkInput, domain.Service)
	if err != nil {
		return result, err
	}
	if input.Zones != nil && input.Kind != domain.LogDocument {
		if err = store.SetLogZones(ctx, result.Log.ID, input.Zones); err != nil {
			return result, err
		}
	}

	return result, nil
}

func ExpenseCategory(category *domain.Category, fallback domain.Category) domain.Category {
	if category == nil {
		return fallback
	}
	return *category
}

func ExpenseComment(title, comment string) string {
	comment = strings.TrimSpace(comment)
	if comment == "" {
		return title
	}
	combined := title + " · " + comment
	if runes := []rune(combined); len(runes) > 500 {
		return string(runes[:500])
	}
	return combined
}

func NewServiceLog(kind domain.ServiceLogKind, title string, input domain.WorkInput) domain.ServiceLog {
	return domain.ServiceLog{
		Kind: kind, Title: title, DoneDate: input.DoneDate, OdometerKm: input.OdometerKm,
		Amount: input.Amount, ExpenseID: input.ExpenseID, Comment: input.Comment,
	}
}

// A single job uses the whole existing payment for its maintenance forecast.
func RecordWork(ctx context.Context, store WorkStore, log domain.ServiceLog, input domain.WorkInput, fallback domain.Category) (ServiceLogResult, error) {
	if log.ExpenseID != nil {
		if log.Kind == domain.LogDocument {
			return ServiceLogResult{}, &domain.ValidationError{Field: "expenseId", Message: "Платёж за обслуживание можно связать с ремонтом или ТО."}
		}
		amount, err := store.ClaimPayment(ctx, *log.ExpenseID)
		if err != nil {
			return ServiceLogResult{}, err
		}

		log.Amount = &amount
	}
	return AppendLog(ctx, store, log, input.Supplies, ExpenseCategory(input.ExpenseCategory, fallback), input.TripID)
}

// AppendLog preserves allocated amounts for itemized orders. Only a job
// without an existing payment can generate a new expense.
func AppendLog(ctx context.Context, store LogWriter, log domain.ServiceLog, uses []domain.SupplyUse, category domain.Category, tripID *int64) (ServiceLogResult, error) {
	var payment *domain.Expense
	if log.ExpenseID == nil && log.Amount != nil {
		expense, err := store.CreatePayment(ctx, domain.Expense{
			Date: log.DoneDate, Category: category, TripID: tripID, Amount: *log.Amount, OdometerKm: log.OdometerKm,
			Comment: ExpenseComment(log.Title, log.Comment), Source: domain.Manual, IsFullTank: true,
		})
		if err != nil {
			return ServiceLogResult{}, err
		}

		payment = &expense
	}
	return store.SaveLog(ctx, log, uses, payment)
}
