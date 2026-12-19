package reminders

import (
	"testing"
	"time"
)

func TestAutomaticDeliveryHours(t *testing.T) {
	t.Parallel()
	for _, invalid := range []string{"", "09:00-21:00", "21-09", "00-00", "08-25", "oops-15"} {
		if _, err := ParseHours(invalid); err == nil {
			t.Errorf("accepted invalid hours %q", invalid)
		}
	}
	zone := time.FixedZone("MSK", 3*60*60)
	for _, tc := range []struct {
		window       string
		hour, minute int
		delay        time.Duration
	}{
		{"09-21", 8, 59, time.Minute},
		{"09-21", 9, 0, 0},
		{"09-21", 20, 59, 0},
		{"09-21", 21, 0, 12 * time.Hour},
		{"00-24", 23, 59, 0},
	} {
		hours, err := ParseHours(tc.window)
		if err != nil {
			t.Fatal(err)
		}
		now := time.Date(2026, 12, 31, tc.hour, tc.minute, 0, 0, zone)
		if got := hours.wait(now); got != tc.delay {
			t.Fatalf("%s at %s: wait %s, want %s", tc.window, now, got, tc.delay)
		}
	}
}
