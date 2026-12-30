package ops

import "math"

type WebVital struct {
	Name        string   `json:"name"`
	Value       *float64 `json:"value"`
	Rating      string   `json:"rating"`
	RuntimeMode string   `json:"runtimeMode"`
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

	labels := []string{v.Name, v.Rating, v.RuntimeMode}
	m.webVitalReportsTotal.WithLabelValues(labels...).Inc()
	m.webVitalValueTotal.WithLabelValues(labels...).Add(*v.Value)
	return true
}
