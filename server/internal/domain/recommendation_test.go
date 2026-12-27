package domain

import (
	"strings"
	"testing"
)

func TestBuildRecommendationsExplainsEachKind(t *testing.T) {
	t.Parallel()
	today := "2027-03-01"
	updated := "2027-01-15"
	dueOverdue, dueSoon := "2027-02-20", "2027-03-10"
	daysOverdue, daysSoon := int64(-9), int64(9)
	kmRemaining := int64(500)
	overdueKm := int64(9000)
	expected := Kopecks(850000)
	premium := Kopecks(1240000)
	endSoon, endUrgent := "2027-03-18", "2027-03-03"
	warrantyEnd := "2027-03-10"
	endKm := int64(10000)
	warrantyRemaining := int64(1000)
	car := Car{ID: 7, OdometerKm: 9000, OdometerUpdatedAt: &updated}
	items := []MaintenanceItem{
		{ID: 1, Title: "Масло", Status: MaintenanceOverdue, DueDate: &dueOverdue, DaysRemaining: &daysOverdue, DueOdometerKm: &overdueKm, KmRemaining: &kmRemaining, ExpectedAmountKopecks: &expected, UpdatedAt: "2027-02-01"},
		{ID: 2, Title: "Фильтр", Status: MaintenanceDueSoon, DueDate: &dueSoon, DaysRemaining: &daysSoon, UpdatedAt: "2027-02-02"},
		{ID: 3, Title: "Ок", Status: MaintenanceOK, UpdatedAt: "2027-02-03"},
	}
	policies := []InsurancePolicy{
		{ID: 10, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Альфа", PolicyNumber: "AAA", EndDate: endSoon, PremiumKopecks: &premium}},
		{ID: 11, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceKASKO, Company: "Ингос", PolicyNumber: "BBB", EndDate: endUrgent}},
		{ID: 12, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Далёкий", EndDate: "2027-05-01"}},
	}
	warranties := []Warranty{
		{ID: "w-1", WarrantyInput: WarrantyInput{Title: "Турбина", StartDate: "2026-03-10", Months: 12, StartKm: new(int64(1000)), DistanceKm: new(int64(9000))}, EndDate: warrantyEnd, EndKm: &endKm, Expired: false},
	}
	tires := Tires{Sets: []TireSet{{Season: SummerTires, TireSetDetails: TireSetDetails{Model: "Pilot"}}}}
	seasonal := BuildSeasonalTirePlan(today, tires)
	got := BuildRecommendations(RecommendationInput{
		Today: today, Car: car, Items: items, Policies: policies, Warranties: warranties, Seasonal: seasonal,
	})
	if len(got) != 7 {
		t.Fatalf("recommendations = %#v", got)
	}
	byKey := make(map[RecommendationKind]Recommendation, len(got))
	for _, rec := range got {
		byKey[rec.Kind] = rec
		if len(RecommendationToken(rec.Key)) != 16 {
			t.Fatalf("token length for %q", rec.Key)
		}
	}
	if got[0].Kind != RecommendationOverdue || got[0].Severity != RecommendationUrgent {
		t.Fatalf("first recommendation should be urgent overdue: %+v", got[0])
	}
	if rec := byKey[RecommendationOverdue]; rec.TargetType != "maintenance" || rec.TargetID != 1 ||
		rec.AmountKopecks == nil || *rec.AmountKopecks != expected {
		t.Fatalf("overdue = %+v", rec)
	}
	if reason := RecommendationReasonRU(byKey[RecommendationOverdue]); !strings.Contains(reason, "просрочено на 9 дн.") || !strings.Contains(reason, "осталось 500 км") {
		t.Fatalf("overdue reason = %q", reason)
	}
	if reason := RecommendationReasonRU(byKey[RecommendationUpcoming]); !strings.Contains(reason, "через 9 дн.") {
		t.Fatalf("upcoming reason = %q", reason)
	}
	if rec := byKey[RecommendationStaleMileage]; rec.DaysSinceOdometer == nil || *rec.DaysSinceOdometer != 45 ||
		!strings.Contains(RecommendationReasonRU(rec), "Пробег не обновлялся") {
		t.Fatalf("stale mileage = %+v reason %q", rec, RecommendationReasonRU(rec))
	}
	if rec := byKey[RecommendationSeasonal]; rec.Season != SummerTires || rec.WindowStart == nil || rec.WindowEnd == nil ||
		!strings.Contains(RecommendationReasonRU(rec), "Окно переобувки") {
		t.Fatalf("seasonal = %+v", rec)
	}
	if rec := byKey[RecommendationInsurance]; rec.PolicyKind != InsuranceOSAGO || rec.TargetID != 10 {
		t.Fatalf("insurance = %+v", rec)
	}
	if reason := RecommendationReasonRU(byKey[RecommendationInsurance]); !strings.Contains(reason, "заканчивается") || !strings.Contains(reason, "через 17 дн.") {
		t.Fatalf("insurance reason = %q", reason)
	}
	urgent := false
	for _, rec := range got {
		if rec.Key == "insurance:11:2027-03-03" && rec.Severity == RecommendationUrgent {
			urgent = true
		}
	}
	if !urgent {
		t.Fatalf("soon-ending policy should be urgent: %+v", got)
	}
	if rec := byKey[RecommendationWarranty]; rec.TargetType != "warranty" || rec.TargetKey != "w-1" ||
		rec.KmRemaining == nil || *rec.KmRemaining != warrantyRemaining {
		t.Fatalf("warranty = %+v", rec)
	}
	if reason := RecommendationReasonRU(byKey[RecommendationWarranty]); !strings.Contains(reason, "Гарантия до") || !strings.Contains(reason, "осталось") {
		t.Fatalf("warranty reason = %q", reason)
	}
	if got := BuildRecommendations(RecommendationInput{Today: ""}); len(got) != 0 {
		t.Fatalf("empty today = %+v", got)
	}
}
