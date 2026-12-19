package domain

import (
	"testing"
	"time"
)

func TestMaxClientDateAtUTCPlus14Midnight(t *testing.T) {
	t.Parallel()
	moscow := time.FixedZone("MSK", 3*60*60)
	before := time.Date(2026, 12, 31, 12, 59, 59, 0, moscow)
	after := before.Add(time.Second)
	if got := MaxClientDate(before); got != "2026-12-31" {
		t.Fatalf("date before UTC+14 midnight = %s", got)
	}
	latest := MaxClientDate(after)
	if latest != "2027-01-01" || after.Format(time.DateOnly) != "2026-12-31" {
		t.Fatalf("date after UTC+14 midnight = %s, Moscow time = %s", latest, after)
	}

	fields := map[string]string{"category": "Мойка", "amountRub": "600"}
	if _, err := ValidateWatchPrepare(WatchExpense, "2027-01-01", latest, fields); err != nil {
		t.Fatalf("UTC+14 local date: %v", err)
	}
	if _, err := ValidateWatchPrepare(WatchExpense, "2027-01-02", latest, fields); err == nil {
		t.Fatal("accepted date two days ahead of Moscow")
	}
}
