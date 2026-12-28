package domain

import (
	"errors"
	"testing"
)

func TestComputeDepreciationAndTco(t *testing.T) {
	t.Parallel()
	price := int64(300_000_000)
	initial := int64(50_000)
	valuations := []CarValuation{
		{ID: 3, ValuedOn: "2026-01-01", AmountKopecks: 240_000_000, Source: ValuationManual},
		{ID: 1, ValuedOn: "2025-01-01", AmountKopecks: 260_000_000, Source: ValuationMarket},
		{ID: 2, ValuedOn: "2025-01-01", AmountKopecks: 250_000_000, Source: ValuationMarket},
	}
	summary := ComputeDepreciation(DepreciationInput{
		PurchaseDate:          "2024-01-01",
		PurchasePriceKopecks:  &price,
		InitialOdometerKm:     &initial,
		CurrentOdometerKm:     90_000,
		Valuations:            valuations,
		OperatingCostsKopecks: 30_000_000,
	})
	if summary.ValuationCount != 3 || summary.LatestValuedOn == nil || *summary.LatestValuedOn != "2026-01-01" ||
		summary.LatestValuationKopecks == nil || *summary.LatestValuationKopecks != 240_000_000 ||
		summary.LatestValuationSource == nil || *summary.LatestValuationSource != ValuationManual {
		t.Fatalf("latest valuation = %+v", summary)
	}
	if summary.OwnershipDays != 731 || summary.OwnedDistanceKm != 40_000 {
		t.Fatalf("ownership span = days %d, km %d", summary.OwnershipDays, summary.OwnedDistanceKm)
	}
	if summary.DepreciationKopecks == nil || *summary.DepreciationKopecks != 60_000_000 {
		t.Fatalf("depreciation = %v", summary.DepreciationKopecks)
	}
	if summary.AnnualizedDepreciationKopecks == nil || *summary.AnnualizedDepreciationKopecks != 29_958_960 {
		t.Fatalf("annualized depreciation = %v", summary.AnnualizedDepreciationKopecks)
	}
	if summary.DepreciationPerKmKopecks == nil || *summary.DepreciationPerKmKopecks != 1500 {
		t.Fatalf("depreciation per km = %v", summary.DepreciationPerKmKopecks)
	}
	if summary.TcoWithoutDepreciationKopecks != 30_000_000 ||
		summary.TcoWithDepreciationKopecks == nil || *summary.TcoWithDepreciationKopecks != 90_000_000 ||
		summary.TcoPerKmWithoutDepreciationKopecks == nil || *summary.TcoPerKmWithoutDepreciationKopecks != 750 ||
		summary.TcoPerKmWithDepreciationKopecks == nil || *summary.TcoPerKmWithDepreciationKopecks != 2250 {
		t.Fatalf("tco = %+v", summary)
	}

	noValuation := ComputeDepreciation(DepreciationInput{
		PurchaseDate: "2024-01-01", PurchasePriceKopecks: &price, CurrentOdometerKm: 10_000,
	})
	if noValuation.DepreciationKopecks != nil || noValuation.AnnualizedDepreciationKopecks != nil ||
		noValuation.DepreciationPerKmKopecks != nil || noValuation.TcoWithDepreciationKopecks != nil ||
		noValuation.TcoWithoutDepreciationKopecks != 0 || noValuation.OwnedDistanceKm != 0 ||
		noValuation.TcoPerKmWithoutDepreciationKopecks != nil {
		t.Fatalf("missing valuation summary = %+v", noValuation)
	}

	noPrice := ComputeDepreciation(DepreciationInput{
		Valuations: valuations,
	})
	if noPrice.DepreciationKopecks != nil || noPrice.LatestValuationKopecks == nil || noPrice.PurchasePriceKopecks != nil {
		t.Fatalf("missing purchase price summary = %+v", noPrice)
	}
}

func TestDepreciationRequiresInitialOdometerBaseline(t *testing.T) {
	t.Parallel()
	price := int64(30_000_000)
	valuations := []CarValuation{{ID: 1, ValuedOn: "2026-01-01", AmountKopecks: 24_000_000}}
	zero := int64(0)
	for _, tc := range []struct {
		name    string
		initial *int64
	}{
		{"unset", nil},
		{"zero", &zero},
	} {
		t.Run(tc.name, func(t *testing.T) {
			summary := ComputeDepreciation(DepreciationInput{
				PurchaseDate:          "2024-01-01",
				PurchasePriceKopecks:  &price,
				InitialOdometerKm:     tc.initial,
				CurrentOdometerKm:     90_000,
				Valuations:            valuations,
				OperatingCostsKopecks: 1_000_000,
			})
			if summary.OwnedDistanceKm != 0 || summary.DepreciationPerKmKopecks != nil ||
				summary.TcoPerKmWithoutDepreciationKopecks != nil ||
				summary.TcoPerKmWithDepreciationKopecks != nil {
				t.Fatalf("missing baseline should leave per-km unset: %+v", summary)
			}
			if summary.DepreciationKopecks == nil || *summary.DepreciationKopecks != 6_000_000 ||
				summary.TcoWithDepreciationKopecks == nil || *summary.TcoWithDepreciationKopecks != 7_000_000 {
				t.Fatalf("totals without baseline = %+v", summary)
			}
		})
	}
	initial := int64(50_000)
	summary := ComputeDepreciation(DepreciationInput{
		PurchaseDate:         "2024-01-01",
		PurchasePriceKopecks: &price,
		InitialOdometerKm:    &initial,
		CurrentOdometerKm:    90_000,
		Valuations:           valuations,
	})
	if summary.OwnedDistanceKm != 40_000 || summary.DepreciationPerKmKopecks == nil ||
		*summary.DepreciationPerKmKopecks != 150 || summary.TcoPerKmWithoutDepreciationKopecks == nil ||
		summary.TcoPerKmWithDepreciationKopecks == nil || *summary.TcoPerKmWithDepreciationKopecks != 150 {
		t.Fatalf("valid baseline summary = %+v", summary)
	}
}

func TestDepreciationSameDayTieAndAppreciation(t *testing.T) {
	t.Parallel()
	price := int64(1000)
	valuations := []CarValuation{
		{ID: 1, ValuedOn: "2026-01-01", AmountKopecks: 800},
		{ID: 2, ValuedOn: "2026-01-01", AmountKopecks: 1200},
	}
	summary := ComputeDepreciation(DepreciationInput{
		PurchaseDate: "2026-01-01", PurchasePriceKopecks: &price,
		Valuations: valuations,
	})
	if summary.LatestValuationKopecks == nil || *summary.LatestValuationKopecks != 1200 {
		t.Fatalf("same-day tie should use highest id: %+v", summary)
	}
	if summary.DepreciationKopecks == nil || *summary.DepreciationKopecks != -200 ||
		summary.AnnualizedDepreciationKopecks != nil || summary.TcoWithDepreciationKopecks == nil ||
		*summary.TcoWithDepreciationKopecks != -200 {
		t.Fatalf("appreciation summary = %+v", summary)
	}
}

func TestValuationInputValidation(t *testing.T) {
	t.Parallel()
	valid := ValuationInput{ValuedOn: "2026-01-01", AmountKopecks: 1000}
	if err := valid.Normalize(); err != nil || valid.Source != ValuationManual {
		t.Fatalf("valid valuation = %+v, err = %v", valid, err)
	}
	cases := []struct {
		name  string
		in    ValuationInput
		field string
	}{
		{"bad date", ValuationInput{ValuedOn: "2026-02-30", AmountKopecks: 1}, "valuedOn"},
		{"future", ValuationInput{ValuedOn: "2999-01-01", AmountKopecks: 1}, "valuedOn"},
		{"zero", ValuationInput{ValuedOn: "2026-01-01", AmountKopecks: 0}, "amountKopecks"},
		{"source", ValuationInput{ValuedOn: "2026-01-01", AmountKopecks: 1, Source: "dealer"}, "source"},
		{"note newline", ValuationInput{ValuedOn: "2026-01-01", AmountKopecks: 1, Note: "a\nb"}, "note"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := tc.in.Normalize()
			var validation *ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestAnnuitySchedulePrecision(t *testing.T) {
	t.Parallel()
	fin := FinancingInput{
		Kind: FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-31", ScheduleType: ScheduleAnnuity,
	}
	schedule, err := BuildAmortizationSchedule(fin, nil)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.MonthlyPaymentKopecks != 88849 || schedule.FirstPaymentKopecks != 88849 ||
		schedule.LastPaymentKopecks != 88847 || schedule.TotalInterestKopecks != 66186 ||
		schedule.TotalPaidKopecks != 1066186 || schedule.PayoffMonths != 12 ||
		schedule.PayoffDate != "2026-12-31" || len(schedule.Entries) != 12 {
		t.Fatalf("annuity schedule = %+v", schedule)
	}
	last := schedule.Entries[len(schedule.Entries)-1]
	if last.BalanceKopecks != 0 || last.PrincipalKopecks != 87967 || last.InterestKopecks != 880 ||
		last.Date != "2026-12-31" {
		t.Fatalf("last annuity entry = %+v", last)
	}
	if schedule.Entries[0].Date != "2026-01-31" || schedule.Entries[1].Date != "2026-02-28" {
		t.Fatalf("month-end dates = %q, %q", schedule.Entries[0].Date, schedule.Entries[1].Date)
	}
	var principalSum, paidSum int64
	for _, entry := range schedule.Entries {
		if entry.PaymentKopecks != entry.InterestKopecks+entry.PrincipalKopecks ||
			entry.TotalPaidKopecks != entry.PaymentKopecks+entry.ExtraKopecks ||
			entry.BalanceKopecks < 0 {
			t.Fatalf("inconsistent entry %+v", entry)
		}
		principalSum += entry.PrincipalKopecks
		paidSum += entry.TotalPaidKopecks
	}
	if principalSum != fin.PrincipalKopecks || paidSum != schedule.TotalPaidKopecks {
		t.Fatalf("sums principal=%d paid=%d", principalSum, paidSum)
	}
}

func TestDifferentiatedSchedulePrecision(t *testing.T) {
	t.Parallel()
	fin := FinancingInput{
		Kind: FinancingLease, PrincipalKopecks: 1_200_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: ScheduleDifferentiated,
	}
	schedule, err := BuildAmortizationSchedule(fin, nil)
	if err != nil {
		t.Fatal(err)
	}
	if schedule.MonthlyPaymentKopecks != 0 || schedule.FirstPaymentKopecks != 112_000 ||
		schedule.LastPaymentKopecks != 101_000 || schedule.TotalInterestKopecks != 78_000 ||
		schedule.TotalPaidKopecks != 1_278_000 || schedule.PayoffMonths != 12 {
		t.Fatalf("differentiated schedule = %+v", schedule)
	}
	for i, entry := range schedule.Entries {
		wantPrincipal := int64(100_000)
		wantInterest := int64(12_000 - i*1_000)
		if entry.PrincipalKopecks != wantPrincipal || entry.InterestKopecks != wantInterest ||
			entry.PaymentKopecks != wantPrincipal+wantInterest {
			t.Fatalf("entry %d = %+v", i+1, entry)
		}
	}

	zero := fin
	zero.PrincipalKopecks = 100_000
	zero.AnnualRateBps = 0
	zero.ScheduleType = ScheduleAnnuity
	zeroSchedule, err := BuildAmortizationSchedule(zero, nil)
	if err != nil {
		t.Fatal(err)
	}
	if zeroSchedule.TotalInterestKopecks != 0 || zeroSchedule.TotalPaidKopecks != 100_000 ||
		zeroSchedule.PayoffMonths != 12 || zeroSchedule.MonthlyPaymentKopecks != 8334 ||
		zeroSchedule.LastPaymentKopecks != 8326 {
		t.Fatalf("zero-rate schedule = %+v", zeroSchedule)
	}
}

func TestEarlyPayoffSimulationSavings(t *testing.T) {
	t.Parallel()
	fin := FinancingInput{
		Kind: FinancingLoan, PrincipalKopecks: 1_000_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: ScheduleAnnuity,
	}
	lump, err := SimulateEarlyPayoff(fin, EarlyPayoffSimulationInput{LumpSumKopecks: 300_000})
	if err != nil {
		t.Fatal(err)
	}
	if lump.Baseline.TotalInterestKopecks != 66_186 || lump.Simulated.TotalInterestKopecks != 36_086 ||
		lump.InterestSavedKopecks != 30_100 || lump.TotalPaidSavedKopecks != 30_100 ||
		lump.MonthsReduced != 3 || lump.Simulated.PayoffMonths != 9 {
		t.Fatalf("lump-sum simulation = %+v", lump)
	}
	if lump.Simulated.Entries[0].ExtraKopecks != 300_000 {
		t.Fatalf("lump-sum extra entry = %+v", lump.Simulated.Entries[0])
	}

	recurring, err := SimulateEarlyPayoff(fin, EarlyPayoffSimulationInput{RecurringExtraKopecks: 20_000})
	if err != nil {
		t.Fatal(err)
	}
	if recurring.Simulated.TotalInterestKopecks != 54_312 || recurring.InterestSavedKopecks != 11_874 ||
		recurring.TotalPaidSavedKopecks != 11_874 || recurring.MonthsReduced != 2 ||
		recurring.Simulated.PayoffMonths != 10 || recurring.Simulated.Entries[0].ExtraKopecks != 20_000 {
		t.Fatalf("recurring simulation = %+v", recurring)
	}

	none, err := SimulateEarlyPayoff(fin, EarlyPayoffSimulationInput{})
	if err != nil {
		t.Fatal(err)
	}
	if none.InterestSavedKopecks != 0 || none.TotalPaidSavedKopecks != 0 || none.MonthsReduced != 0 {
		t.Fatalf("zero simulation = %+v", none)
	}
}

func TestHighAprLongTermAnnuityHasNoBalloon(t *testing.T) {
	t.Parallel()
	fin := FinancingInput{
		Kind: FinancingLoan, PrincipalKopecks: 100_000_000, AnnualRateBps: 10_000,
		TermMonths: 240, StartDate: "2026-01-01", ScheduleType: ScheduleAnnuity,
	}
	schedule, err := BuildAmortizationSchedule(fin, nil)
	if err != nil {
		t.Fatal(err)
	}
	if len(schedule.Entries) == 0 || len(schedule.Entries) > fin.TermMonths {
		t.Fatalf("entries = %d", len(schedule.Entries))
	}
	previous := fin.PrincipalKopecks
	var principalSum int64
	for _, entry := range schedule.Entries {
		if entry.PrincipalKopecks <= 0 {
			t.Fatalf("interest-only month %d: %+v", entry.Month, entry)
		}
		if entry.BalanceKopecks >= previous {
			t.Fatalf("balance did not decrease at month %d: %d -> %d", entry.Month, previous, entry.BalanceKopecks)
		}
		if entry.PaymentKopecks != entry.InterestKopecks+entry.PrincipalKopecks ||
			entry.TotalPaidKopecks != entry.PaymentKopecks+entry.ExtraKopecks {
			t.Fatalf("inconsistent entry %+v", entry)
		}
		principalSum += entry.PrincipalKopecks
		previous = entry.BalanceKopecks
	}
	last := schedule.Entries[len(schedule.Entries)-1]
	if previous != 0 || last.BalanceKopecks != 0 || principalSum != fin.PrincipalKopecks ||
		last.PaymentKopecks > schedule.MonthlyPaymentKopecks ||
		schedule.TotalPaidKopecks != fin.PrincipalKopecks+schedule.TotalInterestKopecks {
		t.Fatalf("high-APR schedule has a balloon: last=%+v monthly=%d principalSum=%d totalPaid=%d",
			last, schedule.MonthlyPaymentKopecks, principalSum, schedule.TotalPaidKopecks)
	}
}

func TestFinancingInputValidation(t *testing.T) {
	t.Parallel()
	base := FinancingInput{
		Kind: FinancingLoan, PrincipalKopecks: 100_000, AnnualRateBps: 1200,
		TermMonths: 12, StartDate: "2026-01-01", ScheduleType: ScheduleAnnuity,
	}
	cases := []struct {
		name  string
		edit  func(*FinancingInput)
		field string
	}{
		{"kind", func(in *FinancingInput) { in.Kind = "credit" }, "kind"},
		{"principal", func(in *FinancingInput) { in.PrincipalKopecks = 0 }, "principalKopecks"},
		{"rate", func(in *FinancingInput) { in.AnnualRateBps = 10001 }, "annualRateBps"},
		{"term", func(in *FinancingInput) { in.TermMonths = 601 }, "termMonths"},
		{"future start", func(in *FinancingInput) { in.StartDate = "2999-01-01" }, "startDate"},
		{"schedule", func(in *FinancingInput) { in.ScheduleType = "balloon" }, "scheduleType"},
		{"extra month", func(in *FinancingInput) {
			in.ExtraPayments = []FinancingExtraPayment{{Month: 13, AmountKopecks: 1000}}
		}, "extraPayments[0].month"},
		{"extra amount", func(in *FinancingInput) {
			in.ExtraPayments = []FinancingExtraPayment{{Month: 1, AmountKopecks: 0}}
		}, "extraPayments[0].amountKopecks"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			in := base
			tc.edit(&in)
			err := in.Normalize()
			var validation *ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
	valid := base
	if err := valid.Normalize(); err != nil || valid.ExtraPayments == nil || len(valid.ExtraPayments) != 0 {
		t.Fatalf("valid financing = %+v, err = %v", valid, err)
	}

	for _, tc := range []struct {
		input EarlyPayoffSimulationInput
		field string
	}{
		{EarlyPayoffSimulationInput{LumpSumKopecks: -1}, "lumpSumKopecks"},
		{EarlyPayoffSimulationInput{LumpSumKopecks: 1000, LumpSumMonth: 13}, "lumpSumMonth"},
		{EarlyPayoffSimulationInput{RecurringExtraKopecks: 1000, RecurringStartMonth: -1}, "recurringStartMonth"},
	} {
		_, err := SimulateEarlyPayoff(base, tc.input)
		var validation *ValidationError
		if !errors.As(err, &validation) || validation.Field != tc.field {
			t.Fatalf("simulation error = %v, want field %s", err, tc.field)
		}
	}
}
