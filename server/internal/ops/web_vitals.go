package ops

import (
	"fmt"
	"io"
	"maps"
	"math"
	"slices"
)

type WebVital struct {
	Name        string   `json:"name"`
	Value       *float64 `json:"value"`
	Rating      string   `json:"rating"`
	RuntimeMode string   `json:"runtimeMode"`
}

type webVitalLabels struct {
	name        string
	rating      string
	runtimeMode string
}

type webVitalTotal struct {
	count uint64
	sum   float64
}

func (m *Metrics) RecordWebVital(v WebVital) bool {
	maxValue := 3_600_000.0
	switch v.Name {
	case "CLS":
		maxValue = 1_000
	case "FCP", "INP", "LCP", "TTFB":
	default:
		return false
	}
	if v.Value == nil || math.IsNaN(*v.Value) || *v.Value < 0 || *v.Value > maxValue {
		return false
	}
	switch v.Rating {
	case "good", "needs-improvement", "poor":
	default:
		return false
	}
	switch v.RuntimeMode {
	case "browser", "pwa", "telegram":
	default:
		return false
	}

	key := webVitalLabels{v.Name, v.Rating, v.RuntimeMode}
	m.mu.Lock()
	total := m.webVitals[key]
	total.count++
	total.sum += *v.Value
	m.webVitals[key] = total
	m.mu.Unlock()
	return true
}

func (m *Metrics) writeWebVitals(w io.Writer) {
	m.mu.Lock()
	totals := make(map[string]webVitalTotal, len(m.webVitals))
	for key, total := range m.webVitals {
		label := fmt.Sprintf("name=%q,rating=%q,runtime_mode=%q", key.name, key.rating, key.runtimeMode)
		totals[label] = total
	}
	m.mu.Unlock()
	labels := slices.Sorted(maps.Keys(totals))

	fmt.Fprintln(w, "# HELP checkin_web_vital_reports_total Sampled Web Vitals reports.")
	fmt.Fprintln(w, "# TYPE checkin_web_vital_reports_total counter")
	for _, label := range labels {
		fmt.Fprintf(w, "checkin_web_vital_reports_total{%s} %d\n", label, totals[label].count)
	}
	fmt.Fprintln(w, "# HELP checkin_web_vital_value_total Sum of sampled values in milliseconds or unitless CLS.")
	fmt.Fprintln(w, "# TYPE checkin_web_vital_value_total counter")
	for _, label := range labels {
		fmt.Fprintf(w, "checkin_web_vital_value_total{%s} %.3f\n", label, totals[label].sum)
	}
}
