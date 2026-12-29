package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"strings"
	"time"
	"unicode/utf8"
)

type ExpenseTemplate struct {
	RecurrenceKind       string  `json:"recurrenceKind"`
	RecurrenceDay        *int    `json:"recurrenceDay"`
	RecurrenceMonth      *int    `json:"recurrenceMonth"`
	NextDueDate          *string `json:"nextDueDate"`
	LastProcessedDueDate *string `json:"-"`
	LastConfirmedDate    *string `json:"lastConfirmedDate"`
	LastRemindedDate     *string `json:"lastRemindedDate"`
	CreatedByUserID      *UserID `json:"-"`

	ID         int64    `json:"id"`
	Name       string   `json:"name"`
	Category   Category `json:"category"`
	Amount     *Kopecks `json:"amountKopecks"`
	LitersML   *int64   `json:"-"`
	Comment    string   `json:"comment"`
	UseCount   int64    `json:"useCount"`
	LastUsedAt *string  `json:"lastUsedAt"`
	CreatedAt  string   `json:"createdAt"`
	UpdatedAt  string   `json:"updatedAt"`
}

func ValidateExpenseTemplate(t *ExpenseTemplate) error {
	t.Name = strings.TrimSpace(t.Name)
	nameLen := utf8.RuneCountInString(t.Name)
	if nameLen < 1 || nameLen > 60 {
		return &ValidationError{"name", "Название шаблона должно содержать от 1 до 60 символов."}
	}
	if !t.Category.Valid() {
		return &ValidationError{"category", "Выберите категорию расхода."}
	}
	if t.Amount != nil && *t.Amount <= 0 {
		return &ValidationError{"amountKopecks", "Сумма в копейках должна быть целым числом больше нуля."}
	}
	if t.LitersML != nil && (*t.LitersML <= 0 || *t.LitersML > 1000000) {
		return &ValidationError{"liters", "Объём должен быть больше нуля и не превышать 1000 л."}
	}
	t.Comment = strings.TrimSpace(t.Comment)
	if err := ValidateLength("comment", t.Comment, 500); err != nil {
		return err
	}
	return t.validateRecurrence()
}

func (t *ExpenseTemplate) validateRecurrence() error {
	switch t.RecurrenceKind {
	case "":
		t.RecurrenceDay, t.RecurrenceMonth, t.NextDueDate = nil, nil, nil
		t.LastRemindedDate = nil
		return nil
	case "monthly", "quarterly", "yearly":
	default:
		return &ValidationError{"recurrenceKind", "Выберите период регулярного платежа."}
	}
	if t.Amount == nil {
		return &ValidationError{"amountKopecks", "Укажите сумму регулярного платежа."}
	}
	if t.LitersML != nil && t.Category != Fuel {
		return &ValidationError{"liters", "Объём топлива относится только к заправке."}
	}
	if t.RecurrenceDay == nil || *t.RecurrenceDay < 1 || *t.RecurrenceDay > 31 {
		return &ValidationError{"recurrenceDay", "Укажите день месяца от 1 до 31."}
	}
	if t.RecurrenceKind == "yearly" {
		if t.RecurrenceMonth == nil || *t.RecurrenceMonth < 1 || *t.RecurrenceMonth > 12 {
			return &ValidationError{"recurrenceMonth", "Укажите месяц от 1 до 12."}
		}
	} else {
		t.RecurrenceMonth = nil
	}
	return nil
}

// RecurrenceOnOrAfter assumes a validated schedule. Quarterly payments fall
// in the first month of each calendar quarter.
func (t ExpenseTemplate) RecurrenceOnOrAfter(day time.Time) string {
	year, month, _ := day.Date()
	interval := 1
	switch t.RecurrenceKind {
	case "quarterly":
		month -= (month - 1) % 3
		interval = 3
	case "yearly":
		month = time.Month(*t.RecurrenceMonth)
		interval = 12
	}
	start := time.Date(year, month, 1, 0, 0, 0, 0, time.UTC)
	for {
		last := start.AddDate(0, 1, -1).Day()
		due := start.AddDate(0, 0, min(last, *t.RecurrenceDay)-1)
		if due.Format(time.DateOnly) >= day.Format(time.DateOnly) {
			return due.Format(time.DateOnly)
		}
		start = start.AddDate(0, interval, 0)
	}
}

// ScheduledOccurrence recovers the calendar date for a postponed occurrence.
// Postponement must stay before the next calendar occurrence.
func (t ExpenseTemplate) ScheduledOccurrence(due time.Time) string {
	day := due.Format(time.DateOnly)
	previous := day
	for next := t.RecurrenceOnOrAfter(due.AddDate(-1, -1, 0)); next <= day; {
		previous = next
		parsed, _ := time.Parse(time.DateOnly, next)
		next = t.RecurrenceOnOrAfter(parsed.AddDate(0, 0, 1))
	}
	return previous
}

// RecurringRevision identifies the schedule and expense details shown by a reminder.
func (t ExpenseTemplate) RecurringRevision() string {
	data, _ := json.Marshal([]any{
		t.Name, t.Amount, t.Category, t.LitersML, t.Comment,
		t.RecurrenceKind, t.RecurrenceDay, t.RecurrenceMonth, t.NextDueDate,
	})
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:7])
}

func (t *ExpenseTemplate) SetNextDueDate(previous ExpenseTemplate, now time.Time) {
	if t.RecurrenceKind == "" {
		return
	}
	if previous.NextDueDate != nil && t.RecurrenceKind == previous.RecurrenceKind &&
		sameOptionalValue(t.RecurrenceDay, previous.RecurrenceDay) &&
		sameOptionalValue(t.RecurrenceMonth, previous.RecurrenceMonth) {
		return
	}
	if previous.LastProcessedDueDate != nil && *previous.LastProcessedDueDate >= now.Format(time.DateOnly) {
		if processed, err := time.Parse(time.DateOnly, *previous.LastProcessedDueDate); err == nil {
			now = processed.AddDate(0, 0, 1)
		}
	}
	due := t.RecurrenceOnOrAfter(now)
	t.NextDueDate = &due
	t.LastRemindedDate = nil
}
