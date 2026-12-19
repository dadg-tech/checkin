package domain

import (
	"errors"
	"math"
	"reflect"
	"testing"
)

func TestAddCalendarMonths(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		date   string
		months int64
		want   string
	}{
		{"2026-01-31", 1, "2026-02-28"},
		{"2024-01-31", 1, "2024-02-29"},
		{"2024-02-29", 12, "2025-02-28"},
		{"2026-12-31", 1, "2027-01-31"},
		{"2026-03-31", -1, "2026-02-28"},
	} {
		if got := AddCalendarMonths(tc.date, tc.months); got != tc.want {
			t.Errorf("AddCalendarMonths(%q, %d) = %q, want %q", tc.date, tc.months, got, tc.want)
		}
	}
	if got := AddCalendarDays("2024-02-28", 2); got != "2024-03-01" {
		t.Errorf("AddCalendarDays across leap day = %q", got)
	}
}

func TestEvaluateMaintenance(t *testing.T) {
	t.Parallel()
	date, km := "2026-12-20", int64(85000)
	item := NewMaintenance(MaintenanceService)
	item.ID, item.DueDate, item.DueOdometerKm = 1, &date, &km
	for _, tc := range []struct {
		name, today string
		odometer    int64
		status      MaintenanceStatus
		days, km    int64
	}{
		{"far away", "2026-12-05", 83999, MaintenanceOK, 15, 1001},
		{"day threshold", "2026-12-06", 83999, MaintenanceDueSoon, 14, 1001},
		{"mileage threshold", "2026-12-05", 84000, MaintenanceDueSoon, 15, 1000},
		{"exact deadlines", "2026-12-20", 85000, MaintenanceDueSoon, 0, 0},
		{"past date", "2026-12-21", 81000, MaintenanceOverdue, -1, 4000},
		{"past mileage", "2026-12-05", 85001, MaintenanceOverdue, 15, -1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := EvaluateMaintenance(item, tc.odometer, tc.today)
			if got.Status != tc.status || *got.DaysRemaining != tc.days || *got.KmRemaining != tc.km {
				t.Fatalf("status = %s, days = %d, km = %d", got.Status, *got.DaysRemaining, *got.KmRemaining)
			}
		})
	}

	dated := EvaluateMaintenance(MaintenanceItem{ID: 1, DueDate: &date}, 0, "2026-12-20")
	if dated.KmRemaining != nil || ReminderDedupKey(dated) != "item:1:stage:due_soon:date:2026-12-20:km:none" {
		t.Fatalf("date-only item = %+v, key = %q", dated, ReminderDedupKey(dated))
	}
	mileage := EvaluateMaintenance(MaintenanceItem{ID: 2, DueOdometerKm: &km}, 85001, "2026-12-20")
	if mileage.DaysRemaining != nil || ReminderDedupKey(mileage) != "item:2:stage:overdue:date:none:km:85000" {
		t.Fatalf("mileage-only item = %+v, key = %q", mileage, ReminderDedupKey(mileage))
	}
	if got := ReminderDedupKey(EvaluateMaintenance(item, 84000, "2026-12-11")); got != "item:1:stage:due_soon:date:2026-12-20:km:85000" {
		t.Fatalf("combined key = %q", got)
	}
	long := "9999-01-01"
	if got := EvaluateMaintenance(MaintenanceItem{DueDate: &long}, 0, "0001-01-01"); *got.DaysRemaining <= 365*9000 {
		t.Fatalf("long interval overflowed: %d days", *got.DaysRemaining)
	}
}

func TestMileageForecastDateRange(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, today, earliestDate, latestDate string
		distance, remaining                   int64
		want                                  string
	}{
		{"last supported date", "9999-12-30", "9999-12-29", "9999-12-30", 2, 2, "9999-12-31"},
		{"rounding past last supported date", "9999-12-30", "9999-12-29", "9999-12-30", 2, 3, ""},
		{"slow pace exceeds date range", "2026-04-01", "2026-01-01", "2026-04-01", 1, 9_999_999, ""},
		{"large product with valid quotient", "2026-04-01", "2026-01-01", "2026-04-01", math.MaxInt64, math.MaxInt64, "2026-06-30"},
		{"quotient overflows uint64", "2026-04-01", "2026-01-01", "2026-04-01", 1, math.MaxInt64, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			forecast := NewMileageForecast(tc.today, tc.earliestDate, tc.latestDate, tc.distance)
			item := MaintenanceItem{Kind: MaintenanceService, KmRemaining: &tc.remaining}
			got := forecast.Estimate(item)
			if got == nil {
				if tc.want != "" {
					t.Fatalf("estimated due date is null, want %q", tc.want)
				}
			} else if *got != tc.want || tc.want == "" {
				t.Fatalf("estimated due date = %q, want %q (empty means null)", *got, tc.want)
			}
		})
	}
}

func TestSortMaintenance(t *testing.T) {
	t.Parallel()
	past, sooner, farther := int64(-1), int64(2), int64(8)
	items := []MaintenanceItem{
		{ID: 6, Status: MaintenanceOK},
		{ID: 5, Status: MaintenanceDueSoon, DaysRemaining: &farther},
		{ID: 3, Status: MaintenanceDueSoon, DaysRemaining: &farther, KmRemaining: &sooner},
		{ID: 4, Status: MaintenanceOverdue, KmRemaining: &past},
		{ID: 2, Status: MaintenanceDueSoon, DaysRemaining: &sooner},
	}
	SortMaintenance(items)
	var ids []int64
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	if want := []int64{4, 2, 3, 5, 6}; !reflect.DeepEqual(ids, want) {
		t.Fatalf("order = %v, want %v", ids, want)
	}
}

func TestStage3Validation(t *testing.T) {
	t.Parallel()
	date, badDate := "2026-12-20", "2026-02-29"
	zero, days, km, months, tooMany := int64(0), int64(1), int64(100), int64(12), int64(121)
	amount := Kopecks(0)
	maintenance := NewMaintenance(MaintenanceService)
	maintenance.Title = "Масло"
	work := WorkInput{DoneDate: date}
	for _, tc := range []struct {
		field string
		err   error
	}{
		{"dueDate", ValidateMaintenance(maintenance)},
		{"intervalMonths", ValidateMaintenance(MaintenanceItem{Kind: MaintenanceService, Title: "Масло", IntervalMonths: &tooMany})},
		{"lastDoneOdometerKm", ValidateMaintenance(MaintenanceItem{Kind: MaintenanceService, Title: "Масло", IntervalKm: &km, LastDoneOdometerKm: &zero})},
		{"dueDate", ValidatePostponeMaintenance(PostponeMaintenanceInput{DueDate: &badDate})},
		{"dueDate", ValidatePostponeMaintenance(PostponeMaintenanceInput{})},
		{"postponeDays", ValidatePostponeMaintenance(PostponeMaintenanceInput{DueDate: &date, PostponeDays: &days})},
		{"postponeKm", ValidatePostponeMaintenance(PostponeMaintenanceInput{DueOdometerKm: &km, PostponeKm: &km})},
		{"postponeKm", ValidatePostponeMaintenance(PostponeMaintenanceInput{PostponeKm: &zero})},
		{"nextDueOdometerKm", ValidateCompleteMaintenance(CompleteMaintenanceInput{WorkInput: work, NextDueOdometerKm: &zero})},
		{"amountKopecks", ValidateCompleteMaintenance(CompleteMaintenanceInput{WorkInput: WorkInput{DoneDate: date, Amount: &amount}})},
		{"odometerKm", ValidateCreateServiceLog(CreateServiceLogInput{WorkInput: WorkInput{DoneDate: date, OdometerKm: &zero}, Title: "Масло", Kind: LogService})},
		{"maintenanceItemId", ValidateResolveIssue(ResolveIssueInput{WorkInput: work, MaintenanceItemID: &zero, IntervalMonths: &months})},
		{"severity", ValidateIssue(CarIssue{Title: "Стук", Severity: "urgent", ReportedDate: date})},
		{"status", ValidateIssueFilter("urgent")},
	} {
		t.Run(tc.field, func(t *testing.T) {
			var got *ValidationError
			if !errors.As(tc.err, &got) || got.Field != tc.field || got.Message == "" {
				t.Errorf("error = %v, want validation error for %s", tc.err, tc.field)
			}
		})
	}
}
