package pilot

import (
	"encoding/json"
	"io"
	"strings"

	"checkin/server/internal/weather"
	"testing"
)

func TestWashForecast(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct{ days, probabilities, want string }{
		{`["2026-06-01","2026-06-02","2026-06-03"]`, "[30,29,0]", "2026-06-02"},
		{`["2026-06-01","2026-06-02"]`, "[null,0]", ""},
		{`["2026-06-01","2026-06-03"]`, "[1,2]", ""},
		{`["2026-06-01","2026-06-02"]`, "[1]", ""},
	} {
		data := `{"daily":{"time":` + tc.days + `,"precipitation_probability_max":` + tc.probabilities + `}}`
		if day := dryDay(strings.NewReader(data), "2026-06-01"); day != tc.want {
			t.Errorf("%s: got %s want %s", data, day, tc.want)
		}
	}
}

func dryDay(reader io.Reader, today string) string {
	var forecast struct {
		Daily weather.Daily `json:"daily"`
	}
	if json.NewDecoder(reader).Decode(&forecast) != nil {
		return ""
	}
	return firstDryDay(forecast.Daily, today)
}
