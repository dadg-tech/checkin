package domain

import "testing"

func TestFineInputValidationAndDiscount(t *testing.T) {
	t.Parallel()
	valid := FineInput{
		Kind: FineKindFine, UIN: " 123 ", AmountKopecks: 500000,
		DiscountAmountKopecks: new(Kopecks(250000)), DiscountUntil: new("2026-12-10"),
		IssuedOn: "2026-11-20", Notes: "  camera ",
	}
	if err := valid.Normalize(); err != nil {
		t.Fatal(err)
	}
	if valid.UIN != "123" || valid.Notes != "camera" {
		t.Fatalf("normalized = %+v", valid)
	}
	for _, invalid := range []FineInput{
		{Kind: "other", AmountKopecks: 100, IssuedOn: "2026-11-20"},
		{Kind: FineKindFine, AmountKopecks: 0, IssuedOn: "2026-11-20"},
		{Kind: FineKindFine, AmountKopecks: 100, IssuedOn: "2026-02-30"},
		{Kind: FineKindFine, AmountKopecks: 100, DiscountAmountKopecks: new(Kopecks(50)), IssuedOn: "2026-11-20"},
		{Kind: FineKindFine, AmountKopecks: 100, DiscountAmountKopecks: new(Kopecks(150)), DiscountUntil: new("2026-12-10"), IssuedOn: "2026-11-20"},
		{Kind: FineKindFine, AmountKopecks: 100, DiscountAmountKopecks: new(Kopecks(50)), DiscountUntil: new("2026-11-19"), IssuedOn: "2026-11-20"},
	} {
		if err := invalid.Normalize(); err == nil {
			t.Fatalf("expected validation error for %+v", invalid)
		}
	}

	discountAmount := Kopecks(250000)
	until := "2026-12-10"
	eligible := FineDiscountFor(500000, &discountAmount, &until, FineUnpaid, "2026-12-09")
	if !eligible.Eligible || eligible.DaysLeft == nil || *eligible.DaysLeft != 1 || eligible.PayableKopecks != 250000 {
		t.Fatalf("eligible discount = %+v", eligible)
	}
	lastDay := FineDiscountFor(500000, &discountAmount, &until, FineUnpaid, "2026-12-10")
	if !lastDay.Eligible || lastDay.DaysLeft == nil || *lastDay.DaysLeft != 0 || lastDay.PayableKopecks != 250000 {
		t.Fatalf("last day discount = %+v", lastDay)
	}
	expired := FineDiscountFor(500000, &discountAmount, &until, FineUnpaid, "2026-12-11")
	if expired.Eligible || expired.DaysLeft == nil || *expired.DaysLeft != 0 || expired.PayableKopecks != 500000 {
		t.Fatalf("expired discount = %+v", expired)
	}
	for _, status := range []FineStatus{FinePaid, FineDismissed} {
		closed := FineDiscountFor(500000, &discountAmount, &until, status, "2026-12-01")
		if closed.Eligible || closed.PayableKopecks != 500000 {
			t.Fatalf("%s discount = %+v", status, closed)
		}
	}
	noDiscount := FineDiscountFor(500000, nil, nil, FineUnpaid, "2026-12-01")
	if noDiscount.Eligible || noDiscount.DaysLeft != nil || noDiscount.PayableKopecks != 500000 {
		t.Fatalf("no discount = %+v", noDiscount)
	}
}

func TestFineChangesApplyAndRejectPaidStatus(t *testing.T) {
	t.Parallel()
	input := FineInput{Kind: FineKindToll, AmountKopecks: 1000, IssuedOn: "2026-11-20"}
	status := FineUnpaid
	notes := "paid later"
	if err := (FineChanges{Notes: &notes, Status: new(FineDismissed)}).Apply(&input, &status); err != nil {
		t.Fatal(err)
	}
	if input.Notes != "paid later" || status != FineDismissed {
		t.Fatalf("applied = %+v status %s", input, status)
	}
	if err := (FineChanges{Status: new(FinePaid)}).Apply(&input, &status); err == nil {
		t.Fatal("expected paid status to require the pay endpoint")
	}
}

func TestTransportTaxCalculation(t *testing.T) {
	t.Parallel()
	moscow, err := CalculateTransportTax(TransportTaxInput{RegionCode: "moscow", Horsepower: 184})
	if err != nil {
		t.Fatal(err)
	}
	if moscow.RegionCode != "moscow" || moscow.RatePerHpKopecks != 5000 ||
		moscow.EstimatedTaxKopecks != 920000 || moscow.MonthlyTaxKopecks != 76667 ||
		moscow.LuxuryCoeff != 1 || moscow.OwnershipMonths != 12 {
		t.Fatalf("moscow tax = %+v", moscow)
	}
	luxury, err := CalculateTransportTax(TransportTaxInput{
		RegionCode: "msk", Horsepower: 184, LuxuryCoeff: new(3.0), OwnershipMonths: new(6),
	})
	if err != nil {
		t.Fatal(err)
	}
	if luxury.RegionCode != "moscow" || luxury.EstimatedTaxKopecks != 1380000 || luxury.MonthlyTaxKopecks != 115000 {
		t.Fatalf("luxury half-year tax = %+v", luxury)
	}
	zeroMonths, err := CalculateTransportTax(TransportTaxInput{
		RegionCode: "moscow", Horsepower: 184, OwnershipMonths: new(0),
	})
	if err != nil || zeroMonths.EstimatedTaxKopecks != 0 || zeroMonths.OwnershipMonths != 0 {
		t.Fatalf("explicit zero months = %+v, %v", zeroMonths, err)
	}
	kazan, err := CalculateTransportTax(TransportTaxInput{RegionCode: "kazan", Horsepower: 249})
	if err != nil || kazan.RatePerHpKopecks != 7500 || kazan.EstimatedTaxKopecks != 1867500 {
		t.Fatalf("kazan tax = %+v, %v", kazan, err)
	}
	fallback, err := CalculateTransportTax(TransportTaxInput{
		RegionCode: "unknown", Horsepower: 100, LuxuryCoeff: new(1.0), OwnershipMonths: new(12),
	})
	if err != nil || fallback.RegionCode != RFTransportTaxCode || fallback.EstimatedTaxKopecks != 25000 {
		t.Fatalf("fallback tax = %+v, %v", fallback, err)
	}
	for _, invalid := range []TransportTaxInput{
		{RegionCode: "moscow", Horsepower: 29},
		{RegionCode: "moscow", Horsepower: 1501},
		{RegionCode: "moscow", Horsepower: 100, LuxuryCoeff: new(0.0)},
		{RegionCode: "moscow", Horsepower: 100, LuxuryCoeff: new(0.5)},
		{RegionCode: "moscow", Horsepower: 100, LuxuryCoeff: new(5.0)},
		{RegionCode: "moscow", Horsepower: 100, LuxuryCoeff: new(-1.0)},
		{RegionCode: "moscow", Horsepower: 100, OwnershipMonths: new(-1)},
		{RegionCode: "moscow", Horsepower: 100, OwnershipMonths: new(13)},
	} {
		if _, err := CalculateTransportTax(invalid); err == nil {
			t.Fatalf("expected validation error for %+v", invalid)
		}
	}
	regions := TransportTaxRegions()
	if len(regions) != 21 || regions[0].Code != "vladivostok" || regions[len(regions)-1].Code != RFTransportTaxCode {
		t.Fatalf("regions = %d first=%+v last=%+v", len(regions), regions[0], regions[len(regions)-1])
	}

	profile, err := CalculateTaxProfile(TaxProfileInput{RegionCode: "moscow", Horsepower: 184})
	if err != nil || profile.KBMClass != DefaultKBMClass || profile.KBMMultiplier != 1.17 ||
		profile.LuxuryCoeff != 1 || profile.OwnershipMonths != 12 {
		t.Fatalf("default profile = %+v, %v", profile, err)
	}
	mClassProfile, err := CalculateTaxProfile(TaxProfileInput{
		RegionCode: "moscow", Horsepower: 184, KBMClass: new(KBMClassM), OwnershipMonths: new(0),
	})
	if err != nil || mClassProfile.KBMClass != KBMClassM || mClassProfile.KBMMultiplier != 3.92 ||
		mClassProfile.OwnershipMonths != 0 || mClassProfile.EstimatedTaxKopecks != 0 {
		t.Fatalf("M class profile = %+v, %v", mClassProfile, err)
	}
	if _, err := CalculateTaxProfile(TaxProfileInput{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: new(1.5),
	}); err == nil {
		t.Fatal("expected strict luxury coefficient validation")
	}
}

func TestKBMHelpers(t *testing.T) {
	t.Parallel()
	cases := map[int]float64{
		KBMClassM: 3.92, 0: 2.94, 1: 2.25, 2: 1.76, 3: 1.17, 4: 1.00, 5: 0.91,
		6: 0.83, 7: 0.78, 8: 0.74, 9: 0.68, 10: 0.63, 11: 0.57, 12: 0.52, 13: 0.46,
	}
	for class, want := range cases {
		got, ok := KBMForClass(class)
		if !ok || got != want {
			t.Fatalf("class %d = %v, %v", class, got, ok)
		}
	}
	for _, invalid := range []int{-2, 14} {
		if _, ok := KBMForClass(invalid); ok {
			t.Fatalf("class %d should be invalid", invalid)
		}
	}
	premium, err := ApplyKBMToPremium(100000, 13)
	if err != nil || premium != 46000 {
		t.Fatalf("class 13 premium = %d, %v", premium, err)
	}
	premium, err = ApplyKBMToPremium(100000, KBMClassM)
	if err != nil || premium != 392000 {
		t.Fatalf("M class premium = %d, %v", premium, err)
	}
	premium, err = ApplyKBMToPremium(100000, 0)
	if err != nil || premium != 294000 {
		t.Fatalf("class 0 premium = %d, %v", premium, err)
	}
	premium, err = ApplyKBMToPremium(100000, 3)
	if err != nil || premium != 117000 {
		t.Fatalf("class 3 premium = %d, %v", premium, err)
	}
	if _, err := ApplyKBMToPremium(0, 3); err == nil {
		t.Fatal("zero base premium should fail")
	}
}

func TestEstimatedTaxObligationsAndForecast(t *testing.T) {
	t.Parallel()
	profile := TaxProfile{EstimatedTaxKopecks: 920000}
	today := "2027-11-15"
	if got := NextTaxDeadlineDate(today); got != "2027-12-01" || TaxYearForDeadline(got) != 2026 {
		t.Fatalf("deadline = %s year %d", got, TaxYearForDeadline(got))
	}
	if got := NextTaxDeadlineDate("2027-12-02"); got != "2028-12-01" {
		t.Fatalf("after deadline = %s", got)
	}
	obligations := BuildEstimatedObligations(today, &profile, nil, nil)
	if len(obligations) != 1 || obligations[0].Date != "2027-12-01" ||
		obligations[0].AmountKopecks != 920000 || obligations[0].Source != "estimated" ||
		obligations[0].Reason != "estimated" || obligations[0].Title != "Транспортный налог за 2026 год (оценка)" {
		t.Fatalf("obligations = %+v", obligations)
	}
	if got := BuildEstimatedObligations(today, &profile, []MaintenanceItem{{
		Title: "Транспортный налог", DueDate: new("2027-12-01"),
	}}, nil); len(got) != 0 {
		t.Fatalf("manual maintenance should suppress estimate: %+v", got)
	}
	if got := BuildEstimatedObligations(today, &profile, nil, []ExpenseTemplate{{
		Name: "Транспортный налог", RecurrenceKind: "yearly", NextDueDate: new("2027-12-01"),
	}}); len(got) != 0 {
		t.Fatalf("manual template should suppress estimate: %+v", got)
	}
	if got := BuildEstimatedObligations(today, nil, nil, nil); len(got) != 0 {
		t.Fatalf("missing profile produced %+v", got)
	}

	plan := BuildForecast(nil, MileageForecast{}, today, obligations...)
	if len(plan.Entries) != 1 || plan.Entries[0].Source != "estimated" || plan.Entries[0].Reason != "estimated" ||
		plan.Entries[0].AmountKopecks == nil || *plan.Entries[0].AmountKopecks != 920000 ||
		plan.TotalKopecks.String() != "920000" || plan.MonthlyReserveKopecks.String() != "306667" {
		t.Fatalf("3m forecast = %+v", plan)
	}
	outside := BuildForecast(nil, MileageForecast{}, "2027-06-01", obligations...)
	if len(outside.Entries) != 0 || outside.TotalKopecks.Sign() != 0 {
		t.Fatalf("outside horizon = %+v", outside)
	}
	year := BuildForecastMonths(nil, MileageForecast{}, "2027-01-15", 12, obligations...)
	if len(year.Entries) != 1 || year.Entries[0].Date != "2027-12-01" {
		t.Fatalf("12m forecast = %+v", year)
	}
}

func TestForecastExposesAnnualEstimatedObligations(t *testing.T) {
	t.Parallel()
	profile := &TaxProfile{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: 1, OwnershipMonths: 12,
		EstimatedTaxKopecks: 920000, UpdatedAt: "2026-12-28T12:00:00Z",
	}
	obligations := BuildEstimatedObligations("2027-01-01", profile, nil, nil)
	if len(obligations) != 1 || obligations[0].Date != "2027-12-01" {
		t.Fatalf("obligations = %+v", obligations)
	}
	three := BuildForecast(nil, MileageForecast{}, "2027-01-01", obligations...)
	if len(three.Entries) != 0 || three.TotalKopecks.Sign() != 0 {
		t.Fatalf("3m forecast included annual obligation = %+v", three)
	}
	if len(three.EstimatedObligations) != 1 || three.EstimatedObligations[0].Date != "2027-12-01" ||
		three.EstimatedObligations[0].AmountKopecks != 920000 {
		t.Fatalf("3m forecast annual obligations = %+v", three.EstimatedObligations)
	}
	year := BuildForecastMonths(nil, MileageForecast{}, "2027-01-01", 12, obligations...)
	if len(year.Entries) != 1 || year.Entries[0].Date != "2027-12-01" || year.TotalKopecks.String() != "920000" ||
		len(year.EstimatedObligations) != 1 {
		t.Fatalf("12m forecast = %+v", year)
	}
}

func TestPartialOwnershipBindsToAssessedYear(t *testing.T) {
	t.Parallel()
	profile := &TaxProfile{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: 1, OwnershipMonths: 6,
		EstimatedTaxKopecks: 460000, UpdatedAt: "2026-12-28T12:00:00Z",
	}
	current := BuildEstimatedObligations("2027-11-15", profile, nil, nil)
	if len(current) != 1 || current[0].Date != "2027-12-01" || current[0].AmountKopecks != 460000 ||
		current[0].Title != "Транспортный налог за 2026 год (оценка)" {
		t.Fatalf("current assessed year = %+v", current)
	}
	subsequent := BuildEstimatedObligations("2028-01-15", profile, nil, nil)
	if len(subsequent) != 1 || subsequent[0].Date != "2028-12-01" || subsequent[0].AmountKopecks != 920000 ||
		subsequent[0].Title != "Транспортный налог за 2027 год (оценка)" {
		t.Fatalf("subsequent year = %+v", subsequent)
	}
	zeroCurrent := &TaxProfile{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: 1, OwnershipMonths: 0,
		EstimatedTaxKopecks: 0, UpdatedAt: "2026-12-28T12:00:00Z",
	}
	if got := BuildEstimatedObligations("2027-11-15", zeroCurrent, nil, nil); len(got) != 0 {
		t.Fatalf("zero-month assessed year = %+v", got)
	}
	later := BuildEstimatedObligations("2028-01-15", zeroCurrent, nil, nil)
	if len(later) != 1 || later[0].AmountKopecks != 920000 {
		t.Fatalf("zero-month subsequent year = %+v", later)
	}
}

func TestMonthlyPlanIncludesEstimatedObligation(t *testing.T) {
	t.Parallel()
	obligations := []EstimatedObligation{{
		Kind: EstimatedTransportTaxKind, Title: "Транспортный налог за 2026 год (оценка)",
		Date: "2027-12-01", AmountKopecks: 920000, Source: "estimated", Reason: "estimated",
	}}
	plan := BuildMonthlyPlan("2027-11-15", nil, nil, Tires{}, obligations...)
	if len(plan.Items) != 1 || !plan.Items[0].Estimated || plan.Items[0].TargetType != EstimatedTransportTaxKind ||
		plan.Items[0].Date != "2027-12-01" || plan.KnownKopecks.String() != "920000" || plan.UnknownCount != 0 {
		t.Fatalf("plan = %+v", plan)
	}
	outside := BuildMonthlyPlan("2027-06-01", nil, nil, Tires{}, obligations...)
	if len(outside.Items) != 0 {
		t.Fatalf("obligation outside monthly horizon = %+v", outside.Items)
	}
}

func TestMonthlyPlanTaxSuppressionOnlyForIncludedPayment(t *testing.T) {
	t.Parallel()
	today := "2027-11-15"
	deadline := "2027-12-01"
	profile := &TaxProfile{
		RegionCode: "moscow", Horsepower: 184, LuxuryCoeff: 1, OwnershipMonths: 12,
		EstimatedTaxKopecks: 920000, UpdatedAt: "2026-12-28T12:00:00Z",
	}
	document := MaintenanceItem{
		ID: 1, Kind: MaintenanceDocument, Title: "Транспортный налог",
		DueDate: new(deadline), EstimatedDueDate: new(deadline),
	}
	if got := BuildEstimatedObligations(today, profile, []MaintenanceItem{document}, nil); len(got) != 0 {
		t.Fatalf("forecast should still suppress for dated tax document: %+v", got)
	}
	monthly := BuildMonthlyPlanObligations(today, profile, []MaintenanceItem{document})
	if len(monthly) != 1 || monthly[0].AmountKopecks != 920000 {
		t.Fatalf("monthly plan omitted document and must keep estimate: %+v", monthly)
	}
	plan := BuildMonthlyPlan(today, []MaintenanceItem{document}, nil, Tires{}, monthly...)
	if len(plan.Items) != 1 || !plan.Items[0].Estimated || plan.Items[0].TargetType != EstimatedTransportTaxKind {
		t.Fatalf("monthly plan with document = %+v", plan.Items)
	}

	service := MaintenanceItem{
		ID: 2, Kind: MaintenanceService, Title: "Транспортный налог",
		DueDate: new(deadline), EstimatedDueDate: new(deadline),
	}
	if got := BuildMonthlyPlanObligations(today, profile, []MaintenanceItem{service}); len(got) != 0 {
		t.Fatalf("monthly plan includes scheduled tax payment and must suppress estimate: %+v", got)
	}
	plan = BuildMonthlyPlan(today, []MaintenanceItem{service}, nil, Tires{})
	if len(plan.Items) != 1 || plan.Items[0].Estimated || plan.Items[0].TargetType != "maintenance" {
		t.Fatalf("monthly plan with service tax payment = %+v", plan.Items)
	}
}
