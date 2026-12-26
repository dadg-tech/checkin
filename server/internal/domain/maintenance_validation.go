package domain

import (
	"fmt"
	"strings"
)

type WorkInput struct {
	Supplies        []SupplyUse `json:"supplies,omitempty"`
	DoneDate        string      `json:"doneDate"`
	OdometerKm      *int64      `json:"odometerKm"`
	Amount          *Kopecks    `json:"amountKopecks"`
	ExpenseID       *int64      `json:"expenseId,omitempty"`
	TripID          *int64      `json:"tripId,omitempty"`
	ExpenseCategory *Category   `json:"expenseCategory"`
	Comment         string      `json:"comment"`
}

type CompleteMaintenanceInput struct {
	WorkInput
	NextDueDate       *string `json:"nextDueDate"`
	NextDueOdometerKm *int64  `json:"nextDueOdometerKm"`
}

type PostponeMaintenanceInput struct {
	DueDate       *string `json:"dueDate"`
	PostponeDays  *int64  `json:"postponeDays"`
	DueOdometerKm *int64  `json:"dueOdometerKm"`
	PostponeKm    *int64  `json:"postponeKm"`
}

type ResolveIssueInput struct {
	WorkInput
	MaintenanceItemID *int64
	IntervalMonths    *int64
	IntervalKm        *int64
	IntervalMonthsSet bool
	IntervalKmSet     bool
}

type CreateServiceLogInput struct {
	WorkInput
	Zones             []ServiceZone  `json:"zones,omitempty"`
	Kind              ServiceLogKind `json:"kind"`
	Title             string         `json:"title"`
	MaintenanceItemID *int64         `json:"maintenanceItemId"`
}

const MaxExpectedAmountKopecks Kopecks = 10_000_000_000

func (item MaintenanceItem) HasSchedule() bool {
	return item.DueDate != nil || item.DueOdometerKm != nil || item.IntervalMonths != nil || item.IntervalKm != nil
}

func ValidateMaintenance(item MaintenanceItem) error {
	return validateMaintenance(item, false)
}

func ValidateUnscheduledMaintenance(item MaintenanceItem) error {
	if item.Kind != MaintenanceService || item.HasSchedule() || item.LastDoneDate != nil || item.LastDoneOdometerKm != nil {
		return &ValidationError{"unscheduled", "Бессрочная задача должна быть работой без срока, интервала и предыдущего выполнения."}
	}
	return validateMaintenance(item, true)
}

func validateMaintenance(item MaintenanceItem, allowUnscheduled bool) error {
	if item.Kind != MaintenanceService && item.Kind != MaintenanceDocument {
		return &ValidationError{"kind", "Выберите обслуживание или документ."}
	}
	if err := validateTitle(item.Title); err != nil {
		return err
	}
	if err := ValidateLength("notes", item.Notes, 500); err != nil {
		return err
	}
	if !allowUnscheduled && !item.HasSchedule() {
		return &ValidationError{"dueDate", "Укажите срок или интервал обслуживания."}
	}
	if err := ValidateSchedule(item.DueDate, item.DueOdometerKm); err != nil {
		return err
	}
	if err := optionalDate("lastDoneDate", item.LastDoneDate); err != nil {
		return err
	}
	if err := optionalRange("lastDoneOdometerKm", item.LastDoneOdometerKm, 1, 9999999); err != nil {
		return err
	}
	if item.ExpectedAmountKopecks != nil && (*item.ExpectedAmountKopecks < 0 || *item.ExpectedAmountKopecks > MaxExpectedAmountKopecks) {
		return &ValidationError{"expectedAmountKopecks", fmt.Sprintf("Укажите сумму в копейках от 0 до %d.", MaxExpectedAmountKopecks)}
	}
	if err := validateIntervals(item.IntervalMonths, item.IntervalKm); err != nil {
		return err
	}
	if err := optionalRange("remindDaysBefore", &item.RemindDaysBefore, 0, 365); err != nil {
		return err
	}
	return optionalRange("remindKmBefore", &item.RemindKmBefore, 0, 50000)
}

func ValidateSchedule(date *string, km *int64) error {
	if err := optionalDate("dueDate", date); err != nil {
		return err
	}
	return optionalRange("dueOdometerKm", km, 1, 9999999)
}

func ValidateCompleteMaintenance(input CompleteMaintenanceInput) error {
	if err := validateWork(input.WorkInput); err != nil {
		return err
	}
	if err := optionalDate("nextDueDate", input.NextDueDate); err != nil {
		return err
	}
	return optionalRange("nextDueOdometerKm", input.NextDueOdometerKm, 1, 9999999)
}

func ValidatePostponeMaintenance(input PostponeMaintenanceInput) error {
	if input.DueDate != nil && input.PostponeDays != nil {
		return &ValidationError{"postponeDays", "Укажите новую дату или количество дней."}
	}
	if input.DueOdometerKm != nil && input.PostponeKm != nil {
		return &ValidationError{"postponeKm", "Укажите новый пробег или прибавку к пробегу."}
	}
	if input.DueDate == nil && input.PostponeDays == nil && input.DueOdometerKm == nil && input.PostponeKm == nil {
		return &ValidationError{"dueDate", "Укажите новый срок или величину переноса."}
	}
	if err := ValidateSchedule(input.DueDate, input.DueOdometerKm); err != nil {
		return err
	}
	if err := optionalRange("postponeDays", input.PostponeDays, 1, 3650); err != nil {
		return err
	}
	return optionalRange("postponeKm", input.PostponeKm, 100, 500000)
}

func ValidateIssue(issue CarIssue) error {
	if err := validateTitle(issue.Title); err != nil {
		return err
	}
	if err := ValidateLength("description", issue.Description, 1000); err != nil {
		return err
	}
	if issue.Severity != SeverityLow && issue.Severity != SeverityMedium && issue.Severity != SeverityHigh {
		return &ValidationError{"severity", "Выберите допустимую серьёзность проблемы."}
	}
	if err := ValidateDate("reportedDate", issue.ReportedDate); err != nil {
		return err
	}
	if err := optionalRange("reportedOdometerKm", issue.ReportedOdometerKm, 1, 9999999); err != nil {
		return err
	}
	return validateMaintenanceID(issue.MaintenanceItemID)
}

func ValidateIssueFilter(status string) error {
	switch status {
	case "", "all", string(IssueOpen), string(IssueResolved):
		return nil
	default:
		return &ValidationError{"status", "Выберите допустимый статус проблемы."}
	}
}

func ValidateResolveIssue(input ResolveIssueInput) error {
	if err := validateWork(input.WorkInput); err != nil {
		return err
	}
	if err := validateMaintenanceID(input.MaintenanceItemID); err != nil {
		return err
	}
	return validateIntervals(input.IntervalMonths, input.IntervalKm)
}

func ValidateCreateServiceLog(input CreateServiceLogInput) error {
	if input.Kind != LogService && input.Kind != LogRepair && input.Kind != LogDocument {
		return &ValidationError{"kind", "Выберите допустимый вид выполненной работы."}
	}
	if err := validateTitle(input.Title); err != nil {
		return err
	}
	if err := validateWork(input.WorkInput); err != nil {
		return err
	}
	if input.Kind == LogDocument && len(input.Zones) > 0 {
		return &ValidationError{"zones", "Узлы можно указывать только для ремонта и обслуживания."}
	}
	if err := ValidateServiceZones(input.Zones); err != nil {
		return err
	}
	return validateMaintenanceID(input.MaintenanceItemID)
}

func validateWork(input WorkInput) error {
	if err := ValidateDate("doneDate", input.DoneDate); err != nil {
		return err
	}
	if err := optionalRange("odometerKm", input.OdometerKm, 1, 9999999); err != nil {
		return err
	}
	if input.ExpenseID != nil {
		if *input.ExpenseID <= 0 {
			return &ValidationError{"expenseId", "Выберите записанный платёж за обслуживание."}
		}
		if input.Amount != nil || input.ExpenseCategory != nil {
			return &ValidationError{"expenseId", "Сумма и категория уже указаны в выбранном платеже."}
		}
	}
	if input.TripID != nil && (input.Amount == nil || *input.TripID < 0) {
		return &ValidationError{"tripId", "Укажите поездку или 0 только при записи нового платежа."}
	}
	if input.Amount != nil && *input.Amount <= 0 {
		return &ValidationError{"amountKopecks", "Сумма в копейках должна быть целым числом больше нуля."}
	}
	if input.ExpenseCategory != nil && !input.ExpenseCategory.Valid() {
		return &ValidationError{"expenseCategory", "Выберите категорию расхода."}
	}
	for _, use := range input.Supplies {
		if use.SupplyID <= 0 || use.Quantity < 1 || use.Quantity > 9999999 {
			return &ValidationError{"supplies", "Выберите запас и укажите целое количество от 1 до 9999999."}
		}
	}
	return ValidateLength("comment", input.Comment, 500)
}

func ValidateIdempotencyKey(key string) error {
	return ValidateLength("Idempotency-Key", key, 128)
}

func validateIntervals(months, km *int64) error {
	if err := optionalRange("intervalMonths", months, 1, 120); err != nil {
		return err
	}
	return optionalRange("intervalKm", km, 100, 500000)
}

func validateTitle(title string) error {
	if strings.TrimSpace(title) == "" {
		return &ValidationError{"title", "Введите название."}
	}
	return ValidateLength("title", title, 120)
}

func validateMaintenanceID(id *int64) error {
	if id != nil && *id <= 0 {
		return &ValidationError{"maintenanceItemId", "Укажите допустимый ID дела."}
	}
	return nil
}

func optionalDate(field string, value *string) error {
	if value == nil {
		return nil
	}
	return ValidateDate(field, *value)
}

func optionalRange(field string, value *int64, minimum, maximum int64) error {
	if value != nil && (*value < minimum || *value > maximum) {
		return &ValidationError{field, fmt.Sprintf("Укажите целое число от %d до %d.", minimum, maximum)}
	}
	return nil
}
