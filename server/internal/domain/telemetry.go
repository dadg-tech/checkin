package domain

import (
	"math"
	"regexp"
	"strings"
	"time"
)

type TelemetrySource string

const (
	TelemetryOBD2          TelemetrySource = "obd2"
	TelemetryWiCAN         TelemetrySource = "wican"
	TelemetryStarLine      TelemetrySource = "starline"
	TelemetryPandora       TelemetrySource = "pandora"
	TelemetryShortcut      TelemetrySource = "shortcut"
	TelemetryManual        TelemetrySource = "manual"
	TelemetryHomeAssistant TelemetrySource = "home_assistant"
)

type TelemetryEvent struct {
	Source     TelemetrySource `json:"source"`
	ObservedAt time.Time       `json:"observedAt"`
	OdometerKm *int64          `json:"odometerKm,omitempty"`
	BatteryV   *float64        `json:"batteryV,omitempty"`
	FuelPct    *float64        `json:"fuelPct,omitempty"`
	DTCCodes   []string        `json:"dtcCodes,omitempty"`
	ExternalID string          `json:"externalId,omitempty"`
}

type StoredTelemetryEvent struct {
	TelemetryEvent
	ID        int64         `json:"id"`
	CarID     CarID         `json:"carId"`
	CreatedAt string        `json:"createdAt"`
	CreatedBy *RecordAuthor `json:"createdBy,omitempty"`
}

var dtcPattern = regexp.MustCompile(`^[PCBU][0-3][0-9A-F]{3}$`)

func (e *TelemetryEvent) NormalizeAndValidate() error {
	switch e.Source {
	case TelemetryOBD2, TelemetryWiCAN, TelemetryStarLine, TelemetryPandora, TelemetryShortcut, TelemetryManual:
	default:
		return &ValidationError{"source", "Укажите поддерживаемый источник телеметрии."}
	}
	e.ObservedAt = e.ObservedAt.UTC()
	if e.ObservedAt.IsZero() || e.ObservedAt.Year() < 1 || e.ObservedAt.Year() > 9999 {
		return &ValidationError{"observedAt", "Укажите время наблюдения в формате RFC 3339."}
	}
	if e.OdometerKm != nil && (*e.OdometerKm < 0 || *e.OdometerKm > 9999999) {
		return &ValidationError{"odometerKm", "Укажите целый пробег от 0 до 9999999 км."}
	}
	if !telemetryInRange(e.BatteryV, 4, 30) {
		return &ValidationError{"batteryV", "Укажите напряжение от 4 до 30 В."}
	}
	if !telemetryInRange(e.FuelPct, 0, 100) {
		return &ValidationError{"fuelPct", "Укажите уровень топлива от 0 до 100%."}
	}
	e.ExternalID = strings.TrimSpace(e.ExternalID)
	if err := ValidateLength("externalId", e.ExternalID, 200); err != nil {
		return err
	}
	if len(e.DTCCodes) > 32 {
		return &ValidationError{"dtcCodes", "Укажите не больше 32 кодов неисправностей."}
	}
	codes := make([]string, len(e.DTCCodes))
	for i, code := range e.DTCCodes {
		code = strings.ToUpper(strings.TrimSpace(code))
		if !dtcPattern.MatchString(code) {
			return &ValidationError{"dtcCodes", "Укажите коды неисправностей в формате P0171 или U0100."}
		}
		codes[i] = code
	}
	e.DTCCodes = codes
	return nil
}

func telemetryInRange(value *float64, min, max float64) bool {
	return value == nil || (!math.IsNaN(*value) && *value >= min && *value <= max)
}
