package domain

import (
	"testing"
)

func wrappedLiters(ml int64) *int64 { return &ml }

func TestBuildAnnualWrappedAggregatesYearAndComparison(t *testing.T) {
	t.Parallel()
	amount := Kopecks(900000)
	input := AnnualWrappedInput{
		Year:     2026,
		Currency: "RUB",
		Expenses: []AnnualWrappedExpense{
			{ID: 1, Date: "2026-01-10", Category: Fuel, AmountKopecks: 300000, LitersML: wrappedLiters(40000), FuelBrand: "Лукойл", FuelStation: "Лукойл"},
			{ID: 2, Date: "2026-02-10", Category: Fuel, AmountKopecks: 200000, Refund: true, LitersML: wrappedLiters(10000), FuelBrand: "Лукойл"},
			{ID: 3, Date: "2026-03-10", Category: Fuel, AmountKopecks: 250000, LitersML: wrappedLiters(30000), FuelBrand: "Лукойл", FuelStation: "Лукойл"},
			{ID: 4, Date: "2026-04-10", Category: Service, AmountKopecks: 400000},
			{ID: 5, Date: "2025-04-10", Category: Service, AmountKopecks: 800000},
			{ID: 6, Date: "2025-05-10", Category: Fuel, AmountKopecks: 100000, LitersML: wrappedLiters(20000), FuelBrand: "Лукойл"},
		},
		Readings: []AnnualWrappedReading{
			{ID: 1, Date: "2026-01-01", OdometerKm: 10000},
			{ID: 2, Date: "2026-12-31", OdometerKm: 20000},
			{ID: 3, Date: "2025-01-01", OdometerKm: 5000},
			{ID: 4, Date: "2025-12-31", OdometerKm: 10000},
		},
		ServiceLogs: []AnnualWrappedServiceLog{
			{ID: 7, Date: "2026-05-01", Kind: LogRepair, Title: "Замена радиатора", AmountKopecks: &amount},
		},
	}
	report := BuildAnnualWrapped(input, AnnualWrappedOptions{IncludeAmounts: true})
	if report.Year != 2026 || report.Currency != "RUB" || report.Shareable {
		t.Fatalf("report header = %+v", report)
	}
	if report.DistanceKm == nil || *report.DistanceKm != 10000 {
		t.Fatalf("distance = %v", report.DistanceKm)
	}
	if report.EntryCount != 3 || report.FuelCount != 2 || report.TotalLiters != 60 || report.ServiceVisitCount != 1 {
		t.Fatalf("counts = entries %d fuel %d liters %v visits %d", report.EntryCount, report.FuelCount, report.TotalLiters, report.ServiceVisitCount)
	}
	if report.TotalKopecks == nil || *report.TotalKopecks != 750000 {
		t.Fatalf("total = %v", report.TotalKopecks)
	}
	if report.CostPerKmKopecks == nil || *report.CostPerKmKopecks != 75 {
		t.Fatalf("cost per km = %v", report.CostPerKmKopecks)
	}
	if report.TopExpenseCategory == nil || report.TopExpenseCategory.Category != Service {
		t.Fatalf("top category = %+v", report.TopExpenseCategory)
	}
	if report.TopFuelBrand != "Лукойл" || report.TopFuelStation != "Лукойл" || report.FuelBrandRedacted {
		t.Fatalf("fuel brand = %q station = %q redacted=%v", report.TopFuelBrand, report.TopFuelStation, report.FuelBrandRedacted)
	}
	if report.BiggestRepair == nil || report.BiggestRepair.SourceID != 7 || report.BiggestRepair.Title != "Замена радиатора" {
		t.Fatalf("repair = %+v", report.BiggestRepair)
	}
	if report.BiggestWin == nil || report.BiggestWin.Category != Service || report.BiggestWin.ChangePercent != 50 {
		t.Fatalf("win = %+v", report.BiggestWin)
	}
	yoy := report.YearOverYear
	if yoy == nil || !yoy.Available || yoy.PreviousYear != 2025 || yoy.PreviousEntryCount != 2 || yoy.PreviousTotalKopecks == nil ||
		*yoy.PreviousTotalKopecks != 900000 || yoy.TotalChangePercent == nil || *yoy.TotalChangePercent != -17 {
		t.Fatalf("yoy = %+v", yoy)
	}
	if yoy.PreviousDistanceKm == nil || *yoy.PreviousDistanceKm != 5000 {
		t.Fatalf("previous distance = %v", yoy.PreviousDistanceKm)
	}
}

func TestBuildAnnualWrappedUsesPriorYearEndBaseline(t *testing.T) {
	t.Parallel()
	report := BuildAnnualWrapped(AnnualWrappedInput{
		Year:     2026,
		Currency: "RUB",
		Expenses: []AnnualWrappedExpense{{ID: 1, Date: "2026-06-01", Category: Other, AmountKopecks: 100000}},
		Readings: []AnnualWrappedReading{
			{ID: 1, Date: "2025-12-31", OdometerKm: 10000},
			{ID: 2, Date: "2026-11-01", OdometerKm: 18000},
			{ID: 3, Date: "2026-12-27", OdometerKm: 20000},
		},
	}, AnnualWrappedOptions{IncludeAmounts: true})
	if report.DistanceKm == nil || *report.DistanceKm != 10000 {
		t.Fatalf("distance = %v, want 10000", report.DistanceKm)
	}
	if report.CostPerKmKopecks == nil || *report.CostPerKmKopecks != 10 {
		t.Fatalf("cost per km = %v, want 10", report.CostPerKmKopecks)
	}
	if report.YearOverYear == nil || report.YearOverYear.DistanceKm == nil || *report.YearOverYear.DistanceKm != 10000 {
		t.Fatalf("yoy distance = %+v", report.YearOverYear)
	}
}

func TestBuildAnnualWrappedShareableRedactsPrivateLabelsAndDefaultAmounts(t *testing.T) {
	t.Parallel()
	amount := Kopecks(500000)
	report := BuildAnnualWrapped(AnnualWrappedInput{
		Year:     2026,
		Currency: "RUB",
		Expenses: []AnnualWrappedExpense{
			{ID: 1, Date: "2026-01-10", Category: Fuel, AmountKopecks: 100000, LitersML: wrappedLiters(30000), FuelBrand: "Лукойл", FuelStation: "АЗС на Тверской"},
			{ID: 2, Date: "2026-02-10", Category: Service, AmountKopecks: 200000},
		},
		Readings:    []AnnualWrappedReading{{ID: 1, Date: "2026-01-01", OdometerKm: 100}, {ID: 2, Date: "2026-06-01", OdometerKm: 1100}},
		ServiceLogs: []AnnualWrappedServiceLog{{ID: 5, Date: "2026-02-10", Kind: LogRepair, Title: "Секретный комментарий клиента", AmountKopecks: &amount}},
	}, AnnualWrappedOptions{Shareable: true})
	if !report.Shareable || report.IncludeAmounts {
		t.Fatalf("options leaked: %+v", report)
	}
	if report.TopFuelBrand != "" || report.TopFuelStation != "" || !report.FuelBrandRedacted {
		t.Fatalf("fuel labels not redacted: %+v", report)
	}
	if report.TotalKopecks != nil || report.CostPerKmKopecks != nil {
		t.Fatalf("amounts included by default: %+v", report)
	}
	if report.TopExpenseCategory == nil || report.TopExpenseCategory.TotalKopecks != nil {
		t.Fatalf("category amount leaked: %+v", report.TopExpenseCategory)
	}
	for _, category := range report.Categories {
		if category.TotalKopecks != nil {
			t.Fatalf("category amount leaked: %+v", category)
		}
	}
	if report.BiggestRepair == nil || report.BiggestRepair.Title != "" || report.BiggestRepair.AmountKopecks != nil {
		t.Fatalf("repair leaked: %+v", report.BiggestRepair)
	}
	if report.YearOverYear == nil || report.YearOverYear.TotalKopecks != nil || report.YearOverYear.TotalChangePercent != nil {
		t.Fatalf("yoy leaked: %+v", report.YearOverYear)
	}
	// Explicit opt-in still redacts identifying labels.
	withAmounts := BuildAnnualWrapped(AnnualWrappedInput{
		Year:     2026,
		Currency: "RUB",
		Expenses: []AnnualWrappedExpense{{ID: 1, Date: "2026-01-10", Category: Fuel, AmountKopecks: 100000, FuelBrand: "Лукойл", FuelStation: "АЗС на Тверской"}},
	}, AnnualWrappedOptions{Shareable: true, IncludeAmounts: true})
	if withAmounts.TotalKopecks == nil || *withAmounts.TotalKopecks != 100000 {
		t.Fatalf("opt-in total = %v", withAmounts.TotalKopecks)
	}
	if withAmounts.TopFuelBrand != "" || withAmounts.TopFuelStation != "" {
		t.Fatalf("opt-in leaked fuel labels: %+v", withAmounts)
	}
}

func TestSanitizeAnnualWrappedForShareStripsTamperedFields(t *testing.T) {
	t.Parallel()
	total := Kopecks(123)
	saved := Kopecks(50)
	five := int64(5)
	report := AnnualWrappedReport{
		Year: 2026, Shareable: false, IncludeAmounts: false,
		TopFuelBrand: "Лукойл", TopFuelStation: "Тверская", FuelCount: 1,
		TotalKopecks: &total, CostPerKmKopecks: &total,
		TopExpenseCategory: &AnnualWrappedCategory{Category: Service, TotalKopecks: &total},
		Categories:         []AnnualWrappedCategory{{Category: Service, TotalKopecks: &total}},
		BiggestRepair:      &AnnualWrappedRepair{SourceID: 4, Title: "Личная заметка", AmountKopecks: &total},
		BiggestWin:         &AnnualWrappedWin{Category: Fuel, ChangePercent: 10, SavedKopecks: &saved},
		YearOverYear:       &AnnualWrappedComparison{Available: true, TotalKopecks: &total, PreviousTotalKopecks: &total, TotalChangePercent: &five},
	}
	cleaned := SanitizeAnnualWrappedForShare(report)
	if !cleaned.Shareable || !cleaned.FuelBrandRedacted || cleaned.TopFuelBrand != "" || cleaned.TopFuelStation != "" {
		t.Fatalf("cleaned header = %+v", cleaned)
	}
	if cleaned.TotalKopecks != nil || cleaned.CostPerKmKopecks != nil || cleaned.TopExpenseCategory.TotalKopecks != nil ||
		cleaned.Categories[0].TotalKopecks != nil || cleaned.BiggestRepair.Title != "" || cleaned.BiggestRepair.AmountKopecks != nil ||
		cleaned.BiggestWin.SavedKopecks != nil || cleaned.YearOverYear.TotalKopecks != nil || cleaned.YearOverYear.TotalChangePercent != nil {
		t.Fatalf("cleaned fields retain private data: %+v", cleaned)
	}
}

func TestBuildAnnualWrappedWithoutPriorYearIsDeterministic(t *testing.T) {
	t.Parallel()
	input := AnnualWrappedInput{
		Year:     2026,
		Currency: "RUB",
		Expenses: []AnnualWrappedExpense{{ID: 1, Date: "2026-01-10", Category: Other, AmountKopecks: 1000}},
	}
	first := BuildAnnualWrapped(input, AnnualWrappedOptions{IncludeAmounts: true})
	second := BuildAnnualWrapped(input, AnnualWrappedOptions{IncludeAmounts: true})
	if first.TotalKopecks == nil || *first.TotalKopecks != 1000 || first.CostPerKmKopecks != nil {
		t.Fatalf("first = %+v", first)
	}
	if first.YearOverYear == nil || first.YearOverYear.Available || first.YearOverYear.TotalChangePercent != nil {
		t.Fatalf("yoy = %+v", first.YearOverYear)
	}
	if first.BiggestWin != nil || first.BiggestRepair != nil {
		t.Fatalf("unexpected highlights: %+v %+v", first.BiggestWin, first.BiggestRepair)
	}
	if second.TotalKopecks == nil || *second.TotalKopecks != *first.TotalKopecks || second.YearOverYear.Available != first.YearOverYear.Available {
		t.Fatalf("not deterministic: %+v vs %+v", first, second)
	}
}
