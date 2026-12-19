package domain

import (
	"math/big"
	"testing"
)

func TestParseAndFormatRublesKopecks(t *testing.T) {
	t.Parallel()
	cases := []struct {
		raw      string
		want     Kopecks
		wantCSV  string
		wantRU   string
		wantFail bool
	}{
		{raw: "3200", want: 320000, wantCSV: "3200.00", wantRU: "3 200 ₽"},
		{raw: "3 200,50 ₽", want: 320050, wantCSV: "3200.50", wantRU: "3 200,50 ₽"},
		{raw: "0.05", want: 5, wantCSV: "0.05", wantRU: "0,05 ₽"},
		{raw: "12500.5", want: 1250050, wantCSV: "12500.50", wantRU: "12 500,50 ₽"},
		{raw: "0", wantFail: true},
		{raw: "-100", wantFail: true},
		{raw: "12.345", wantFail: true},
		{raw: "abc", wantFail: true},
	}

	for _, tc := range cases {
		got, err := ParseRublesToKopecks(tc.raw)
		if tc.wantFail {
			if err == nil {
				t.Errorf("ParseRublesToKopecks(%q) = %d, expected error", tc.raw, got)
			}
			continue
		}
		if err != nil {
			t.Errorf("ParseRublesToKopecks(%q) error = %v", tc.raw, err)
			continue
		}
		if got != tc.want {
			t.Errorf("ParseRublesToKopecks(%q) = %d, want %d", tc.raw, got, tc.want)
		}
		if csv := FormatRublesCSV(got); csv != tc.wantCSV {
			t.Errorf("FormatRublesCSV(%d) = %q, want %q", got, csv, tc.wantCSV)
		}
		if ru := FormatRublesRU(got); ru != tc.wantRU {
			t.Errorf("FormatRublesRU(%d) = %q, want %q", got, ru, tc.wantRU)
		}
	}
}

func TestFormatRublesTotalRU(t *testing.T) {
	t.Parallel()
	for raw, want := range map[string]string{
		"0": "0 ₽", "-7": "−0,07 ₽", "931560575722332356507": "9 315 605 757 223 323 565,07 ₽",
	} {
		total, _ := new(big.Int).SetString(raw, 10)
		if got := FormatRublesTotalRU(total); got != want || total.String() != raw {
			t.Errorf("format %s: got %q, want %q, remaining value %v", raw, got, want, total)
		}
	}
}

func TestDeltaPercentExact(t *testing.T) {
	t.Parallel()
	if got := DeltaPercent(big.NewInt(100), big.NewInt(0)); got != nil {
		t.Fatalf("expected nil for zero previous, got %d", *got)
	}
	if got := DeltaPercent(big.NewInt(330000), big.NewInt(1120000)); got == nil || *got != 29 {
		t.Fatalf("DeltaPercent(+330000 / 1120000) = %v, want 29", got)
	}
	if got := DeltaPercent(big.NewInt(-250000), big.NewInt(1000000)); got == nil || *got != -25 {
		t.Fatalf("DeltaPercent(-250000 / 1000000) = %v, want -25", got)
	}
}

func TestComputeComparisonPeriod(t *testing.T) {
	t.Parallel()
	pFrom, pTo := ComputeComparisonPeriod("2026-12-01", "2026-12-31")
	if pFrom != "2026-11-01" || pTo != "2026-11-30" {
		t.Fatalf("month comparison = %s..%s, want 2026-11-01..2026-11-30", pFrom, pTo)
	}
	pFrom, pTo = ComputeComparisonPeriod("2026-01-01", "2026-12-31")
	if pFrom != "2025-01-01" || pTo != "2025-12-31" {
		t.Fatalf("year comparison = %s..%s, want 2025-01-01..2025-12-31", pFrom, pTo)
	}
	pFrom, pTo = ComputeComparisonPeriod("2026-12-10", "2026-12-16")
	if pFrom != "2026-12-03" || pTo != "2026-12-09" {
		t.Fatalf("7-day comparison = %s..%s, want 2026-12-03..2026-12-09", pFrom, pTo)
	}
}
