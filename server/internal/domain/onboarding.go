package domain

import (
	"regexp"
	"strings"
)

const (
	OnboardingStepWelcome       = "welcome"
	OnboardingStepCarProfile    = "car_profile"
	OnboardingStepAhaPrompt     = "aha_prompt"
	OnboardingStepFirstAction   = "first_action"
	OnboardingStepInterfaceTour = "interface_tour"
)

const (
	OnboardingOutcomeViewed         = "viewed"
	OnboardingOutcomeCompleted      = "completed"
	OnboardingOutcomeSkipped        = "skipped"
	OnboardingOutcomeAbandoned      = "abandoned"
	OnboardingOutcomeSTSScanned     = "sts_scanned"
	OnboardingOutcomeActionSelected = "action_selected"
	OnboardingOutcomeDismissed      = "dismissed"
)

const (
	OnboardingDetailReceipt   = "receipt"
	OnboardingDetailLastOrder = "last_order"
	OnboardingDetailBank      = "bank"
	OnboardingDetailManual    = "manual"
	OnboardingDetailSTS       = "sts"
	OnboardingDetailTourV1    = "tour_v1"
	OnboardingDetailOwner     = "owner"
	OnboardingDetailEditor    = "editor"
	OnboardingDetailGuest     = "guest"
)

type OnboardingEventInput struct {
	Step    string `json:"step"`
	Outcome string `json:"outcome"`
	Detail  string `json:"detail,omitempty"`
}

func (in OnboardingEventInput) Validate() error {
	switch in.Step {
	case OnboardingStepWelcome, OnboardingStepCarProfile, OnboardingStepAhaPrompt, OnboardingStepFirstAction, OnboardingStepInterfaceTour:
	default:
		return &ValidationError{Field: "step", Message: "Некорректный шаг онбординга."}
	}
	switch in.Outcome {
	case OnboardingOutcomeViewed, OnboardingOutcomeCompleted, OnboardingOutcomeSkipped, OnboardingOutcomeAbandoned,
		OnboardingOutcomeSTSScanned, OnboardingOutcomeActionSelected, OnboardingOutcomeDismissed:
	default:
		return &ValidationError{Field: "outcome", Message: "Некорректный результат шага онбординга."}
	}
	switch in.Detail {
	case "", OnboardingDetailReceipt, OnboardingDetailLastOrder, OnboardingDetailBank, OnboardingDetailManual,
		OnboardingDetailSTS, OnboardingDetailTourV1, OnboardingDetailOwner, OnboardingDetailEditor, OnboardingDetailGuest:
	default:
		return &ValidationError{Field: "detail", Message: "Некорректное значение детали онбординга."}
	}
	return nil
}

type InterfaceTourInput struct {
	Version string `json:"version"`
}

var interfaceTourVersionPattern = regexp.MustCompile(`^[a-z0-9_-]{1,32}$`)

func (in InterfaceTourInput) Validate() error {
	trimmed := strings.TrimSpace(in.Version)
	if !interfaceTourVersionPattern.MatchString(trimmed) {
		return &ValidationError{Field: "version", Message: "Укажите корректную версию тура интерфейса."}
	}
	return nil
}

type OnboardingInput struct {
	Skip bool `json:"skip"`
	CarSetup
	OdometerKm  *int64 `json:"odometerKm"`
	LastService *struct {
		Date       string `json:"date"`
		OdometerKm *int64 `json:"odometerKm"`
	} `json:"lastService"`
	Calendar *struct {
		IntervalMonths int64   `json:"intervalMonths"`
		IntervalKm     *int64  `json:"intervalKm"`
		FirstDueDate   *string `json:"firstDueDate"`
	} `json:"calendar"`
}

const ScheduledService = "Плановое ТО"

func (in OnboardingInput) Validate(currentKm int64, latestDate string) error {
	if in.Skip {
		if in.Currency != "" || in.Name != "" || in.Spec != nil || in.VIN != nil || in.Plate != nil || in.CoverCatalogID != nil || in.OdometerKm != nil || in.Calendar != nil || in.LastService != nil {
			return &ValidationError{"skip", "При пропуске настройки не передавайте данные машины."}
		}
		return nil
	}
	if err := in.CarSetup.Validate(); err != nil {
		return err
	}
	if in.OdometerKm != nil {
		if err := ValidateReading(*in.OdometerKm, latestDate); err != nil {
			return err
		}
		if *in.OdometerKm < currentKm {
			return &ValidationError{"odometerKm", "Пробег меньше уже записанного. Проверьте показания."}
		}
		currentKm = *in.OdometerKm
	}
	if last := in.LastService; last != nil {
		if err := ValidateDate("lastService.date", last.Date); err != nil {
			return err
		}
		if last.Date > latestDate {
			return &ValidationError{"lastService.date", "Дата последнего ТО не может быть в будущем."}
		}
		if err := optionalRange("lastService.odometerKm", last.OdometerKm, 1, 9999999); err != nil {
			return err
		}
		if last.OdometerKm != nil && currentKm > 0 && *last.OdometerKm > currentKm {
			return &ValidationError{"lastService.odometerKm", "Пробег на ТО больше текущего."}
		}
	}
	return nil
}

func (in OnboardingInput) Maintenance() (MaintenanceItem, error) {
	cal := in.Calendar
	item := NewMaintenance(MaintenanceService)
	item.Title = ScheduledService
	item.IntervalMonths = &cal.IntervalMonths
	item.IntervalKm = cal.IntervalKm
	if err := validateIntervals(item.IntervalMonths, item.IntervalKm); err != nil {
		return item, err
	}
	if last := in.LastService; last != nil {
		if cal.FirstDueDate != nil {
			return item, &ValidationError{"firstDueDate", "Дата следующего ТО рассчитывается от последнего."}
		}
		item.LastDoneDate = &last.Date
		item.LastDoneOdometerKm = last.OdometerKm
		due := AddCalendarMonths(last.Date, cal.IntervalMonths)
		item.DueDate = &due
	} else {
		if cal.FirstDueDate == nil {
			return item, &ValidationError{"firstDueDate", "Выберите дату первого ТО."}
		}
		item.DueDate = cal.FirstDueDate
	}
	if cal.IntervalKm != nil {
		if item.LastDoneOdometerKm == nil {
			return item, &ValidationError{"intervalKm", "Для расчёта нужен пробег на последнем ТО."}
		}
		km := *item.LastDoneOdometerKm + *cal.IntervalKm
		item.DueOdometerKm = &km
	}
	return item, ValidateMaintenance(item)
}
