package domain

import (
	"cmp"
	"fmt"
	"math/bits"
	"slices"
	"strconv"
	"strings"
	"time"
)

type MaintenanceKind string
type MaintenanceStatus string
type ServiceLogKind string
type IssueSeverity string
type IssueStatus string
type ReminderStage string

const (
	MaintenanceService  MaintenanceKind = "service"
	MaintenanceDocument MaintenanceKind = "document"

	MaintenanceOverdue MaintenanceStatus = "overdue"
	MaintenanceDueSoon MaintenanceStatus = "due_soon"
	MaintenanceOK      MaintenanceStatus = "ok"

	LogService  ServiceLogKind = "service"
	LogRepair   ServiceLogKind = "repair"
	LogDocument ServiceLogKind = "document"

	SeverityLow    IssueSeverity = "low"
	SeverityMedium IssueSeverity = "medium"
	SeverityHigh   IssueSeverity = "high"

	IssueOpen     IssueStatus = "open"
	IssueResolved IssueStatus = "resolved"

	ReminderDueSoon ReminderStage = "due_soon"
	ReminderOverdue ReminderStage = "overdue"
)

type MaintenanceItem struct {
	AssignedUserID        *UserID           `json:"assignedUserId"`
	AssignedUserName      *string           `json:"assignedUserName"`
	ID                    int64             `json:"id"`
	Kind                  MaintenanceKind   `json:"kind"`
	Title                 string            `json:"title"`
	Notes                 string            `json:"notes"`
	IntervalMonths        *int64            `json:"intervalMonths"`
	IntervalKm            *int64            `json:"intervalKm"`
	LastDoneDate          *string           `json:"lastDoneDate"`
	LastDoneOdometerKm    *int64            `json:"lastDoneOdometerKm"`
	DueDate               *string           `json:"dueDate"`
	DueOdometerKm         *int64            `json:"dueOdometerKm"`
	EstimatedDueDate      *string           `json:"estimatedDueDate"`
	ExpectedAmountKopecks *Kopecks          `json:"expectedAmountKopecks"`
	LastAmountKopecks     *Kopecks          `json:"lastAmountKopecks"`
	RemindDaysBefore      int64             `json:"remindDaysBefore"`
	RemindKmBefore        int64             `json:"remindKmBefore"`
	Status                MaintenanceStatus `json:"status"`
	DaysRemaining         *int64            `json:"daysRemaining"`
	KmRemaining           *int64            `json:"kmRemaining"`
	CreatedBy             *RecordAuthor     `json:"createdBy,omitempty"`
	CreatedAt             string            `json:"createdAt"`
	UpdatedAt             string            `json:"updatedAt"`
}

type ServiceCompletion struct {
	MaintenanceItemID int64  `json:"maintenanceItemId"`
	DoneDate          string `json:"doneDate"`
	OdometerKm        *int64 `json:"odometerKm"`
}

type MaintenanceOverview struct {
	Assignees         []RecordAuthor           `json:"assignees"`
	ServiceHistory    []ServiceCompletion      `json:"serviceHistory"`
	OdometerKm        int64                    `json:"odometerKm"`
	OdometerUpdatedAt *string                  `json:"odometerUpdatedAt"`
	UrgentCount       int                      `json:"urgentCount"`
	OverdueCount      int                      `json:"overdueCount"`
	Items             []MaintenanceItem        `json:"items"`
	Subsystems        *VehicleSubsystemSummary `json:"subsystems,omitempty"`
}

type ServiceLog struct {
	ID                int64          `json:"id"`
	Kind              ServiceLogKind `json:"kind"`
	Title             string         `json:"title"`
	DoneDate          string         `json:"doneDate"`
	OdometerKm        *int64         `json:"odometerKm"`
	Amount            *Kopecks       `json:"amountKopecks"`
	Comment           string         `json:"comment"`
	MaintenanceItemID *int64         `json:"maintenanceItemId"`
	IssueID           *int64         `json:"issueId"`
	ExpenseID         *int64         `json:"expenseId"`
	Supplies          []UsedSupply   `json:"supplies,omitempty"`
	AttachmentCount   int            `json:"attachmentCount"`
	CreatedBy         *RecordAuthor  `json:"createdBy,omitempty"`
	CreatedAt         string         `json:"createdAt"`
	UpdatedAt         string         `json:"updatedAt"`
}

type CarIssue struct {
	ID                 int64         `json:"id"`
	Title              string        `json:"title"`
	Description        string        `json:"description"`
	Severity           IssueSeverity `json:"severity"`
	Status             IssueStatus   `json:"status"`
	ReportedDate       string        `json:"reportedDate"`
	ReportedOdometerKm *int64        `json:"reportedOdometerKm"`
	MaintenanceItemID  *int64        `json:"maintenanceItemId"`
	ResolvedAt         *string       `json:"resolvedAt"`
	ResolvedLogID      *int64        `json:"resolvedLogId"`
	CreatedBy          *RecordAuthor `json:"createdBy,omitempty"`
	CreatedAt          string        `json:"createdAt"`
	UpdatedAt          string        `json:"updatedAt"`
}

type ScheduledReminder struct {
	ID              int64
	Title           string
	RemindOn        string
	WeatherFollowUp bool
}

type ReminderDelivery struct {
	ID                int64         `json:"id"`
	MaintenanceItemID int64         `json:"maintenanceItemId"`
	MaintenanceTitle  string        `json:"maintenanceTitle"`
	Stage             ReminderStage `json:"stage"`
	DedupKey          string        `json:"dedupKey"`
	DueDate           *string       `json:"dueDate"`
	DueOdometerKm     *int64        `json:"dueOdometerKm"`
	TelegramMessageID *int64        `json:"-"`
	SentAt            string        `json:"sentAt"`
}

type RemindersStatus struct {
	BotConfigured       bool               `json:"botConfigured"`
	PublicURLConfigured bool               `json:"publicUrlConfigured"`
	RecentDeliveries    []ReminderDelivery `json:"recentDeliveries"`
}

type ReminderCheckResult struct {
	Checked int `json:"checked"`
	Sent    int `json:"sent"`
	Skipped int `json:"skipped"`
}

func NewMaintenance(kind MaintenanceKind) MaintenanceItem {
	item := MaintenanceItem{Kind: kind, RemindDaysBefore: 14, RemindKmBefore: 1000}
	if kind == MaintenanceDocument {
		item.RemindDaysBefore, item.RemindKmBefore = 30, 0
	}
	return item
}

// AddCalendarMonths clamps the day to the last day of the destination month.
func AddCalendarMonths(date string, months int64) string {
	day, _ := time.Parse(time.DateOnly, date)
	first := time.Date(day.Year(), day.Month()+time.Month(months), 1, 0, 0, 0, 0, time.UTC)
	lastDay := first.AddDate(0, 1, -1).Day()
	return first.AddDate(0, 0, min(day.Day(), lastDay)-1).Format(time.DateOnly)
}

func AddCalendarDays(date string, days int64) string {
	day, _ := time.Parse(time.DateOnly, date)
	return day.AddDate(0, 0, int(days)).Format(time.DateOnly)
}

type MileageForecast struct {
	today   time.Time
	km      uint64
	days    uint64
	maxDays uint64
}

func NewMileageForecast(today, earliestDate, latestDate string, km int64) MileageForecast {
	if km <= 0 || earliestDate >= latestDate {
		return MileageForecast{}
	}
	start, _ := time.Parse(time.DateOnly, earliestDate)
	end, _ := time.Parse(time.DateOnly, latestDate)
	now, _ := time.Parse(time.DateOnly, today)
	lastDate := time.Date(9999, time.December, 31, 0, 0, 0, 0, time.UTC)
	return MileageForecast{
		today:   now,
		km:      uint64(km),
		days:    uint64((end.Unix() - start.Unix()) / 86400),
		maxDays: uint64((lastDate.Unix() - now.Unix()) / 86400),
	}
}

func (f MileageForecast) Estimate(item MaintenanceItem) *string {
	if item.Kind != MaintenanceService || item.KmRemaining == nil || *item.KmRemaining <= 0 {
		return nil
	}
	days, ok := f.daysUntil(*item.KmRemaining)
	if !ok {
		return nil
	}
	date := f.today.AddDate(0, 0, int(days)).Format(time.DateOnly)
	return &date
}

func (f MileageForecast) daysUntil(remaining int64) (int64, bool) {
	hi, lo := bits.Mul64(uint64(remaining), f.days)
	if hi >= f.km {
		return 0, false
	}
	days, remainder := bits.Div64(hi, lo, f.km)
	if days > f.maxDays || (days == f.maxDays && remainder != 0) {
		return 0, false
	}
	if remainder != 0 {
		days++
	}
	return int64(days), true
}

func EvaluateMaintenance(item MaintenanceItem, currentOdometerKm int64, today string) MaintenanceItem {
	item.DaysRemaining, item.KmRemaining, item.EstimatedDueDate = nil, nil, nil
	if item.DueDate != nil {
		due, _ := time.Parse(time.DateOnly, *item.DueDate)
		now, _ := time.Parse(time.DateOnly, today)
		days := (due.Unix() - now.Unix()) / 86400
		item.DaysRemaining = &days
	}
	if item.DueOdometerKm != nil {
		km := *item.DueOdometerKm - currentOdometerKm
		item.KmRemaining = &km
	}
	switch {
	case within(item.DaysRemaining, -1) || within(item.KmRemaining, -1):
		item.Status = MaintenanceOverdue
	case within(item.DaysRemaining, item.RemindDaysBefore) || within(item.KmRemaining, item.RemindKmBefore):
		item.Status = MaintenanceDueSoon
	default:
		item.Status = MaintenanceOK
	}
	return item
}

func within(remaining *int64, limit int64) bool {
	return remaining != nil && *remaining <= limit
}

func SortMaintenance(items []MaintenanceItem) {
	slices.SortFunc(items, func(a, b MaintenanceItem) int {
		if order := cmp.Compare(urgency(a.Status), urgency(b.Status)); order != 0 {
			return order
		}
		if order := cmp.Compare(closestDeadline(a), closestDeadline(b)); order != 0 {
			return order
		}
		return cmp.Compare(a.ID, b.ID)
	})
}

func urgency(status MaintenanceStatus) int {
	switch status {
	case MaintenanceOverdue:
		return 0
	case MaintenanceDueSoon:
		return 1
	default:
		return 2
	}
}

func closestDeadline(item MaintenanceItem) int64 {
	const noDeadline = int64(1<<63 - 1)
	closest := noDeadline
	if item.DaysRemaining != nil {
		closest = *item.DaysRemaining
	}
	if item.KmRemaining != nil {
		closest = min(closest, *item.KmRemaining)
	}
	return closest
}

func ReminderDedupKey(item MaintenanceItem) string {
	date, km := "none", "none"
	if item.DueDate != nil {
		date = *item.DueDate
	}
	if item.DueOdometerKm != nil {
		km = strconv.FormatInt(*item.DueOdometerKm, 10)
	}
	return fmt.Sprintf("item:%d:stage:%s:date:%s:km:%s", item.ID, item.Status, date, km)
}

// MaintenanceChanges applies supplied values. Callers handle explicit clears.
type MaintenanceChanges struct {
	Kind                  *MaintenanceKind
	Title                 *string
	Notes                 *string
	IntervalMonths        *int64
	IntervalKm            *int64
	LastDoneDate          *string
	LastDoneOdometerKm    *int64
	DueDate               *string
	DueOdometerKm         *int64
	ExpectedAmountKopecks *Kopecks
	RemindDaysBefore      *int64
	RemindKmBefore        *int64
}

func (p MaintenanceChanges) Empty() bool {
	return p.Kind == nil && p.Title == nil && p.Notes == nil && p.IntervalMonths == nil &&
		p.IntervalKm == nil && p.LastDoneDate == nil && p.LastDoneOdometerKm == nil &&
		p.DueDate == nil && p.DueOdometerKm == nil && p.ExpectedAmountKopecks == nil &&
		p.RemindDaysBefore == nil && p.RemindKmBefore == nil
}

func (p MaintenanceChanges) Apply(item *MaintenanceItem) {
	applyValue(&item.Kind, p.Kind)
	if p.Title != nil {
		item.Title = strings.TrimSpace(*p.Title)
	}
	applyValue(&item.Notes, p.Notes)
	applyNonNilPointer(&item.IntervalMonths, p.IntervalMonths)
	applyNonNilPointer(&item.IntervalKm, p.IntervalKm)
	applyNonNilPointer(&item.LastDoneDate, p.LastDoneDate)
	applyNonNilPointer(&item.LastDoneOdometerKm, p.LastDoneOdometerKm)
	applyNonNilPointer(&item.DueDate, p.DueDate)
	applyNonNilPointer(&item.DueOdometerKm, p.DueOdometerKm)
	applyNonNilPointer(&item.ExpectedAmountKopecks, p.ExpectedAmountKopecks)
	applyValue(&item.RemindDaysBefore, p.RemindDaysBefore)
	applyValue(&item.RemindKmBefore, p.RemindKmBefore)
}

// IssueChanges applies supplied values. Callers handle explicit clears.
type IssueChanges struct {
	Title              *string
	Description        *string
	Severity           *IssueSeverity
	ReportedDate       *string
	ReportedOdometerKm *int64
	MaintenanceItemID  *int64
}

func (p IssueChanges) Empty() bool {
	return p.Title == nil && p.Description == nil && p.Severity == nil && p.ReportedDate == nil &&
		p.ReportedOdometerKm == nil && p.MaintenanceItemID == nil
}

func (p IssueChanges) Apply(issue *CarIssue) {
	if p.Title != nil {
		issue.Title = strings.TrimSpace(*p.Title)
	}
	applyValue(&issue.Description, p.Description)
	applyValue(&issue.Severity, p.Severity)
	applyValue(&issue.ReportedDate, p.ReportedDate)
	applyNonNilPointer(&issue.ReportedOdometerKm, p.ReportedOdometerKm)
	applyNonNilPointer(&issue.MaintenanceItemID, p.MaintenanceItemID)
}

func applyNonNilPointer[T any](dst **T, value *T) {
	if value != nil {
		*dst = value
	}
}
