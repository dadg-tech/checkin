package reminders

import (
	"strconv"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

type weatherForecast interface {
	Forecast(code string, now time.Time) weather.Daily
}

func (s *Service) SetWeatherForecast(forecast weatherForecast) {
	s.weather = forecast
}

// TireWeatherStatus evaluates the cached forecast for the user's city against
// the currently installed tire season.
func (s *Service) TireWeatherStatus(cityCode string, season domain.TireSeason, now time.Time) domain.TireWeatherChangeover {
	status := domain.TireWeatherChangeover{CurrentSeason: season}
	if s == nil || s.weather == nil || !season.Valid() {
		return status
	}
	city, ok := weather.Lookup(cityCode)
	if !ok {
		return status
	}
	localNow := city.LocalTime(now)
	daily := s.weather.Forecast(cityCode, now)
	return domain.EvaluateTireWeatherChangeover(season, localNow.Format(time.DateOnly), daily.Dates, daily.Min)
}

func (s *Service) weatherTriggers(user domain.User, now time.Time) []domain.WeatherTrigger {
	if s.weather == nil || !user.Notifications.WeatherAlerts {
		return nil
	}
	city, ok := weather.Lookup(user.CityCode)
	if !ok {
		return nil
	}
	return forecastTriggers(user.CityCode, city.LocalTime(now), s.weather.Forecast(user.CityCode, now))
}

func forecastTriggers(code string, localNow time.Time, forecast weather.Daily) []domain.WeatherTrigger {
	if len(forecast.Dates) != len(forecast.Min) {
		return nil
	}
	today := localNow.Format(time.DateOnly)
	month := localNow.Month()
	autumn := month >= time.September
	frostSeason := month >= time.November || month <= time.March
	frostEnd := localNow.AddDate(0, 0, 2).Format(time.DateOnly)
	var coolingDays, frostDays int
	var cooling, frost bool
	var last time.Time
	for i, iso := range forecast.Dates {
		day, err := time.Parse(time.DateOnly, iso)
		if err != nil || iso < today || iso <= last.Format(time.DateOnly) {
			continue
		}
		if !day.Equal(last.AddDate(0, 0, 1)) {
			coolingDays, frostDays = 0, 0
		}
		last = day
		temp := forecast.Min[i]
		if temp == nil {
			coolingDays, frostDays = 0, 0
			continue
		}
		if *temp <= 5 {
			coolingDays++
		} else {
			coolingDays = 0
		}
		if iso <= frostEnd && *temp <= -15 {
			frostDays++
			frost = frost || frostDays >= 2 || *temp <= -18
		} else {
			frostDays = 0
		}
		cooling = cooling || coolingDays >= 3
	}

	coldChange := domain.EvaluateTireWeatherChangeover(domain.SummerTires, today, forecast.Dates, forecast.Min).ChangeRecommended

	var triggers []domain.WeatherTrigger
	if autumn && (cooling || coldChange) {
		detail := "В прогнозе три дня подряд до +5 °C или холоднее"
		switch {
		case cooling && coldChange:
			detail = "В прогнозе три дня подряд до +5 °C и пять дней подряд ниже +7 °C"
		case coldChange:
			detail = "В прогнозе пять дней подряд ниже +7 °C"
		}
		triggers = append(triggers, domain.WeatherTrigger{
			Kind: domain.ColdTires, SeasonKey: strconv.Itoa(localNow.Year()) + "-autumn", CityCode: code, LocalDate: today, Detail: detail,
		})
	}
	if frostSeason && frost {
		triggers = append(triggers, domain.WeatherTrigger{
			Kind: domain.FrostBattery, SeasonKey: today, CityCode: code, LocalDate: today,
		})
	}
	return triggers
}

func weatherDigestLine(trigger domain.WeatherTrigger) digestLine {
	detail := trigger.Detail
	if detail == "" {
		detail = "В прогнозе похолодание для зимних шин"
	}
	if trigger.Kind == domain.FrostBattery {
		detail = "Сильный мороз в ближайшие три дня"
	}
	city, _ := weather.Lookup(trigger.CityCode)
	return digestLine{Title: trigger.Title(), Detail: city.Name + " · " + detail}
}
