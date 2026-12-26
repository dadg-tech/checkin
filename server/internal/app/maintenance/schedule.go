package maintenance

import (
	"context"

	"checkin/server/internal/domain"
)

func ValidateNewMaintenance(item domain.MaintenanceItem, zones []domain.ServiceZone) error {
	if item.Kind != domain.MaintenanceService && len(zones) > 0 {
		return &domain.ValidationError{Field: "zones", Message: "Узлы можно указывать только для обслуживания."}
	}
	return domain.ValidateMaintenance(item)
}

func initialSchedule(item *domain.MaintenanceItem, carKm int64, today string) error {
	if item.DueDate == nil && item.IntervalMonths != nil {
		base := today
		if item.LastDoneDate != nil {
			base = *item.LastDoneDate
		}
		date := domain.AddCalendarMonths(base, *item.IntervalMonths)
		item.DueDate = &date
	}
	if item.DueOdometerKm == nil && item.IntervalKm != nil {
		base := carKm
		if item.LastDoneOdometerKm != nil {
			base = *item.LastDoneOdometerKm
		}
		if base <= 0 {
			return &domain.ValidationError{Field: "dueOdometerKm", Message: "Запишите пробег или укажите пробег следующего обслуживания."}
		}
		next := base + *item.IntervalKm
		item.DueOdometerKm = &next
	}

	return domain.ValidateSchedule(item.DueDate, item.DueOdometerKm)
}

func PostponeSchedule(input domain.PostponeMaintenanceInput, today string) func(*domain.MaintenanceItem, int64) {
	return func(item *domain.MaintenanceItem, odometerKm int64) {
		switch {
		case input.DueDate != nil:
			item.DueDate = input.DueDate
		case input.PostponeDays != nil:
			base := today
			if item.DueDate != nil {
				base = max(base, *item.DueDate)
			}
			date := domain.AddCalendarDays(base, *input.PostponeDays)
			item.DueDate = &date
		}
		switch {
		case input.DueOdometerKm != nil:
			item.DueOdometerKm = input.DueOdometerKm
		case input.PostponeKm != nil:
			base := odometerKm
			if item.DueOdometerKm != nil {
				base = max(base, *item.DueOdometerKm)
			}
			km := base + *input.PostponeKm
			item.DueOdometerKm = &km
		}
	}
}

func Reschedule(item *domain.MaintenanceItem, input domain.CompleteMaintenanceInput, carKm int64) error {
	item.LastDoneDate = &input.DoneDate
	base := carKm
	if input.OdometerKm != nil {
		item.LastDoneOdometerKm = input.OdometerKm
		base = *input.OdometerKm
	}
	item.DueDate = input.NextDueDate
	if item.DueDate == nil && item.IntervalMonths != nil {
		date := domain.AddCalendarMonths(input.DoneDate, *item.IntervalMonths)
		item.DueDate = &date
	}
	item.DueOdometerKm = input.NextDueOdometerKm
	if item.DueOdometerKm == nil && item.IntervalKm != nil && base > 0 {
		km := base + *item.IntervalKm
		item.DueOdometerKm = &km
	}
	return domain.ValidateSchedule(item.DueDate, item.DueOdometerKm)
}

// ItemWriter persists the item and returns its generated fields in place.
type ItemWriter func(context.Context, *domain.MaintenanceItem) error

// CreateMaintenance runs after ValidateNewMaintenance and replay checks.
func CreateMaintenance(ctx context.Context, item domain.MaintenanceItem, carKm int64, today string, insert ItemWriter) (domain.MaintenanceItem, error) {
	if err := initialSchedule(&item, carKm, today); err != nil {
		return item, err
	}
	if err := insert(ctx, &item); err != nil {
		return item, err
	}
	return domain.EvaluateMaintenance(item, carKm, today), nil
}

func ChangeMaintenance(ctx context.Context, item domain.MaintenanceItem, carKm int64, today string, apply func(*domain.MaintenanceItem, int64), write ItemWriter) (domain.MaintenanceItem, error) {
	unscheduled := item.Kind == domain.MaintenanceService && !item.HasSchedule() && item.LastDoneDate == nil
	apply(&item, carKm)
	validate := domain.ValidateMaintenance
	if unscheduled && !item.HasSchedule() {
		validate = domain.ValidateUnscheduledMaintenance
	}
	if err := validate(item); err != nil {
		return item, err
	}
	if err := write(ctx, &item); err != nil {
		return item, err
	}
	return domain.EvaluateMaintenance(item, carKm, today), nil
}
