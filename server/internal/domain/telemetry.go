package domain

import (
	"bytes"
	"encoding/json"
	"io"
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
	if strings.ContainsRune(e.ExternalID, 0) {
		return &ValidationError{"externalId", "Укажите корректный идентификатор записи."}
	}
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

const (
	maxOBDTripSamples       = 50000
	maxOBDTripDTCSnapshots  = 500
	maxOBDTripCodes         = 32
	maxOBDTripOdometerKm    = 9999999
	maxOBDTripDurationSec   = 31536000
	maxOBDTripRPM           = 30000
	maxOBDTripSpeedKmh      = 1000
	minOBDTripCoolantC      = -60
	maxOBDTripCoolantC      = 300
	minOBDTripModuleVoltage = 4
	maxOBDTripModuleVoltage = 30
)

type OBDTripSamples []OBDTripSample
type OBDTripDTCSnapshots []OBDTripDTCSnapshot

// OBDTripIngest matches the TripExportPayload JSON sent by the iOS OBD logger.
type OBDTripIngest struct {
	ID              string              `json:"id"`
	StartedAt       time.Time           `json:"startedAt"`
	EndedAt         *time.Time          `json:"endedAt,omitempty"`
	VIN             *string             `json:"vin,omitempty"`
	AdapterName     string              `json:"adapterName"`
	IsAutoDetected  bool                `json:"isAutoDetected"`
	DurationSeconds float64             `json:"durationSeconds"`
	OdometerKm      *float64            `json:"odometerKm,omitempty"`
	Samples         OBDTripSamples      `json:"samples"`
	DTCSnapshots    OBDTripDTCSnapshots `json:"dtcSnapshots"`
}

type OBDTripSample struct {
	Timestamp               time.Time         `json:"timestamp"`
	RPM                     *float64          `json:"rpm,omitempty"`
	SpeedKmh                *int              `json:"speedKmh,omitempty"`
	EngineLoadPercent       *float64          `json:"engineLoadPercent,omitempty"`
	ThrottlePercent         *float64          `json:"throttlePercent,omitempty"`
	CoolantTempC            *int              `json:"coolantTempC,omitempty"`
	FuelLevelPercent        *float64          `json:"fuelLevelPercent,omitempty"`
	ModuleVoltage           *float64          `json:"moduleVoltage,omitempty"`
	IntakeAirTempC          *int              `json:"intakeAirTempC,omitempty"`
	MapKPa                  *int              `json:"mapKPa,omitempty"`
	MafGramsPerSec          *float64          `json:"mafGramsPerSec,omitempty"`
	AcceleratorPedalPercent *float64          `json:"acceleratorPedalPercent,omitempty"`
	OilTempC                *int              `json:"oilTempC,omitempty"`
	BarometricPressureKPa   *int              `json:"barometricPressureKPa,omitempty"`
	Latitude                *float64          `json:"latitude,omitempty"`
	Longitude               *float64          `json:"longitude,omitempty"`
	OdometerKm              *float64          `json:"odometerKm,omitempty"`
	RawHex                  map[string]string `json:"rawHex"`
}

type OBDTripDTCSnapshot struct {
	Timestamp               time.Time `json:"timestamp"`
	MilOn                   bool      `json:"milOn"`
	DTCCount                int       `json:"dtcCount"`
	Codes                   []string  `json:"codes"`
	RawHex                  string    `json:"rawHex"`
	CapturedBeforeTripStart bool      `json:"capturedBeforeTripStart,omitempty"`
}

func (s *OBDTripSamples) UnmarshalJSON(data []byte) error {
	items, err := unmarshalBoundedSlice[OBDTripSample](data, maxOBDTripSamples,
		"samples", "Передайте не больше 50000 замеров поездки.")
	if err != nil {
		return err
	}
	*s = OBDTripSamples(items)
	return nil
}

func (s *OBDTripDTCSnapshots) UnmarshalJSON(data []byte) error {
	items, err := unmarshalBoundedSlice[OBDTripDTCSnapshot](data, maxOBDTripDTCSnapshots,
		"dtcSnapshots", "Передайте не больше 500 снимков ошибок.")
	if err != nil {
		return err
	}
	*s = OBDTripDTCSnapshots(items)
	return nil
}

func unmarshalBoundedSlice[T any](data []byte, limit int, field, message string) ([]T, error) {
	trimmed := bytes.TrimSpace(data)
	if bytes.Equal(trimmed, []byte("null")) {
		return nil, nil
	}
	decoder := json.NewDecoder(bytes.NewReader(trimmed))
	decoder.DisallowUnknownFields()
	token, err := decoder.Token()
	if err != nil {
		return nil, err
	}
	if delim, ok := token.(json.Delim); !ok || delim != '[' {
		return nil, &ValidationError{field, message}
	}
	var items []T
	for decoder.More() {
		if len(items) >= limit {
			return nil, &ValidationError{field, message}
		}
		var item T
		if err := decoder.Decode(&item); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	if token, err = decoder.Token(); err != nil {
		return nil, err
	} else if delim, ok := token.(json.Delim); !ok || delim != ']' {
		return nil, &ValidationError{field, message}
	}
	if _, err := decoder.Token(); err != io.EOF {
		return nil, &ValidationError{field, message}
	}
	return items, nil
}

type OBDTripAggregates struct {
	MaxRPM      *float64
	MaxSpeedKmh *int
	MaxCoolantC *int
	MinCoolantC *int
	AvgVoltage  *float64
	SampleCount int
	DTCCount    int
}

type StoredOBDTrip struct {
	ID               int64         `json:"id"`
	CarID            CarID         `json:"carId"`
	ExternalID       string        `json:"externalId"`
	StartedAt        time.Time     `json:"startedAt"`
	EndedAt          *time.Time    `json:"endedAt,omitempty"`
	VIN              string        `json:"vin,omitempty"`
	AdapterName      string        `json:"adapterName"`
	IsAutoDetected   bool          `json:"isAutoDetected"`
	DurationSeconds  float64       `json:"durationSeconds"`
	SampleCount      int           `json:"sampleCount"`
	DTCCount         int           `json:"dtcCount"`
	MaxRPM           *float64      `json:"maxRpm,omitempty"`
	MaxSpeedKmh      *int          `json:"maxSpeedKmh,omitempty"`
	MaxCoolantC      *int          `json:"maxCoolantC,omitempty"`
	MinCoolantC      *int          `json:"minCoolantC,omitempty"`
	AvgVoltage       *float64      `json:"avgVoltage,omitempty"`
	OdometerKm       *int64        `json:"odometerKm,omitempty"`
	TelemetryEventID *int64        `json:"telemetryEventId,omitempty"`
	CreatedAt        string        `json:"createdAt"`
	CreatedBy        *RecordAuthor `json:"createdBy,omitempty"`
}

type StoredOBDTripDetail struct {
	StoredOBDTrip
	Samples      []OBDTripSample      `json:"samples"`
	DTCSnapshots []OBDTripDTCSnapshot `json:"dtcSnapshots"`
}

func validFloat(value float64) bool {
	return !math.IsNaN(value) && !math.IsInf(value, 0)
}

func (t *OBDTripIngest) NormalizeAndValidate() error {
	t.ID = strings.TrimSpace(t.ID)
	if strings.ContainsRune(t.ID, 0) {
		return &ValidationError{"id", "Укажите корректный идентификатор поездки."}
	}
	if t.ID == "" {
		return &ValidationError{"id", "Укажите идентификатор поездки."}
	}
	if err := ValidateLength("id", t.ID, 200); err != nil {
		return err
	}
	t.StartedAt = t.StartedAt.UTC()
	if !validTripTime(t.StartedAt) {
		return &ValidationError{"startedAt", "Укажите время начала поездки в формате RFC 3339."}
	}
	if t.EndedAt != nil {
		ended := t.EndedAt.UTC()
		if !validTripTime(ended) || ended.Before(t.StartedAt) {
			return &ValidationError{"endedAt", "Время окончания поездки не может быть раньше начала."}
		}
		t.EndedAt = &ended
	}
	t.AdapterName = strings.TrimSpace(t.AdapterName)
	if strings.ContainsRune(t.AdapterName, 0) {
		return &ValidationError{"adapterName", "Укажите корректное имя адаптера."}
	}
	if err := ValidateLength("adapterName", t.AdapterName, 120); err != nil {
		return err
	}
	if t.VIN != nil {
		vin := strings.TrimSpace(*t.VIN)
		if strings.ContainsRune(vin, 0) {
			return &ValidationError{"vin", "Укажите корректный VIN."}
		}
		if vin == "" {
			t.VIN = nil
		} else {
			if err := ValidateLength("vin", vin, 32); err != nil {
				return err
			}
			t.VIN = &vin
		}
	}
	if !validFloat(t.DurationSeconds) || t.DurationSeconds < 0 || t.DurationSeconds > maxOBDTripDurationSec {
		return &ValidationError{"durationSeconds", "Укажите длительность поездки в секундах."}
	}
	if t.OdometerKm != nil && (!validFloat(*t.OdometerKm) || *t.OdometerKm < 0 || *t.OdometerKm > maxOBDTripOdometerKm) {
		return &ValidationError{"odometerKm", "Укажите пробег от 0 до 9999999 км."}
	}
	if len(t.Samples) > maxOBDTripSamples {
		return &ValidationError{"samples", "Передайте не больше 50000 замеров поездки."}
	}
	if len(t.DTCSnapshots) > maxOBDTripDTCSnapshots {
		return &ValidationError{"dtcSnapshots", "Передайте не больше 500 снимков ошибок."}
	}
	for i := range t.Samples {
		sample := &t.Samples[i]
		sample.Timestamp = sample.Timestamp.UTC()
		if !validTripTime(sample.Timestamp) {
			return &ValidationError{"samples", "Укажите время замера в формате RFC 3339."}
		}
		if sample.RPM != nil && (!validFloat(*sample.RPM) || *sample.RPM < 0 || *sample.RPM > maxOBDTripRPM) {
			return &ValidationError{"samples", "Укажите обороты двигателя от 0 до 30000."}
		}
		if sample.SpeedKmh != nil && (*sample.SpeedKmh < 0 || *sample.SpeedKmh > maxOBDTripSpeedKmh) {
			return &ValidationError{"samples", "Укажите скорость от 0 до 1000 км/ч."}
		}
		if sample.CoolantTempC != nil && (*sample.CoolantTempC < minOBDTripCoolantC || *sample.CoolantTempC > maxOBDTripCoolantC) {
			return &ValidationError{"samples", "Укажите температуру охлаждающей жидкости от -60 до 300 градусов."}
		}
		if sample.ModuleVoltage != nil && !validFloat(*sample.ModuleVoltage) {
			return &ValidationError{"samples", "Укажите напряжение модуля числом."}
		}
		if sample.FuelLevelPercent != nil && !validFloat(*sample.FuelLevelPercent) {
			return &ValidationError{"samples", "Укажите уровень топлива числом."}
		}
		if sample.OdometerKm != nil && (!validFloat(*sample.OdometerKm) || *sample.OdometerKm < 0 || *sample.OdometerKm > maxOBDTripOdometerKm) {
			return &ValidationError{"samples", "Укажите пробег от 0 до 9999999 км."}
		}
		if sample.RawHex == nil {
			sample.RawHex = map[string]string{}
		}
	}
	for i := range t.DTCSnapshots {
		snapshot := &t.DTCSnapshots[i]
		snapshot.Timestamp = snapshot.Timestamp.UTC()
		if !validTripTime(snapshot.Timestamp) {
			return &ValidationError{"dtcSnapshots", "Укажите время снимка ошибок в формате RFC 3339."}
		}
		if snapshot.Codes == nil {
			snapshot.Codes = []string{}
		}
	}
	return nil
}

func validTripTime(value time.Time) bool {
	return !value.IsZero() && value.Year() >= 1 && value.Year() <= 9999
}

func tripFloatInRange(value *float64, min, max float64) bool {
	return value != nil && validFloat(*value) && *value >= min && *value <= max
}

func copyFloat(value float64) *float64 { return &value }

func tripDTCCodes(snapshots []OBDTripDTCSnapshot) []string {
	seen := make(map[string]struct{})
	codes := make([]string, 0)
	for _, snapshot := range snapshots {
		for _, code := range snapshot.Codes {
			code = strings.ToUpper(strings.TrimSpace(code))
			if !dtcPattern.MatchString(code) {
				continue
			}
			if _, exists := seen[code]; exists {
				continue
			}
			seen[code] = struct{}{}
			codes = append(codes, code)
			if len(codes) == maxOBDTripCodes {
				return codes
			}
		}
	}
	return codes
}

func roundTripOdometer(value float64) *int64 {
	if !validFloat(value) {
		return nil
	}
	rounded := math.Round(value)
	if rounded < 0 || rounded > maxOBDTripOdometerKm {
		return nil
	}
	km := int64(rounded)
	return &km
}

// SummaryTelemetryEvent builds the compact car telemetry row ingested with a trip.
func (t OBDTripIngest) SummaryTelemetryEvent() TelemetryEvent {
	observedAt := t.StartedAt
	if t.EndedAt != nil {
		observedAt = *t.EndedAt
	} else if len(t.Samples) > 0 {
		observedAt = t.Samples[0].Timestamp
		for _, sample := range t.Samples[1:] {
			if sample.Timestamp.After(observedAt) {
				observedAt = sample.Timestamp
			}
		}
	}
	var batteryV, fuelPct *float64
	for i := len(t.Samples) - 1; i >= 0; i-- {
		sample := t.Samples[i]
		if batteryV == nil && tripFloatInRange(sample.ModuleVoltage, 4, 30) {
			batteryV = copyFloat(*sample.ModuleVoltage)
		}
		if fuelPct == nil && tripFloatInRange(sample.FuelLevelPercent, 0, 100) {
			fuelPct = copyFloat(*sample.FuelLevelPercent)
		}
		if batteryV != nil && fuelPct != nil {
			break
		}
	}
	var odometerKm *int64
	if t.OdometerKm != nil {
		odometerKm = roundTripOdometer(*t.OdometerKm)
	} else {
		var maxKm float64
		found := false
		for _, sample := range t.Samples {
			if sample.OdometerKm == nil || !validFloat(*sample.OdometerKm) {
				continue
			}
			if !found || *sample.OdometerKm > maxKm {
				maxKm = *sample.OdometerKm
				found = true
			}
		}
		if found {
			odometerKm = roundTripOdometer(maxKm)
		}
	}
	return TelemetryEvent{
		Source:     TelemetryOBD2,
		ObservedAt: observedAt.UTC(),
		OdometerKm: odometerKm,
		BatteryV:   batteryV,
		FuelPct:    fuelPct,
		DTCCodes:   tripDTCCodes(t.DTCSnapshots),
		ExternalID: t.ID,
	}
}

// Aggregates computes summary metrics stored alongside the compressed payload.
func (t OBDTripIngest) Aggregates() OBDTripAggregates {
	aggregates := OBDTripAggregates{SampleCount: len(t.Samples), DTCCount: len(tripDTCCodes(t.DTCSnapshots))}
	var avgVoltage float64
	voltageCount := 0
	for _, sample := range t.Samples {
		if sample.RPM != nil && validFloat(*sample.RPM) && *sample.RPM >= 0 && *sample.RPM <= maxOBDTripRPM &&
			(aggregates.MaxRPM == nil || *sample.RPM > *aggregates.MaxRPM) {
			aggregates.MaxRPM = copyFloat(*sample.RPM)
		}
		if sample.SpeedKmh != nil && *sample.SpeedKmh >= 0 && *sample.SpeedKmh <= maxOBDTripSpeedKmh &&
			(aggregates.MaxSpeedKmh == nil || *sample.SpeedKmh > *aggregates.MaxSpeedKmh) {
			value := *sample.SpeedKmh
			aggregates.MaxSpeedKmh = &value
		}
		if sample.CoolantTempC != nil && *sample.CoolantTempC >= minOBDTripCoolantC && *sample.CoolantTempC <= maxOBDTripCoolantC {
			value := *sample.CoolantTempC
			if aggregates.MaxCoolantC == nil || value > *aggregates.MaxCoolantC {
				maxCopy := value
				aggregates.MaxCoolantC = &maxCopy
			}
			if aggregates.MinCoolantC == nil || value < *aggregates.MinCoolantC {
				minCopy := value
				aggregates.MinCoolantC = &minCopy
			}
		}
		if sample.ModuleVoltage != nil && validFloat(*sample.ModuleVoltage) &&
			*sample.ModuleVoltage >= minOBDTripModuleVoltage && *sample.ModuleVoltage <= maxOBDTripModuleVoltage {
			voltageCount++
			avgVoltage += (*sample.ModuleVoltage - avgVoltage) / float64(voltageCount)
		}
	}
	if voltageCount > 0 && validFloat(avgVoltage) {
		aggregates.AvgVoltage = copyFloat(avgVoltage)
	}
	if aggregates.MaxRPM != nil && !validFloat(*aggregates.MaxRPM) {
		aggregates.MaxRPM = nil
	}
	return aggregates
}
