package domain

import (
	"strconv"
	"strings"
)

type AutomationScope string

const (
	AutomationFuel      AutomationScope = "fuel"
	AutomationOdometer  AutomationScope = "odometer"
	AutomationWatch     AutomationScope = "watch"
	AutomationNotice    AutomationScope = "notice"
	AutomationWidget    AutomationScope = "widget"
	AutomationTelemetry AutomationScope = "telemetry"
)

func (s AutomationScope) Valid() bool {
	return s == AutomationFuel || s == AutomationOdometer || s == AutomationWatch ||
		s == AutomationNotice || s == AutomationWidget || s == AutomationTelemetry
}

func ParseAutomationAmount(rubles, minor, code string) (Kopecks, error) {
	if minor == "" && code == "" {
		return ParseAutomationRubles(rubles)
	}
	if !SupportedCurrency(code) {
		return 0, &ValidationError{"ledgerCurrency", "Укажите валюту автомобиля."}
	}
	n, ok := positiveUnits(minor, 0)
	if rubles != "" || !ok || n > 10_000_000_000 {
		return 0, &ValidationError{"amountMinor", "Укажите сумму целым числом в минимальных единицах валюты без amountRub."}
	}
	return Kopecks(n), nil
}

func ParseAutomationRubles(raw string) (Kopecks, error) {
	n, ok := positiveUnits(raw, 2)
	if !ok {
		return 0, &ValidationError{"amountRub", "Укажите сумму в рублях, например 2500,50."}
	}
	return Kopecks(n), nil
}

func ParseAutomationLiters(raw string) (int64, error) {
	n, ok := positiveUnits(raw, 3)
	if !ok {
		return 0, &ValidationError{"liters", "Укажите объём в литрах, например 42,5."}
	}
	return n, nil
}

func ParseAutomationOdometer(raw string) (int64, error) {
	km, ok := positiveUnits(raw, 0)
	if !ok || km > 9999999 {
		return 0, &ValidationError{"odometerKm", "Укажите целый пробег от 1 до 9999999 км."}
	}
	return km, nil
}

func positiveUnits(raw string, precision int) (int64, bool) {
	s := strings.ReplaceAll(strings.TrimSpace(raw), ",", ".")
	whole, fraction, decimal := strings.Cut(s, ".")
	if whole == "" || decimal && fraction == "" || len(fraction) > precision {
		return 0, false
	}
	digits := whole + fraction + strings.Repeat("0", precision-len(fraction))
	n, err := strconv.ParseUint(digits, 10, 63)
	return int64(n), err == nil && n > 0
}
