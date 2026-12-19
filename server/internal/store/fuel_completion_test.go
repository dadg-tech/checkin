package store

import (
	"database/sql"
	"testing"
)

func TestFuelProgress(t *testing.T) {
	t.Parallel()
	full := func(km, ml int64) fuelFill {
		return fuelFill{full: true, km: sql.NullInt64{Int64: km, Valid: km > 0}, ml: sql.NullInt64{Int64: ml, Valid: ml > 0}}
	}
	start, end := full(84220, 35000), full(84720, 40000)
	empty, partial := full(0, 0), fuelFill{}
	topUp := fuelFill{ml: sql.NullInt64{Int64: 5000, Valid: true}}
	restart := start
	restart.missed = true
	for _, tc := range []struct {
		name              string
		fills             []fuelFill
		wantID            int64
		missing, guidance string
	}{
		{"empty", nil, 0, "", ""},
		{"partial without a start", []fuelFill{partial}, 0, "", ""},
		{"first full needs mileage and another fill", []fuelFill{empty}, 1, "both", "nextFull"},
		{"first volume not needed", []fuelFill{full(84220, 0)}, 0, "", "nextFull"},
		{"full needs both", []fuelFill{start, empty}, 2, "both", ""},
		{"full needs liters", []fuelFill{start, full(84720, 0)}, 2, "liters", ""},
		{"full needs mileage", []fuelFill{start, full(0, 40000)}, 2, "odometer", ""},
		{"partial mileage not needed", []fuelFill{start, topUp, end}, 0, "", ""},
		{"partial needs only liters", []fuelFill{start, partial, end}, 2, "liters", ""},
		{"open partial needs next full", []fuelFill{start, partial}, 2, "liters", "nextFull"},
		{"known partial waits for full", []fuelFill{start, end, topUp}, 0, "", "nextFull"},
		{"newest intervening partial", []fuelFill{start, partial, partial, end}, 3, "liters", "multiple"},
		{"newest blocker within pair", []fuelFill{start, partial, empty}, 3, "both", "multiple"},
		{"pair before open tail", []fuelFill{start, partial, end, partial}, 2, "liters", ""},
		{"consecutive incomplete full tanks", []fuelFill{start, empty, empty}, 3, "both", "multiple"},
		{"only mileage needed to open interval", []fuelFill{empty, end}, 1, "odometer", ""},
		{"no room between readings", []fuelFill{start, empty, full(84221, 40000)}, 0, "", "odometer"},
		{"new reading supersedes old gap", []fuelFill{empty, start, end}, 0, "", ""},
		{"missed partial breaks pair", []fuelFill{start, partial, {missed: true}, end}, 0, "", "missed"},
		{"missed full breaks pair", []fuelFill{empty, restart}, 0, "", "missed"},
		{"missed full opens next pair", []fuelFill{restart, empty}, 2, "both", ""},
		{"equal mileage", []fuelFill{start, full(84220, 0)}, 0, "", "odometer"},
		{"decreasing mileage", []fuelFill{end, partial, start}, 0, "", "odometer"},
		{"upper limit", []fuelFill{full(9999999, 35000), empty}, 0, "", "odometer"},
		{"no room for two readings", []fuelFill{full(9999998, 35000), empty, empty}, 0, "", "odometer"},
		{"lower limit", []fuelFill{empty, full(1, 35000)}, 0, "", "odometer"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var progress fuelProgress
			var interval fuelInterval
			for i, fill := range tc.fills {
				fill.id = int64(i + 1)
				rate, _ := interval.add(fill)
				progress.add(fill, rate)
			}
			got, guidance := progress.suggestion()
			if got.fill.id != tc.wantID || got.missing != tc.missing || guidance != tc.guidance {
				t.Fatalf("got id %d, missing %q, guidance %q", got.fill.id, got.missing, guidance)
			}
		})
	}
}
