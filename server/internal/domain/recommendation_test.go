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

func TestFillUpRhythmRecommendation(t *testing.T) {
	t.Parallel()
	dates := []string{"2026-11-01", "2026-11-08", "2026-11-15", "2026-11-22", "2026-11-29", "2026-12-06"}
	records := make([]OdometerRecord, 0, len(dates))
	for i, date := range dates {
		records = append(records, OdometerRecord{Date: date, OdometerKm: int64(10000 + i*500)})
	}
	rec, ok := FillUpRhythm(records, "2026-12-17")
	if !ok || rec.Kind != RecommendationFillRhythm || rec.Severity != RecommendationNotice ||
		rec.DaysSinceOdometer == nil || *rec.DaysSinceOdometer != 11 ||
		rec.MedianIntervalDays == nil || *rec.MedianIntervalDays != 7 ||
		!strings.Contains(RecommendationReasonRU(rec), "11 дн.") ||
		!strings.Contains(RecommendationReasonRU(rec), "7 дн.") {
		t.Fatalf("rhythm recommendation = %+v, ok=%t, reason=%q", rec, ok, RecommendationReasonRU(rec))
	}
	if _, ok := FillUpRhythm(records, "2026-12-15"); ok {
		t.Fatal("elapsed 9 days must stay within 1.4x of a 7-day median")
	}
	if _, ok := FillUpRhythm(records, "2026-12-09"); ok {
		t.Fatal("elapsed 3 days must respect the 4-day minimum guard")
	}
	if _, ok := FillUpRhythm(records[:5], "2026-12-17"); ok {
		t.Fatal("five records are below the minimum sample")
	}
	if _, ok := FillUpRhythm(records, "2027-03-20"); ok {
		t.Fatal("elapsed 104 days must respect the maximum guard")
	}

	recent := "2026-12-06"
	built := BuildRecommendations(RecommendationInput{
		Today: "2026-12-17", Car: Car{ID: 7, OdometerKm: 12500, OdometerUpdatedAt: &recent},
		OdometerRecords: records,
	})
	if len(built) != 1 || built[0].Kind != RecommendationFillRhythm || built[0].CarID != 7 {
		t.Fatalf("built rhythm = %+v", built)
	}
	old := "2026-11-01"
	withStale := BuildRecommendations(RecommendationInput{
		Today: "2026-12-17", Car: Car{ID: 7, OdometerKm: 12500, OdometerUpdatedAt: &old},
		OdometerRecords: records,
	})
	kinds := map[RecommendationKind]int{}
	for _, rec := range withStale {
		kinds[rec.Kind]++
	}
	if kinds[RecommendationStaleMileage] != 1 || kinds[RecommendationFillRhythm] != 1 {
		t.Fatalf("stale + rhythm recommendations = %+v", withStale)
	}
}

func TestFillUpRhythmExactBoundary(t *testing.T) {
	t.Parallel()
	const today = "2026-12-28"
	makeRecords := func(elapsed int64) []OdometerRecord {
		last := AddCalendarDays(today, -elapsed)
		records := make([]OdometerRecord, 0, 6)
		for i := int64(5); i >= 0; i-- {
			records = append(records, OdometerRecord{Date: AddCalendarDays(last, -i*45), OdometerKm: 10000 + i*500})
		}
		return records
	}
	if _, ok := FillUpRhythm(makeRecords(63), today); ok {
		t.Fatal("elapsed exactly 1.4x of a 45-day median must not trigger")
	}
	if rec, ok := FillUpRhythm(makeRecords(64), today); !ok || rec.MedianIntervalDays == nil || *rec.MedianIntervalDays != 45 {
		t.Fatalf("elapsed one day past the 45-day median boundary = %+v, ok=%t", rec, ok)
	}
}
