package domain

import "testing"

func TestWarrantyCalendarAndMileageBoundaries(t *testing.T) {
	t.Parallel()
	w := Warranty{WarrantyInput: WarrantyInput{
		StartDate: "2026-08-31", Months: 6, StartKm: new(int64(42000)), DistanceKm: new(int64(10000)),
	}}
	for _, tc := range []struct {
		today         string
		km            int64
		soon, expired bool
	}{
		{"2027-02-13", 51999, false, false},
		{"2027-02-14", 51999, true, false},
		{"2027-02-28", 51999, true, false},
		{"2027-03-01", 51999, false, true},
		{"2026-12-01", 52000, false, true},
	} {
		w.Evaluate(Car{OdometerKm: tc.km}, tc.today, MileageForecast{})
		if w.EndDate != "2027-02-28" || w.EndKm == nil || *w.EndKm != 52000 || w.Expired != tc.expired || w.DueSoon != tc.soon {
			t.Errorf("on %s at %d km: %+v", tc.today, tc.km, w)
		}
	}
}
