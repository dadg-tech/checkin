package domain

import "strings"

const (
	ColdTires    = "cold_tires_5c"
	FrostBattery = "frost_battery_15c"
)

type WeatherTrigger struct {
	Kind, SeasonKey, CityCode, LocalDate string
	// Detail explains the forecast rule that fired for digest copy.
	Detail string
}

func (w WeatherTrigger) Key() string {
	return "weather:" + w.Kind + ":" + w.SeasonKey
}

func ParseWeatherKey(key string) (WeatherTrigger, bool) {
	rest, ok := strings.CutPrefix(key, "weather:")
	if !ok {
		return WeatherTrigger{}, false
	}
	kind, season, ok := strings.Cut(rest, ":")
	trigger := WeatherTrigger{Kind: kind, SeasonKey: season}
	return trigger, ok && season != "" && trigger.Title() != ""
}

func (w WeatherTrigger) Title() string {
	switch w.Kind {
	case ColdTires:
		return "Пора поставить зимние шины и проверить омывайку"
	case FrostBattery:
		return "Проверьте АКБ и запас незамерзайки"
	default:
		return ""
	}
}
