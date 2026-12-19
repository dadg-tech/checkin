package weather

import (
	"strings"
	"time"
	_ "time/tzdata"
)

type City struct {
	Name, Latitude, Longitude, Timezone string
}

// Keep codes and names in sync with shared/weather-cities.ts.
var cities = map[string]City{
	"moscow":           {"Москва", "55.75", "37.62", "Europe/Moscow"},
	"saint-petersburg": {"Санкт-Петербург", "59.94", "30.31", "Europe/Moscow"},
	"kazan":            {"Казань", "55.79", "49.12", "Europe/Moscow"},
	"nizhny-novgorod":  {"Нижний Новгород", "56.33", "44.00", "Europe/Moscow"},
	"krasnodar":        {"Краснодар", "45.04", "38.98", "Europe/Moscow"},
	"rostov-on-don":    {"Ростов-на-Дону", "47.23", "39.70", "Europe/Moscow"},
	"voronezh":         {"Воронеж", "51.67", "39.20", "Europe/Moscow"},
	"volgograd":        {"Волгоград", "48.71", "44.51", "Europe/Volgograd"},
	"kaliningrad":      {"Калининград", "54.71", "20.51", "Europe/Kaliningrad"},
	"samara":           {"Самара", "53.20", "50.15", "Europe/Samara"},
	"ufa":              {"Уфа", "54.74", "55.96", "Asia/Yekaterinburg"},
	"yekaterinburg":    {"Екатеринбург", "56.84", "60.61", "Asia/Yekaterinburg"},
	"perm":             {"Пермь", "58.01", "56.25", "Asia/Yekaterinburg"},
	"chelyabinsk":      {"Челябинск", "55.16", "61.40", "Asia/Yekaterinburg"},
	"tyumen":           {"Тюмень", "57.15", "65.53", "Asia/Yekaterinburg"},
	"omsk":             {"Омск", "54.99", "73.37", "Asia/Omsk"},
	"novosibirsk":      {"Новосибирск", "55.03", "82.92", "Asia/Novosibirsk"},
	"krasnoyarsk":      {"Красноярск", "56.01", "92.87", "Asia/Krasnoyarsk"},
	"irkutsk":          {"Иркутск", "52.29", "104.28", "Asia/Irkutsk"},
	"vladivostok":      {"Владивосток", "43.12", "131.89", "Asia/Vladivostok"},
}

func Lookup(code string) (City, bool) {
	city, ok := cities[code]
	return city, ok
}

func MatchCity(name string) string {
	for code, city := range cities {
		if strings.EqualFold(strings.TrimSpace(name), city.Name) {
			return code
		}
	}
	return ""
}

func (c City) LocalTime(now time.Time) time.Time {
	location, err := time.LoadLocation(c.Timezone)
	if err != nil {
		return now
	}
	return now.In(location)
}
