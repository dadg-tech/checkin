package store

import (
	"math/big"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func recordPayment(t *testing.T, car *CarStore, date string, category domain.Category, amount domain.Kopecks) domain.Expense {
	t.Helper()
	expense, _, err := car.CreateExpenseWithTemplate(t.Context(), domain.Expense{
		Date: date, Category: category, Amount: amount, Source: domain.Manual,
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return expense
}

func TestMonthlyNormSplitsRegularReserveAndActualOneOff(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	current := func() domain.Summary {
		summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
		if err != nil {
			t.Fatal(err)
		}
		return summary
	}
	recordPayment(t, car, "2025-11-30", domain.Fuel, 100)
	recordPayment(t, car, "2026-09-01", domain.Fuel, 2_000_000)
	recordPayment(t, car, "2026-10-01", domain.Fuel, 1_800_000)
	recordPayment(t, other, "2026-11-01", domain.Fuel, 300)
	if norm := current().MonthlyNorm; norm != nil {
		t.Fatalf("norm with only two months = %+v", norm)
	}
	recordPayment(t, car, "2026-11-01", domain.Fuel, 2_000_001)
	recordPayment(t, car, "2026-11-02", domain.Service, 16_000_000)
	recordPayment(t, car, "2026-06-01", domain.Fuel, 2_000_001)
	recordPayment(t, car, "2026-12-03", domain.Fuel, 2_000_000)
	recordForecastReadings(t, car, forecastReading{"2026-11-30", 10000}, forecastReading{"2026-12-10", 10500})
	price := domain.Kopecks(200_000)
	id := insertPlanItem(t, car, "Масло", new("2027-03-01"), new(int64(11000)), &price)
	insertPlanItem(t, car, "Страховка", new("2027-01-01"), nil, new(domain.Kopecks(700_000)))
	insertPlanItem(t, other, "Чужой план", new("2026-12-10"), nil, &price)
	summary := current()
	norm := summary.MonthlyNorm
	if norm == nil || norm.RegularKopecks.String() != "2000001" || norm.ReserveKopecks.String() != "300000" ||
		norm.OneOffKopecks.String() != "0" || norm.HistoryMonths != 4 ||
		norm.TotalKopecks.String() != "2300001" || norm.Reason != nil {
		t.Fatalf("norm before completion = %+v", norm)
	}
	if _, _, err := car.CompleteMaintenance(ctx, id, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: "2026-12-10", Amount: &price},
	}, "", "2026-12-10", nil); err != nil {
		t.Fatal(err)
	}
	recordPayment(t, car, "2026-12-10", domain.Service, 1_400_000)
	summary = current()
	norm = summary.MonthlyNorm
	expectedTotal := new(big.Int).Add(norm.RegularKopecks, summary.Forecast.MonthlyReserveKopecks)
	if norm.RegularKopecks.String() != "2000001" || norm.OneOffKopecks.String() != "1600000" ||
		norm.ReserveKopecks.Cmp(summary.Forecast.MonthlyReserveKopecks) != 0 ||
		norm.TotalKopecks.Cmp(expectedTotal) != 0 || norm.Reason != nil {
		t.Fatalf("norm after completion and one-off work = %+v", norm)
	}
	for _, period := range []domain.SummaryPeriod{domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll} {
		summary, err := car.summary(ctx, "2026-11", period, now)
		if err != nil || summary.MonthlyNorm != nil {
			t.Fatalf("%s norm for other period = %+v, %v", period, summary.MonthlyNorm, err)
		}
	}
}

func TestOwnershipCostClipsCalendarAndMileageAcrossPeriods(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	other := provisionTestCar(t, db, 1002)
	now := time.Date(2024, 2, 10, 0, 0, 0, 0, time.UTC)
	recordPayment(t, other, "2024-01-01", domain.Insurance, 999_999)
	recordPayment(t, car, "2024-01-01", domain.Insurance, 366_000)
	item, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Title: "Масло", Kind: domain.MaintenanceService, IntervalKm: new(int64(10000)), IntervalMonths: new(int64(12)),
		DueDate: new("2024-01-01"), DueOdometerKm: new(int64(15000)),
	}, "2024-01-01")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CompleteMaintenance(ctx, item.ID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: "2024-01-01", Amount: new(domain.Kopecks(100_000)), OdometerKm: new(int64(15000))},
	}, "", "2024-01-01", nil); err != nil {
		t.Fatal(err)
	}
	// A linked document remains annual even with a custom expense category.
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "Документ", WorkInput: domain.WorkInput{
			DoneDate: "2024-01-01", Amount: new(domain.Kopecks(36600)), ExpenseCategory: new(domain.Other),
		},
	}, ""); err != nil {
		t.Fatal(err)
	}
	recordForecastReadings(t, car, forecastReading{"2024-01-31", 17000}, forecastReading{"2024-02-10", 18000},
		forecastReading{"2024-02-20", 19000})
	recordPayment(t, car, "2024-02-01", domain.Fuel, 10_001)
	recordPayment(t, car, "2024-02-02", domain.Wash, 3_000)
	recordPayment(t, car, "2024-02-03", domain.Parking, 500)
	recordPayment(t, car, "2024-02-22", domain.Parking, 80_000)
	summary, err := car.summary(ctx, "2024-02", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	c := summary.OwnershipCost
	if c.Days != 10 || c.Through != "2024-02-10" || c.DistanceKm == nil || *c.DistanceKm != 1000 ||
		c.InsuranceKopecks.String() != "11000" || c.ServiceKopecks.String() != "10000" ||
		c.FuelWashKopecks.String() != "13001" || c.ParkingKopecks.String() != "500" || c.OtherKopecks.Sign() != 0 ||
		summary.TotalKopecks.String() != "93501" || *summary.DistanceKm != 2000 {
		t.Fatalf("cost = %+v, cash = %+v", c, summary)
	}
	for _, period := range []domain.SummaryPeriod{domain.SummaryYear, domain.SummaryAll} {
		year, err := car.summary(ctx, "2024-02", period, now)
		if err != nil {
			t.Fatal(err)
		}
		c := year.OwnershipCost
		if c.Days != 41 || c.InsuranceKopecks.String() != "45100" || c.ServiceKopecks.String() != "30000" ||
			c.ParkingKopecks.String() != "500" || c.OtherKopecks.Sign() != 0 || year.MonthlyNorm != nil || year.Forecast != nil {
			t.Fatalf("%s cost = %+v", period, c)
		}
	}
}

func TestTireWearOnlyWhileInstalledAndNeverBeyondPrice(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2024, 7, 1, 0, 0, 0, 0, time.UTC)
	expense := recordPayment(t, car, "2024-03-02", domain.Service, 100_001)
	if err := car.UpdateTireSet(ctx, domain.SummerTires, domain.TireSetDetails{
		PurchaseDate: &expense.Date, PurchaseExpenseID: &expense.ID, LifespanKm: new(int64(3000)),
	}); err != nil {
		t.Fatal(err)
	}
	for _, change := range []domain.TireChangeoverInput{
		{Season: domain.SummerTires, Date: "2024-02-01", OdometerKm: 5000},
		{Season: domain.SummerTires, Date: "2024-04-01", OdometerKm: 10000},
		{Season: domain.WinterTires, Date: "2024-05-02", OdometerKm: 12000},
		{Season: domain.SummerTires, Date: "2024-06-01", OdometerKm: 19000},
	} {
		if err := car.SaveTireChangeover(ctx, 0, change); err != nil {
			t.Fatal(err)
		}
	}
	// A reading before installation cannot consume a new set's first 900 km.
	recordForecastReadings(t, car, forecastReading{"2024-03-30", 10900},
		forecastReading{"2024-04-30", 11000}, forecastReading{"2024-06-30", 24000})
	for month, want := range map[string]string{"2024-03": "0", "2024-04": "33334", "2024-05": "33333", "2024-06": "33334"} {
		summary, err := car.summary(ctx, month, domain.SummaryMonth, now)
		if err != nil {
			t.Fatal(err)
		}
		cost := summary.OwnershipCost
		if cost.TireSets != 1 || cost.TiresKopecks.String() != want || cost.TireMileageMissing != (month == "2024-03") ||
			cost.OtherKopecks.Sign() != 0 || cost.ServiceKopecks.Sign() != 0 {
			t.Fatalf("%s tire wear = %+v, want %s", month, cost, want)
		}
	}
}

func TestTelegramScheduledPaymentInNormAndOwnershipCost(t *testing.T) {
	t.Parallel()
	_, car, ctx := setupIntakeTest(t)
	for _, month := range []string{"09", "10", "11"} {
		recordPayment(t, car, "2025-"+month+"-01", domain.Fuel, 200_000)
	}
	insertPlanItem(t, car, "Замена масла в двигателе", new("2025-12-01"), nil, new(domain.Kopecks(365_000)))
	saved, err := car.SaveTelegramIntake(ctx, 777, 99, domain.IntakeData{
		Date: "2025-12-01", Category: domain.Service, Amount: 365_000,
		Works: []domain.IntakeWorkItem{{Title: "Замена моторного масла"}},
	}, nil)
	if err != nil || len(saved.UpdatedMaintenance) != 1 {
		t.Fatalf("intake = %+v, err = %v", saved, err)
	}
	summary, err := car.summary(ctx, "2025-12", domain.SummaryMonth, time.Date(2025, 12, 10, 0, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if summary.MonthlyNorm.OneOffKopecks.String() != "365000" || summary.MonthlyNorm.RegularKopecks.String() != "200000" ||
		summary.MonthlyNorm.Reason != nil || summary.OwnershipCost.ServiceKopecks.String() != "10000" ||
		summary.OwnershipCost.OtherKopecks.Sign() != 0 {
		t.Fatalf("payment not allocated once: %+v %+v", summary.MonthlyNorm, summary.OwnershipCost)
	}
}
