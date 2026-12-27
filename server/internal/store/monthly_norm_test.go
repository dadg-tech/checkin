package store

import (
	"math/big"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMonthlyNormRegularMedianUsesTwelveMonthsAndRejectsOutliers(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	// Outside the 12 completed months before December 2026.
	recordPayment(t, car, "2025-11-15", domain.Fuel, 9_000_000)
	// Twelve completed months start at 2025-12. Mix recurring categories and
	// put a large episodic service bill in the same month.
	recordPayment(t, car, "2025-12-03", domain.Fuel, 600_000)
	recordPayment(t, car, "2025-12-04", domain.Wash, 300_000)
	recordPayment(t, car, "2025-12-05", domain.Parking, 100_000)
	recordPayment(t, car, "2025-12-06", domain.Service, 9_000_000)
	recordPayment(t, car, "2026-01-05", domain.Fuel, 1_000_000)
	recordPayment(t, car, "2026-02-05", domain.Fuel, 1_500_000)
	recordPayment(t, car, "2026-03-05", domain.Fuel, 50_000_000)
	// An episodic-only month must not become a zero recurring history month.
	recordPayment(t, car, "2026-04-05", domain.Service, 7_000_000)
	recordPayment(t, car, "2026-12-03", domain.Fuel, 500_000)
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm := summary.MonthlyNorm
	if norm == nil || norm.HistoryMonths != 4 || norm.RegularKopecks.String() != "1000000" ||
		norm.ReserveKopecks.Sign() != 0 || norm.OneOffKopecks.Sign() != 0 ||
		norm.TotalKopecks.String() != "1000000" || norm.Reason != nil {
		t.Fatalf("norm = %+v", norm)
	}
}

func TestMonthlyNormAnnualInsuranceContributesTwelfth(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	for _, month := range []string{"2026-09", "2026-10", "2026-11"} {
		recordPayment(t, car, month+"-01", domain.Fuel, 1_000_000)
	}
	// Older than the trailing 12 calendar months including December.
	recordPayment(t, car, "2025-12-01", domain.Insurance, 12_000_000)
	recordPayment(t, car, "2026-01-15", domain.Insurance, 1_200_000)
	recordPayment(t, car, "2026-12-05", domain.Insurance, 600_000)
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm := summary.MonthlyNorm
	if norm == nil || norm.HistoryMonths != 3 || norm.RegularKopecks.String() != "1150000" ||
		norm.RecurringKopecks.String() != "1000000" ||
		norm.ReserveKopecks.Sign() != 0 || norm.OneOffKopecks.String() != "600000" ||
		norm.TotalKopecks.String() != "1150000" || norm.Reason != nil {
		t.Fatalf("norm = %+v", norm)
	}
}

func TestMonthlyNormComparesRecurringActualAndIgnoresOneOffReason(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	for _, month := range []string{"2026-08", "2026-09", "2026-10", "2026-11"} {
		recordPayment(t, car, month+"-01", domain.Fuel, 1_000_000)
	}
	insertPlanItem(t, car, "ТО", new("2027-01-15"), nil, new(domain.Kopecks(300_000)))
	recordPayment(t, car, "2026-12-02", domain.Fuel, 500_000)
	recordPayment(t, car, "2026-12-03", domain.Service, 5_000_000)
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm := summary.MonthlyNorm
	if norm == nil || norm.RegularKopecks.String() != "1000000" || norm.ReserveKopecks.String() != "100000" ||
		norm.OneOffKopecks.String() != "5000000" || norm.TotalKopecks.String() != "1100000" || norm.Reason != nil {
		t.Fatalf("norm while below regular pace = %+v", norm)
	}
	recordPayment(t, car, "2026-12-04", domain.Wash, 700_000)
	summary, err = car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm = summary.MonthlyNorm
	if norm == nil || norm.RegularKopecks.String() != "1000000" || norm.OneOffKopecks.String() != "5000000" ||
		norm.Reason == nil || norm.Reason.Category != domain.Wash || norm.Reason.TotalKopecks.String() != "700000" {
		t.Fatalf("norm after recurring overrun = %+v", norm)
	}
}

func TestMonthlyNormLinkedMaintenanceIsOneOffAndReserveIsForecast(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	for _, month := range []string{"2026-09", "2026-10", "2026-11"} {
		recordPayment(t, car, month+"-01", domain.Fuel, 1_000_000)
	}
	insertPlanItem(t, car, "ТО", new("2027-01-15"), nil, new(domain.Kopecks(300_000)))
	service := domain.Kopecks(250_000)
	serviceID := insertPlanItem(t, car, "Масло", new("2026-12-10"), nil, &service)
	if _, _, err := car.CompleteMaintenance(ctx, serviceID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: "2026-12-10", Amount: &service},
	}, "", "2026-12-10", nil); err != nil {
		t.Fatal(err)
	}
	documentAmount := domain.Kopecks(120_000)
	due := "2026-12-10"
	document, err := car.CreateMaintenance(ctx, domain.MaintenanceItem{
		Kind: domain.MaintenanceDocument, Title: "ОСАГО", DueDate: &due,
		ExpectedAmountKopecks: &documentAmount,
	}, "2026-12-10")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.CompleteMaintenance(ctx, document.ID, domain.CompleteMaintenanceInput{
		WorkInput: domain.WorkInput{DoneDate: "2026-12-10", Amount: &documentAmount},
	}, "", "2026-12-10", nil); err != nil {
		t.Fatal(err)
	}
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm := summary.MonthlyNorm
	if norm == nil || norm.RegularKopecks.String() != "1000000" || norm.ReserveKopecks.String() != "100000" ||
		norm.OneOffKopecks.String() != "370000" || norm.TotalKopecks.String() != "1100000" ||
		norm.HistoryMonths != 3 || norm.Reason != nil {
		t.Fatalf("norm = %+v", norm)
	}
	if summary.Forecast == nil || summary.Forecast.MonthlyReserveKopecks.Cmp(big.NewInt(100_000)) != 0 {
		t.Fatalf("forecast = %+v", summary.Forecast)
	}
}

func TestMonthlyNormRequiresThreeRecurringHistoryMonths(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	recordPayment(t, car, "2026-10-01", domain.Fuel, 1_000_000)
	recordPayment(t, car, "2026-11-01", domain.Fuel, 1_000_000)
	for _, month := range []string{"2026-05", "2026-06", "2026-07", "2026-08"} {
		recordPayment(t, car, month+"-01", domain.Service, 5_000_000)
	}
	recordPayment(t, car, "2026-09-01", domain.Insurance, 5_000_000)
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	if summary.MonthlyNorm != nil {
		t.Fatalf("episodic-only months created history: %+v", summary.MonthlyNorm)
	}
	recordPayment(t, car, "2026-08-15", domain.Parking, 1_000_000)
	summary, err = car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	if summary.MonthlyNorm == nil || summary.MonthlyNorm.HistoryMonths != 3 {
		t.Fatalf("norm = %+v", summary.MonthlyNorm)
	}
}

func TestMonthlyNormBacktestUsesEarlierMonthsOnly(t *testing.T) {
	t.Parallel()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 20, 0, 0, 0, 0, time.UTC)
	for _, date := range []string{"2025-01-01", "2025-03-01", "2025-10-01"} {
		recordPayment(t, car, date, domain.Fuel, 10000)
	}
	recordPayment(t, car, "2025-12-01", domain.Wash, 20000)
	recordPayment(t, car, "2026-07-01", domain.Service, 200000)
	recordPayment(t, car, "2026-08-01", domain.Fuel, 30000)
	recordPayment(t, car, "2026-09-01", domain.Parking, 40000)
	recordPayment(t, car, "2026-11-01", domain.Fuel, 50000)
	recordPayment(t, car, "2026-11-01", domain.Insurance, 120000)
	recordPayment(t, car, "2026-12-01", domain.Fuel, 70000)
	summary, err := car.summary(t.Context(), "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	n := summary.MonthlyNorm
	if n == nil || n.HistoryMonths != 4 || n.RecurringKopecks.String() != "35000" || n.Backtest == nil {
		t.Fatalf("live baseline should use only the last 12 months: %+v", n)
	}
	b := n.Backtest
	// Errors: Dec 2025 10000, Sep 2026 20000, Nov 2026 20000. August lacks three earlier months.
	if b.Months != 3 || b.LastMonth != "2026-11" || b.ExpectedKopecks.String() != "30000" ||
		b.ActualKopecks.String() != "50000" || b.MeanAbsoluteErrorKopecks.String() != "16667" {
		t.Fatalf("backtest = %+v", b)
	}
}

func TestMonthlyNormBudgetExcludesConfirmedScheduledPayments(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	car := openMigratedStore(t)
	now := time.Date(2026, 12, 10, 0, 0, 0, 0, time.UTC)
	template, _, err := car.CreateTemplateWithKey(ctx, domain.ExpenseTemplate{
		Name: "Parking", Category: domain.Parking, Amount: new(domain.Kopecks(20_000)),
		RecurrenceKind: "monthly", RecurrenceDay: new(1),
	}, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := car.DB.ExecContext(ctx, "UPDATE expense_templates SET next_due_date = '2026-09-01' WHERE id = ?", template.ID); err != nil {
		t.Fatal(err)
	}
	for _, month := range []string{"2026-09", "2026-10", "2026-11"} {
		recordPayment(t, car, month+"-02", domain.Fuel, 40_000)
		recordPayment(t, car, month+"-03", domain.Wash, 10_000)
		if _, _, err := car.ConfirmRecurringTemplate(ctx, template.ID, month, month+"-01", "", now); err != nil {
			t.Fatal(err)
		}
	}
	summary, err := car.summary(ctx, "2026-12", domain.SummaryMonth, now)
	if err != nil {
		t.Fatal(err)
	}
	norm := summary.MonthlyNorm
	if norm == nil || norm.RecurringKopecks.Int64() != 70_000 ||
		norm.BudgetFuelKopecks.Int64() != 40_000 || norm.BudgetOtherRunningKopecks.Int64() != 10_000 {
		t.Fatalf("norm = %+v", norm)
	}
}
