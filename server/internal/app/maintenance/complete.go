package maintenance

import (
	"context"

	"checkin/server/internal/domain"
)

type CompleteMaintenanceResult struct {
	ServiceLogResult
	Item domain.MaintenanceItem `json:"item"`
}

type CompletionStore interface {
	WorkStore
	WriteMaintenance(context.Context, *domain.MaintenanceItem) error
	Attach(context.Context, domain.Attachment) error
	ReloadMaintenance(context.Context, int64) (domain.MaintenanceItem, error)
	RecordCompletion(context.Context, domain.ServiceLog, int64) error
}

// CompleteMaintenance runs after replay and reminder version checks, inside
// the caller's transaction so a failed schedule or attachment rolls back payment.
func CompleteMaintenance(ctx context.Context, store CompletionStore, item domain.MaintenanceItem, input domain.CompleteMaintenanceInput, today string, attachment *domain.Attachment) (CompleteMaintenanceResult, error) {
	var result CompleteMaintenanceResult
	kind := domain.LogService
	defaultCategory := domain.Service
	if item.Kind == domain.MaintenanceDocument {
		kind, defaultCategory = domain.LogDocument, domain.Insurance
	}
	if err := domain.ValidateCompleteMaintenance(input); err != nil {
		return result, err
	}

	log := NewServiceLog(kind, item.Title, input.WorkInput)
	log.MaintenanceItemID = &item.ID
	var err error
	result.ServiceLogResult, err = RecordWork(ctx, store, log, input.Supplies, ExpenseCategory(input.ExpenseCategory, defaultCategory))
	if err != nil {
		return result, err
	}
	if err = Reschedule(&item, input, result.Car.OdometerKm); err != nil {
		return result, err
	}
	if err = store.WriteMaintenance(ctx, &item); err != nil {
		return result, err
	}
	if attachment != nil {
		att := *attachment
		att.ExpenseID = nil
		att.ServiceLogID = &result.Log.ID
		if err = store.Attach(ctx, att); err != nil {
			return result, err
		}
		result.Log.AttachmentCount++
	}
	item, err = store.ReloadMaintenance(ctx, item.ID)
	if err != nil {
		return result, err
	}
	result.Item = domain.EvaluateMaintenance(item, result.Car.OdometerKm, today)
	err = store.RecordCompletion(ctx, result.Log, item.ID)
	return result, err
}
