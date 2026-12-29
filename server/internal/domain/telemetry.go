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
	SocPct     *float64        `json:"socPct,omitempty"`
	SohPct     *float64        `json:"sohPct,omitempty"`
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
	if !telemetryInRange(e.SocPct, 0, 100) {
		return &ValidationError{"socPct", "Укажите заряд батареи от 0 до 100%."}
	}
	if !telemetryInRange(e.SohPct, 0, 100) {
		return &ValidationError{"sohPct", "Укажите состояние батареи от 0 до 100%."}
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

type DTCDraftStatus string

const (
	DTCDraftOpen      DTCDraftStatus = "open"
	DTCDraftPromoted  DTCDraftStatus = "promoted"
	DTCDraftDismissed DTCDraftStatus = "dismissed"
)

// DTCDraft is a deduplicated diagnostic trouble code collected for a car.
type DTCDraft struct {
	ID          int64          `json:"id"`
	CarID       CarID          `json:"carId"`
	DTCCode     string         `json:"dtcCode"`
	Title       string         `json:"title"`
	Severity    IssueSeverity  `json:"severity"`
	Status      DTCDraftStatus `json:"status"`
	SymptomID   *int64         `json:"symptomId"`
	FirstSeenAt time.Time      `json:"firstSeenAt"`
	LastSeenAt  time.Time      `json:"lastSeenAt"`
}

type TelemetryConnectorProvider string

const (
	TelemetryConnectorStarLine TelemetryConnectorProvider = "starline"
	TelemetryConnectorPandora  TelemetryConnectorProvider = "pandora"
	TelemetryConnectorWiCAN    TelemetryConnectorProvider = "wican"
	TelemetryConnectorOBD2     TelemetryConnectorProvider = "obd2"
)

// TelemetryConnector is public connector metadata. Secret configuration is
// stored encrypted and never serialized in responses.
type TelemetryConnector struct {
	ID             int64                      `json:"id"`
	CarID          CarID                      `json:"carId"`
	Provider       TelemetryConnectorProvider `json:"provider"`
	Label          string                     `json:"label"`
	Enabled        bool                       `json:"enabled"`
	HasCredentials bool                       `json:"hasCredentials"`
	LastSyncAt     *string                    `json:"lastSyncAt"`
	LastError      string                     `json:"lastError"`
	CreatedAt      string                     `json:"createdAt"`
	UpdatedAt      string                     `json:"updatedAt"`
}

type TelemetryConnectorInput struct {
	Provider    TelemetryConnectorProvider `json:"provider"`
	Label       string                     `json:"label"`
	Enabled     *bool                      `json:"enabled,omitempty"`
	Credentials map[string]string          `json:"credentials,omitempty"`
}

func (in *TelemetryConnectorInput) NormalizeAndValidate() error {
	switch in.Provider {
	case TelemetryConnectorStarLine, TelemetryConnectorPandora, TelemetryConnectorWiCAN, TelemetryConnectorOBD2:
	default:
		return &ValidationError{"provider", "Выберите поддерживаемого провайдера телеметрии."}
	}
	in.Label = strings.TrimSpace(in.Label)
	if in.Label == "" {
		in.Label = string(in.Provider)
	}
	if err := ValidateLength("label", in.Label, 80); err != nil {
		return err
	}
	if strings.ContainsRune(in.Label, 0) {
		return &ValidationError{"label", "Укажите корректное название подключения."}
	}
	if len(in.Credentials) > 20 {
		return &ValidationError{"credentials", "Укажите не больше 20 параметров подключения."}
	}
	if in.Credentials == nil {
		return nil
	}
	normalized := make(map[string]string, len(in.Credentials))
	total := 0
	for rawKey, value := range in.Credentials {
		key := strings.TrimSpace(rawKey)
		if key == "" || strings.ContainsRune(key, 0) {
			return &ValidationError{"credentials", "Укажите корректные названия параметров подключения."}
		}
		if _, exists := normalized[key]; exists {
			return &ValidationError{"credentials", "Параметры подключения не должны повторяться."}
		}
		if err := ValidateLength("credentials", key, 64); err != nil {
			return &ValidationError{"credentials", "Слишком длинное название параметра подключения."}
		}
		if strings.ContainsRune(value, 0) {
			return &ValidationError{"credentials", "Параметры подключения содержат недопустимый символ."}
		}
		if err := ValidateLength("credentials", value, 1024); err != nil {
			return &ValidationError{"credentials", "Слишком длинное значение параметра подключения."}
		}
		total += len(key) + len(value)
		normalized[key] = value
	}
	if total > 4096 {
		return &ValidationError{"credentials", "Слишком большой объём параметров подключения."}
	}
	in.Credentials = normalized
	return nil
}

func (in TelemetryConnectorInput) EnabledValue() bool {
	return in.Enabled == nil || *in.Enabled
}
