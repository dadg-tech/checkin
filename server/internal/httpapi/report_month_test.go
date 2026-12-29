package httpapi

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestLatestCompletedReportMonthUsesMoscowCalendar(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		now  time.Time
		want string
	}{
		{
			name: "Tokyo March first while Moscow is still in February",
			now:  time.Date(2027, time.March, 1, 0, 30, 0, 0, time.FixedZone("JST", 9*60*60)),
			want: "2027-01",
		},
		{
			name: "Los Angeles February evening as Moscow enters March",
			now:  time.Date(2027, time.February, 28, 18, 0, 0, 0, time.FixedZone("PST", -8*60*60)),
			want: "2027-02",
		},
		{
			name: "Moscow midnight on the first",
			now:  time.Date(2027, time.March, 1, 0, 0, 0, 0, domain.AppLocation()),
			want: "2027-02",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := latestCompletedReportMonth(tc.now).Format("2006-01"); got != tc.want {
				t.Fatalf("completed month at %s = %s, want %s", tc.now, got, tc.want)
			}
		})
	}
}

func TestLatestCompletedReportMonthUsesConfiguredCalendar(t *testing.T) {
	t.Cleanup(func() { domain.SetDefaultLocation(nil) })
	domain.SetDefaultLocation(time.UTC)

	now := time.Date(2027, time.January, 31, 22, 0, 0, 0, time.UTC)
	want := time.Date(2026, time.December, 1, 0, 0, 0, 0, time.UTC)
	if got := latestCompletedReportMonth(now); got != want {
		t.Fatalf("completed month at %s = %s, want %s", now, got, want)
	}
}
