package domain

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

const MaxCarCheatSheetFieldRunes = 120

type CarCheatSheetFluids struct {
	EngineOil      string `json:"engineOil"`
	Transmission   string `json:"transmission"`
	Coolant        string `json:"coolant"`
	BrakeFluid     string `json:"brakeFluid"`
	FuelTankLiters string `json:"fuelTankLiters"`
}

type CarCheatSheetWheels struct {
	PressureFront  string `json:"pressureFront"`
	PressureRear   string `json:"pressureRear"`
	PressureLoaded string `json:"pressureLoaded"`
	LugTorqueNm    string `json:"lugTorqueNm"`
	Fasteners      string `json:"fasteners"`
}

type CarCheatSheetWipers struct {
	Driver    string `json:"driver"`
	Passenger string `json:"passenger"`
	Rear      string `json:"rear"`
	Mount     string `json:"mount"`
}

type CarCheatSheetBattery struct {
	CapacityAh string `json:"capacityAh"`
	CCA        string `json:"cca"`
	Type       string `json:"type"`
	Polarity   string `json:"polarity"`
	Dimensions string `json:"dimensions"`
}

type CarCheatSheetBulbs struct {
	LowBeam    string `json:"lowBeam"`
	HighBeam   string `json:"highBeam"`
	Fog        string `json:"fog"`
	TurnSignal string `json:"turnSignal"`
}

type CarCheatSheet struct {
	Fluids    CarCheatSheetFluids  `json:"fluids"`
	Wheels    CarCheatSheetWheels  `json:"wheels"`
	Wipers    CarCheatSheetWipers  `json:"wipers"`
	Battery   CarCheatSheetBattery `json:"battery"`
	Bulbs     CarCheatSheetBulbs   `json:"bulbs"`
	UpdatedAt *string              `json:"updatedAt,omitempty"`
}

func NormalizeCarCheatSheet(sheet *CarCheatSheet) error {
	fields := []struct {
		field string
		value *string
	}{
		{"fluids.engineOil", &sheet.Fluids.EngineOil},
		{"fluids.transmission", &sheet.Fluids.Transmission},
		{"fluids.coolant", &sheet.Fluids.Coolant},
		{"fluids.brakeFluid", &sheet.Fluids.BrakeFluid},
		{"fluids.fuelTankLiters", &sheet.Fluids.FuelTankLiters},
		{"wheels.pressureFront", &sheet.Wheels.PressureFront},
		{"wheels.pressureRear", &sheet.Wheels.PressureRear},
		{"wheels.pressureLoaded", &sheet.Wheels.PressureLoaded},
		{"wheels.lugTorqueNm", &sheet.Wheels.LugTorqueNm},
		{"wheels.fasteners", &sheet.Wheels.Fasteners},
		{"wipers.driver", &sheet.Wipers.Driver},
		{"wipers.passenger", &sheet.Wipers.Passenger},
		{"wipers.rear", &sheet.Wipers.Rear},
		{"wipers.mount", &sheet.Wipers.Mount},
		{"battery.capacityAh", &sheet.Battery.CapacityAh},
		{"battery.cca", &sheet.Battery.CCA},
		{"battery.type", &sheet.Battery.Type},
		{"battery.polarity", &sheet.Battery.Polarity},
		{"battery.dimensions", &sheet.Battery.Dimensions},
		{"bulbs.lowBeam", &sheet.Bulbs.LowBeam},
		{"bulbs.highBeam", &sheet.Bulbs.HighBeam},
		{"bulbs.fog", &sheet.Bulbs.Fog},
		{"bulbs.turnSignal", &sheet.Bulbs.TurnSignal},
	}
	for _, field := range fields {
		value, err := normalizeCarCheatSheetField(field.field, *field.value)
		if err != nil {
			return err
		}
		*field.value = value
	}
	switch sheet.Battery.Type {
	case "", "agm", "efb", "standard":
	default:
		return &ValidationError{"battery.type", "Выберите тип аккумулятора: AGM, EFB или обычный."}
	}
	return nil
}

func normalizeCarCheatSheetField(field, value string) (string, error) {
	if strings.ContainsFunc(value, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
	}) {
		return "", &ValidationError{field, "Введите текст в одну строку без управляющих символов."}
	}
	trimmed := strings.TrimSpace(value)
	if utf8.RuneCountInString(trimmed) > MaxCarCheatSheetFieldRunes {
		return "", &ValidationError{field, fmt.Sprintf("Максимальная длина — %d символов.", MaxCarCheatSheetFieldRunes)}
	}
	return trimmed, nil
}

var tankVolumePrefix = regexp.MustCompile(`^[0-9]+(?:[.,][0-9]+)?`)

func ParseTankVolumeLiters(raw string) *float64 {
	number := tankVolumePrefix.FindString(strings.TrimSpace(raw))
	liters, err := strconv.ParseFloat(strings.ReplaceAll(number, ",", "."), 64)
	if err != nil || liters <= 0 || liters > 300 {
		return nil
	}
	return &liters
}
