package domain

import "testing"

func TestInsuranceReminderWindow(t *testing.T) {
	t.Parallel()
	const today = "2026-12-11"
	for _, tc := range []struct {
		end        string
		days, lead int
		due        bool
	}{
		{AddCalendarDays(today, 31), 31, 0, false},
		{AddCalendarDays(today, 30), 30, 30, true},
		{AddCalendarDays(today, 15), 15, 30, true},
		{AddCalendarDays(today, 14), 14, 14, true},
		{AddCalendarDays(today, 4), 4, 14, true},
		{AddCalendarDays(today, 3), 3, 3, true},
		{today, 0, 3, true},
		{AddCalendarDays(today, -1), 0, 0, false},
		{"2026-02-30", 0, 0, false},
	} {
		days, lead, due := InsuranceReminderWindow(today, tc.end)
		if days != tc.days || lead != tc.lead || due != tc.due {
			t.Fatalf("end %s: got %d/%d due=%v, want %d/%d due=%v", tc.end, days, lead, due, tc.days, tc.lead, tc.due)
		}
	}
	id, lead, end, ok := ParseInsuranceReminderKey(InsuranceReminderKey(12, 14, "2027-01-10"))
	if !ok || id != 12 || lead != 14 || end != "2027-01-10" {
		t.Fatalf("key parse = %d %d %s %v", id, lead, end, ok)
	}
	if _, _, _, ok := ParseInsuranceReminderKey("insurance:0:30:2027-01-10"); ok {
		t.Fatal("accepted a zero policy id")
	}
}
