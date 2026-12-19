package domain

import (
	"math"
	"slices"
	"testing"
)

func TestForecastOverdueClampsAndAccumulatesWithoutOverflow(t *testing.T) {
	t.Parallel()
	const today = "2028-01-31"
	item := MaintenanceItem{
		DueDate: new("2022-01-01"), IntervalMonths: new(int64(1)),
		LastAmountKopecks: new(Kopecks(math.MaxInt64)),
	}
	plan := BuildForecast([]MaintenanceItem{EvaluateMaintenance(item, 0, today)}, MileageForecast{}, today)
	if plan.Incomplete || plan.TotalKopecks.String() != "36893488147419103228" ||
		plan.MonthlyReserveKopecks.String() != "12297829382473034410" {
		t.Fatalf("unexpected forecast = %+v", plan)
	}
	var dates []string
	for _, entry := range plan.Entries {
		dates = append(dates, entry.Date)
	}
	if !slices.Equal(dates, []string{today, "2028-02-29", "2028-03-29", "2028-04-29"}) {
		t.Fatalf("unexpected dates = %v", dates)
	}
}

func TestForecastWithoutMileagePace(t *testing.T) {
	t.Parallel()
	items := []MaintenanceItem{
		{Title: "Разовый осмотр"},
		{Title: "Свечи", IntervalKm: new(int64(5000))},
		{Title: "Ремень", KmRemaining: new(int64(100))},
		{Title: "Масло", KmRemaining: new(int64(100)), DueDate: new("2027-01-15"),
			ExpectedAmountKopecks: new(Kopecks(0)), LastAmountKopecks: new(Kopecks(10000))},
		{Title: "Фильтры", KmRemaining: new(int64(0)), LastAmountKopecks: new(Kopecks(30001))},
	}
	plan := BuildForecast(items, MileageForecast{}, "2027-01-01")
	if !plan.Incomplete || !slices.Equal(plan.MissingTarget, []string{"Свечи"}) ||
		!slices.Equal(plan.Unscheduled, []string{"Ремень"}) || !slices.Equal(plan.CalendarOnly, []string{"Масло"}) {
		t.Fatalf("unexpected data gaps = %+v", plan)
	}
	if len(plan.Entries) != 2 || plan.Entries[0].Date != plan.AsOf || plan.Entries[0].Reason != "mileage" ||
		plan.Entries[1].Source != "plan" || plan.UnknownCount != 0 || plan.TotalKopecks.String() != "30001" {
		t.Fatalf("unexpected entries = %+v", plan)
	}
}
