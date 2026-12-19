package domain

import (
	"testing"
)

func TestMonthlyPlanUsesEstimateInsuranceAndTires(t *testing.T) {
	t.Parallel()
	const today = "2027-03-01"
	price := Kopecks(850000)
	premium := Kopecks(1240000)
	later := Kopecks(50000)
	items := []MaintenanceItem{
		{Kind: MaintenanceService, Title: "Масло", EstimatedDueDate: new("2027-03-07"), ExpectedAmountKopecks: &price},
		{Kind: MaintenanceService, Title: "Фильтр", EstimatedDueDate: new("2027-04-06"), LastAmountKopecks: &later},
		{Kind: MaintenanceService, Title: "Свечи", DueDate: new("2027-03-10"), ExpectedAmountKopecks: &price},
		{Kind: MaintenanceDocument, Title: "Доверенность", EstimatedDueDate: new("2027-03-08"), ExpectedAmountKopecks: &price},
		{Kind: MaintenanceService, Title: "  ", EstimatedDueDate: new("2027-03-08")},
	}
	policies := []InsurancePolicy{
		{InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Альфа", EndDate: "2027-03-18", PremiumKopecks: &premium}},
		{InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceKASKO, Company: "Ингос", EndDate: "2027-05-01", PremiumKopecks: &premium}},
		{InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOther, Company: "Прочее", EndDate: "2027-03-10", PremiumKopecks: &premium}},
		{InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Без цены", EndDate: "2027-03-20"}},
	}
	tires := Tires{Sets: []TireSet{
		{Season: SummerTires, TireSetDetails: TireSetDetails{Model: "Pilot"}},
		{Season: WinterTires},
	}}

	plan := BuildMonthlyPlan(today, items, policies, tires)
	if plan.UnknownCount != 2 || plan.KnownKopecks.String() != "2090000" || len(plan.Items) != 4 {
		t.Fatalf("plan = %+v known %s", plan.Items, plan.KnownKopecks)
	}
	want := []MonthlyPlanItem{
		{Date: "2027-03-07", Title: "Масло", Amount: &price},
		{Date: "2027-03-15", End: "2027-04-20", Title: "Переобувка на летние"},
		{Date: "2027-03-18", Title: "ОСАГО · Альфа", Amount: &premium},
		{Date: "2027-03-20", Title: "ОСАГО · Без цены"},
	}
	for i, item := range want {
		got := plan.Items[i]
		if got.Date != item.Date || got.End != item.End || got.Title != item.Title || !sameKopecks(got.Amount, item.Amount) {
			t.Fatalf("item %d = %+v, want %+v", i, got, item)
		}
	}
}

func TestMonthlyPlanOmitsEmptyTiresAndInstalledSeason(t *testing.T) {
	t.Parallel()
	empty := BuildMonthlyPlan("2027-03-01", nil, nil, Tires{Sets: []TireSet{{Season: SummerTires}, {Season: WinterTires}}})
	if len(empty.Items) != 0 || empty.KnownKopecks.Sign() != 0 {
		t.Fatalf("empty sets produced %+v", empty.Items)
	}
	installed := BuildMonthlyPlan("2027-04-10", nil, nil, Tires{
		Sets:        []TireSet{{Season: SummerTires, TireSetDetails: TireSetDetails{Size: "225/45 R17"}}},
		Changeovers: []TireChangeover{{ID: 1, TireChangeoverInput: TireChangeoverInput{Season: SummerTires, Date: "2026-04-01", OdometerKm: 1000}}},
	})
	if len(installed.Items) != 0 {
		t.Fatalf("already on summer tires: %+v", installed.Items)
	}
	open := BuildMonthlyPlan("2027-04-10", nil, nil, Tires{
		Changeovers: []TireChangeover{
			{ID: 1, TireChangeoverInput: TireChangeoverInput{Season: SummerTires, Date: "2026-04-01", OdometerKm: 1000}},
			{ID: 2, TireChangeoverInput: TireChangeoverInput{Season: WinterTires, Date: "2026-11-01", OdometerKm: 2000}},
		},
	})
	if len(open.Items) != 1 || open.Items[0].Title != "Переобувка на летние" || open.Items[0].Date != "2027-03-15" {
		t.Fatalf("spring window = %+v", open.Items)
	}
	autumn := BuildMonthlyPlan("2027-10-01", nil, nil, Tires{
		Sets: []TireSet{{Season: WinterTires, TireSetDetails: TireSetDetails{StorageLocation: "Балкон"}}},
	})
	if len(autumn.Items) != 1 || autumn.Items[0].End != "2027-11-15" || autumn.Items[0].Title != "Переобувка на зимние" {
		t.Fatalf("autumn window = %+v", autumn.Items)
	}
	if got := BuildMonthlyPlan("not-a-date", nil, nil, Tires{}); len(got.Items) != 0 || got.KnownKopecks == nil {
		t.Fatalf("invalid today = %+v", got)
	}
}

func TestMonthlyPlanKeepsHistoryCostAndSkipsZero(t *testing.T) {
	t.Parallel()
	last := Kopecks(320000)
	zero := Kopecks(0)
	plan := BuildMonthlyPlan("2027-01-01", []MaintenanceItem{{
		Kind: MaintenanceService, Title: "Колодки", EstimatedDueDate: new("2027-02-05"),
		ExpectedAmountKopecks: &zero, LastAmountKopecks: &last,
	}}, nil, Tires{})
	if len(plan.Items) != 1 || plan.UnknownCount != 0 || !sameKopecks(plan.Items[0].Amount, &last) {
		t.Fatalf("history cost = %+v unknown %d", plan.Items, plan.UnknownCount)
	}
	outside := BuildMonthlyPlan("2027-01-01", []MaintenanceItem{{
		Kind: MaintenanceService, Title: "ГРМ", EstimatedDueDate: new("2027-02-06"), LastAmountKopecks: &last,
	}}, nil, Tires{})
	if len(outside.Items) != 0 {
		t.Fatalf("day 36 leaked: %+v", outside.Items)
	}
}

func sameKopecks(a, b *Kopecks) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}
