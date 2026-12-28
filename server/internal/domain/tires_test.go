package domain

import (
	"errors"
	"testing"
)

func TestAccrueTireMileageMonotonic(t *testing.T) {
	t.Parallel()
	tracked, last, gained := AccrueTireMileage(0, nil, 10000)
	if gained != 0 || tracked != 0 || last == nil || *last != 10000 {
		t.Fatalf("seed = %d %v %d", tracked, last, gained)
	}
	tracked, last, gained = AccrueTireMileage(tracked, last, 13500)
	if gained != 3500 || tracked != 3500 || last == nil || *last != 13500 {
		t.Fatalf("forward = %d %v %d", tracked, last, gained)
	}
	beforeLast := *last
	tracked, last, gained = AccrueTireMileage(tracked, last, 12000)
	if gained != 0 || tracked != 3500 || last == nil || *last != beforeLast {
		t.Fatalf("rollback changed state = %d %v %d", tracked, last, gained)
	}
	tracked, last, gained = AccrueTireMileage(tracked, last, 13500)
	if gained != 0 || tracked != 3500 {
		t.Fatalf("duplicate reading = %d %v %d", tracked, last, gained)
	}
	tracked, last, gained = AccrueTireMileage(tracked, last, 20000)
	if gained != 6500 || tracked != 10000 || *last != 20000 {
		t.Fatalf("second forward = %d %v %d", tracked, last, gained)
	}
	if tracked, _, _ := AccrueTireMileage(-50, new(int64(100)), 200); tracked != 100 {
		t.Fatalf("negative tracked = %d", tracked)
	}
}

func TestTireTreadWarningThresholds(t *testing.T) {
	t.Parallel()
	log := TireTreadLog{FLMmTenths: 45, FRMmTenths: 30, RLMmTenths: 60, RRMmTenths: 55}
	if got := TireTreadMin(log); got != 30 {
		t.Fatalf("min = %d", got)
	}
	if !TireTreadWarning(SummerTires, 29) || TireTreadWarning(SummerTires, 30) {
		t.Fatal("summer threshold must be below 30 tenths")
	}
	if !TireTreadWarning(WinterTires, 39) || TireTreadWarning(WinterTires, 40) {
		t.Fatal("winter threshold must be below 40 tenths")
	}
}

func TestTireRotationDue(t *testing.T) {
	t.Parallel()
	if status := TireRotationDue(nil, nil, 0); status.Due || status.IntervalKm != 10000 || status.KmRemaining != 10000 {
		t.Fatalf("fresh set rotation = %+v", status)
	}
	if status := TireRotationDue(nil, nil, 15000); !status.Due || status.KmSinceRotation != 15000 {
		t.Fatalf("never-rotated set = %+v", status)
	}
	last := int64(20000)
	if status := TireRotationDue(nil, &last, 25000); status.Due || status.KmSinceRotation != 5000 || status.KmRemaining != 5000 {
		t.Fatalf("partial rotation = %+v", status)
	}
	if status := TireRotationDue(nil, &last, 30000); !status.Due || status.KmSinceRotation != 10000 || status.KmRemaining != 0 {
		t.Fatalf("due rotation = %+v", status)
	}
	if status := TireRotationDue(nil, &last, 18000); status.Due || status.KmSinceRotation != 0 || status.KmRemaining != 10000 {
		t.Fatalf("rollback rotation = %+v", status)
	}
	interval := int64(5000)
	if status := TireRotationDue(&interval, &last, 25000); !status.Due || status.IntervalKm != 5000 {
		t.Fatalf("custom interval = %+v", status)
	}
	zeroInterval := int64(0)
	if status := TireRotationDue(&zeroInterval, &last, 90000); status.Due {
		t.Fatalf("zero interval = %+v", status)
	}
}

func TestTireTreadLogInputRequiresAllWheels(t *testing.T) {
	t.Parallel()
	ptr := func(v int) *int { return &v }
	valid := TireTreadLogInput{
		Season: SummerTires, MeasuredOn: "2026-05-01",
		FLMmTenths: ptr(0), FRMmTenths: ptr(30), RLMmTenths: ptr(40), RRMmTenths: ptr(50),
		OdometerKm: 1000,
	}
	if err := valid.Normalize(); err != nil {
		t.Fatalf("explicit zero must be accepted: %v", err)
	}
	missing := valid
	missing.FRMmTenths = nil
	var validation *ValidationError
	if err := missing.Normalize(); !errors.As(err, &validation) || validation.Field != "frMmTenths" {
		t.Fatalf("missing wheel error = %v", err)
	}
	negative := valid
	negative.RLMmTenths = ptr(-1)
	if err := negative.Normalize(); !errors.As(err, &validation) || validation.Field != "rlMmTenths" {
		t.Fatalf("negative wheel error = %v", err)
	}
}

func TestEvaluateTireWeatherChangeover(t *testing.T) {
	t.Parallel()
	p := func(v float64) *float64 { return &v }
	dates := []string{"2026-10-01", "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-05", "2026-10-06"}
	cold := []*float64{p(3), p(4), p(6.9), p(0), p(-2), p(10)}
	status := EvaluateTireWeatherChangeover(SummerTires, "2026-10-01", dates, cold)
	if !status.ChangeRecommended || status.TargetSeason != WinterTires || status.ConsecutiveDays != 5 {
		t.Fatalf("summer cold = %+v", status)
	}
	short := EvaluateTireWeatherChangeover(SummerTires, "2026-10-02", dates, cold)
	if short.ChangeRecommended || short.ConsecutiveDays != 4 {
		t.Fatalf("short cold = %+v", short)
	}
	warm := EvaluateTireWeatherChangeover(SummerTires, "2026-10-01", dates, []*float64{p(8), p(9), p(7.1), p(12), p(20), p(15)})
	if warm.ChangeRecommended {
		t.Fatalf("warm on summer = %+v", warm)
	}
	winterWarm := EvaluateTireWeatherChangeover(WinterTires, "2026-04-01", []string{"2026-04-01", "2026-04-02", "2026-04-03", "2026-04-04", "2026-04-05"}, []*float64{p(7.1), p(8), p(7.2), p(10), p(12)})
	if !winterWarm.ChangeRecommended || winterWarm.TargetSeason != SummerTires {
		t.Fatalf("winter warm = %+v", winterWarm)
	}
	equal := EvaluateTireWeatherChangeover(SummerTires, "2026-10-01", dates, []*float64{p(7), p(7), p(7), p(7), p(7), p(7)})
	if equal.ChangeRecommended {
		t.Fatalf("threshold equality should not trigger: %+v", equal)
	}
	missing := EvaluateTireWeatherChangeover(SummerTires, "2026-10-01", dates, []*float64{p(3), p(3), nil, p(3), p(3), p(3)})
	if missing.ChangeRecommended || missing.ConsecutiveDays != 3 {
		t.Fatalf("missing day reset = %+v", missing)
	}
	gapDates := []string{"2026-10-01", "2026-10-02", "2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07"}
	gap := EvaluateTireWeatherChangeover(SummerTires, "2026-10-01", gapDates, cold)
	if gap.ChangeRecommended || gap.ConsecutiveDays != 3 {
		t.Fatalf("date gap reset = %+v", gap)
	}
	past := EvaluateTireWeatherChangeover(SummerTires, "2026-10-03", dates, cold)
	if past.ChangeRecommended || past.ConsecutiveDays != 3 {
		t.Fatalf("past dates must be ignored = %+v", past)
	}
}
