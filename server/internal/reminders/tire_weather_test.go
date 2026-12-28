package reminders

import (
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

func TestColdTireDigestCopyMatchesFiredRule(t *testing.T) {
	t.Parallel()
	p := func(v float64) *float64 { return &v }
	for _, tc := range []struct {
		name string
		min  []*float64
		want string
	}{
		{"three days at plus five", []*float64{p(5), p(4), p(5)}, "три дня подряд до +5 °C или холоднее"},
		{"five days below plus seven", []*float64{p(6), p(6), p(6), p(6), p(6)}, "пять дней подряд ниже +7 °C"},
		{"both thresholds", []*float64{p(5), p(5), p(5), p(6), p(6)}, "три дня подряд до +5 °C и пять дней подряд ниже +7 °C"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			now, err := time.Parse(time.DateOnly, "2026-10-01")
			if err != nil {
				t.Fatal(err)
			}
			daily := (fixedWeather{min: tc.min}).Forecast("kazan", now)
			triggers := forecastTriggers("kazan", now, daily)
			if len(triggers) != 1 || triggers[0].Kind != domain.ColdTires {
				t.Fatalf("triggers = %+v", triggers)
			}
			if triggers[0].Detail != "В прогнозе "+tc.want {
				t.Fatalf("detail = %q, want rule %q", triggers[0].Detail, tc.want)
			}
			line := weatherDigestLine(triggers[0])
			if !strings.Contains(line.Detail, tc.want) {
				t.Fatalf("digest detail = %q, want %q", line.Detail, tc.want)
			}
			if city, _ := weather.Lookup("kazan"); !strings.Contains(line.Detail, city.Name) {
				t.Fatalf("digest missing city: %+v", line)
			}
		})
	}
}
