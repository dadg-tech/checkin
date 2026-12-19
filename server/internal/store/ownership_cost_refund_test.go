package store

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func recordRefund(t *testing.T, car *CarStore, date string, category domain.Category, amount domain.Kopecks, originalID int64) domain.Expense {
	t.Helper()
	expense, _, err := car.CreateExpenseWithTemplate(t.Context(), domain.Expense{
		Date: date, Category: category, Amount: amount, Source: domain.Manual,
		RefundOfExpenseID: &originalID, RefundReason: "Возврат",
	}, "", nil)
	if err != nil {
		t.Fatal(err)
	}
	return expense
}

func TestOwnershipCostRefundsFollowOriginalLayerAndBoundaries(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	now := time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC)
	insurance := recordPayment(t, car, "2025-01-01", domain.Insurance, 365_000)
	recordRefund(t, car, "2025-07-01", domain.Parking, 182_500, insurance.ID)
	fuel := recordPayment(t, car, "2025-08-01", domain.Fuel, 10_000)
	recordRefund(t, car, "2025-08-20", domain.Insurance, 4_000, fuel.ID)

	cost := func(month string, period domain.SummaryPeriod) domain.OwnershipCost {
		t.Helper()
		summary, err := car.summary(ctx, month, period, now)
		if err != nil {
			t.Fatal(err)
		}
		return *summary.OwnershipCost
	}
	for month, want := range map[string]string{
		"2025-01": "31000", "2025-06": "30000", "2025-07": "-75000",
		"2025-08": "15500", "2025-09": "15000",
	} {
		c := cost(month, domain.SummaryMonth)
		if c.InsuranceKopecks.String() != want || c.ServiceKopecks.Sign() != 0 || c.OtherKopecks.Sign() != 0 {
			t.Fatalf("%s insurance = %+v, want %s", month, c, want)
		}
	}
	august := cost("2025-08", domain.SummaryMonth)
	if august.FuelWashKopecks.String() != "6000" {
		t.Fatalf("august fuel/wash = %+v", august)
	}
	september := cost("2025-09", domain.SummaryMonth)
	if september.FuelWashKopecks.Sign() != 0 || september.InsuranceKopecks.String() != "15000" {
		t.Fatalf("refund repeated in september = %+v", september)
	}
	year := cost("2025-12", domain.SummaryYear)
	if year.InsuranceKopecks.String() != "182500" || year.FuelWashKopecks.String() != "6000" ||
		year.ServiceKopecks.Sign() != 0 || year.OtherKopecks.Sign() != 0 {
		t.Fatalf("annual refund allocation = %+v", year)
	}
}

func TestOwnershipCostRefundReducesLinkedTireWear(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 1, 15, 0, 0, 0, 0, time.UTC)
	expense := recordPayment(t, car, "2025-01-01", domain.TireExpense, 100_000)
	if err := car.UpdateTireSet(ctx, domain.SummerTires, domain.TireSetDetails{
		PurchaseDate: &expense.Date, PurchaseExpenseID: &expense.ID, LifespanKm: new(int64(10000)),
	}); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveTireChangeover(ctx, 0, domain.TireChangeoverInput{
		Season: domain.SummerTires, Date: "2025-01-01", OdometerKm: 10000,
	}); err != nil {
		t.Fatal(err)
	}
	recordForecastReadings(t, car,
		forecastReading{"2025-01-31", 11000}, forecastReading{"2025-02-28", 12000}, forecastReading{"2025-03-31", 13000})
	recordRefund(t, car, "2025-02-15", domain.Parking, 50_000, expense.ID)

	cost := func(month string, period domain.SummaryPeriod) domain.OwnershipCost {
		t.Helper()
		summary, err := car.summary(ctx, month, period, now)
		if err != nil {
			t.Fatal(err)
		}
		return *summary.OwnershipCost
	}
	for month, want := range map[string]string{"2025-01": "10000", "2025-02": "0", "2025-03": "5000"} {
		c := cost(month, domain.SummaryMonth)
		if c.TiresKopecks.String() != want || c.OtherKopecks.Sign() != 0 || c.ServiceKopecks.Sign() != 0 {
			t.Fatalf("%s tire wear = %+v, want %s", month, c, want)
		}
	}
	year := cost("2025-03", domain.SummaryYear)
	if year.TiresKopecks.String() != "15000" || year.OtherKopecks.Sign() != 0 {
		t.Fatalf("annual tire wear = %+v", year)
	}
}

func TestOwnershipCostUnlinkedTiresGoToTireLayer(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 1001)
	now := time.Date(2025, 3, 10, 0, 0, 0, 0, time.UTC)
	expense := recordPayment(t, car, "2025-01-10", domain.TireExpense, 50_000)
	recordRefund(t, car, "2025-02-05", domain.Other, 20_000, expense.ID)

	cost := func(month string) domain.OwnershipCost {
		t.Helper()
		summary, err := car.summary(ctx, month, domain.SummaryMonth, now)
		if err != nil {
			t.Fatal(err)
		}
		return *summary.OwnershipCost
	}
	if c := cost("2025-01"); c.TiresKopecks.String() != "50000" || c.OtherKopecks.Sign() != 0 {
		t.Fatalf("january tires = %+v", c)
	}
	if c := cost("2025-02"); c.TiresKopecks.String() != "-20000" || c.OtherKopecks.Sign() != 0 {
		t.Fatalf("february tire refund = %+v", c)
	}
	if c := cost("2025-03"); c.TiresKopecks.Sign() != 0 {
		t.Fatalf("tire refund repeated = %+v", c)
	}
}

func TestFuelHistoryTreatsMonthPrecisionAsUnknown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	number := func(value int64) *int64 { return &value }
	addFill := func(date string, precision domain.DatePrecision, km, ml, amount int64) domain.Expense {
		t.Helper()
		expense, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
			Date: date, DatePrecision: precision, Category: domain.Fuel,
			Amount: domain.Kopecks(amount), LitersML: number(ml), OdometerKm: number(km),
			IsFullTank: true, TankStatus: domain.TankFull, Source: domain.Manual,
		}, "", nil)
		if err != nil {
			t.Fatal(err)
		}
		return expense
	}
	addFill("2025-01-01", domain.DateDay, 1000, 40000, 200000)
	second := addFill("2025-01-10", domain.DateDay, 1500, 40000, 200000)
	monthly := addFill("2025-02", domain.DateMonth, 2000, 50000, 250000)
	fourth := addFill("2025-02-10", domain.DateDay, 2500, 40000, 200000)
	fifth := addFill("2025-02-20", domain.DateDay, 3000, 45000, 225000)

	history, err := car.FuelHistory(ctx, "2025-01-01", "2025-02-28")
	if err != nil {
		t.Fatal(err)
	}
	if len(history.Prices) != 5 {
		t.Fatalf("month-precision volume/price was dropped: %+v", history.Prices)
	}
	var monthlyPrice *domain.FuelPricePoint
	for i := range history.Prices {
		if history.Prices[i].ExpenseID == monthly.ID {
			monthlyPrice = &history.Prices[i]
		}
	}
	if monthlyPrice == nil || monthlyPrice.PricePerLiterKopecks.Cmp(domain.PricePerLiter(&monthly.Amount, monthly.LitersML)) != 0 {
		t.Fatalf("month-precision price = %+v", monthlyPrice)
	}
	consumption := history.Consumption
	if len(consumption) != 4 ||
		consumption[0].LitersPer100Km != nil ||
		consumption[1].ExpenseID != second.ID || *consumption[1].LitersPer100Km != 8 ||
		consumption[2].ExpenseID != fourth.ID || consumption[2].LitersPer100Km != nil ||
		consumption[3].ExpenseID != fifth.ID || consumption[3].StartDate != consumption[2].Date ||
		*consumption[3].LitersPer100Km != 9 {
		t.Fatalf("consumption crossed month-precision fill: %+v", consumption)
	}
	for _, point := range consumption {
		if point.ExpenseID == monthly.ID {
			t.Fatalf("month-precision fill produced a consumption point: %+v", point)
		}
	}
}

func TestMonthOnlyFuelWithoutMileageCannotBeOrderedBetweenDailyFills(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	for i, date := range []string{"2025-03-10", "2025-03-20", "2025-03"} {
		fill := domain.Expense{Date: date, Category: domain.Fuel, Amount: 200000, TankStatus: domain.TankFull, LitersML: new(int64(40000))}
		if i < 2 {
			fill.OdometerKm = new(int64(10000 + i*500))
		}
		if _, _, err := car.CreateExpenseWithTemplate(ctx, fill, "", nil); err != nil {
			t.Fatal(err)
		}
	}
	history, err := car.FuelHistory(ctx, "2025-03-01", "2025-03-31")
	if err != nil || len(history.Prices) != 3 || len(history.Consumption) != 0 {
		t.Fatalf("ambiguous fuel interval: %+v, %v", history, err)
	}
}

func TestBMWClubMonthPrecisionRetainsSpendAndResetsFuelInterval(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	now := time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)
	consent := BMWClubConsent{Consent: true, Variant: "G28/320LI/B48", City: "Казань"}
	number := func(value int64) *int64 { return &value }
	var first *CarStore
	for i := range 10 {
		car := provisionTestCar(t, db, int64(300+i))
		if i == 0 {
			first = car
		}
		if err := car.JoinBMWClub(ctx, consent); err != nil {
			t.Fatal(err)
		}
		addFill := func(date string, precision domain.DatePrecision, km, amount int64) {
			t.Helper()
			if _, _, err := car.CreateExpenseWithTemplate(ctx, domain.Expense{
				Date: date, DatePrecision: precision, Category: domain.Fuel,
				Amount: domain.Kopecks(amount), LitersML: number(40000), OdometerKm: number(km),
				IsFullTank: true, TankStatus: domain.TankFull, Source: domain.Manual,
			}, "", nil); err != nil {
				t.Fatal(err)
			}
		}
		addFill("2026-10-10", domain.DateDay, 10000, 200000)
		addFill("2026-10-20", domain.DateDay, 10500, 200000)
		addFill("2026-11", domain.DateMonth, 11500, 500000)
		addFill("2026-11-15", domain.DateDay, 12000, 200000)
		addFill("2026-11-25", domain.DateDay, 12500, 200000)
	}
	report, err := first.BMWClub(ctx, now)
	if err != nil {
		t.Fatal(err)
	}
	if report.Monthly == nil || *report.Monthly != (clubMean{10, 650000}) {
		t.Fatalf("month-precision spend dropped from monthly = %+v", report.Monthly)
	}
	if report.Fuel == nil || *report.Fuel != (clubMean{10, 80}) {
		t.Fatalf("month-precision date affected consumption = %+v", report.Fuel)
	}
}

func TestOwnershipCostLinkedInsuranceCountedOnce(t *testing.T) {
	t.Parallel()
	car := openMigratedStore(t)
	ctx := t.Context()
	if _, _, err := car.CreateServiceLog(ctx, domain.CreateServiceLogInput{
		Kind: domain.LogDocument, Title: "ОСАГО", WorkInput: domain.WorkInput{
			DoneDate: "2025-01-01", Amount: new(domain.Kopecks(365000)), ExpenseCategory: new(domain.Insurance),
		},
	}, ""); err != nil {
		t.Fatal(err)
	}
	recordPayment(t, car, "2025-01-20", domain.Parking, 99999)
	for _, tc := range []struct {
		month string
		want  int64
	}{{"2025-01", 31000}, {"2025-02", 28000}} {
		summary, err := car.summary(ctx, tc.month, domain.SummaryMonth, time.Date(2025, 3, 1, 0, 0, 0, 0, time.UTC))
		if err != nil {
			t.Fatal(err)
		}
		if got := summary.OwnershipCost.InsuranceKopecks.Int64(); got != tc.want {
			t.Fatalf("%s insurance = %d, want %d", tc.month, got, tc.want)
		}
		wantParking := map[string]string{"2025-01": "99999", "2025-02": "0"}[tc.month]
		if summary.OwnershipCost.ParkingKopecks.String() != wantParking || summary.OwnershipCost.OtherKopecks.Sign() != 0 {
			t.Fatalf("%s parking = %+v, want %s", tc.month, summary.OwnershipCost, wantParking)
		}
	}
}
