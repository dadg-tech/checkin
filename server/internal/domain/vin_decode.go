package domain

import (
	"strings"
)

// VINDecode is the pure ISO 3779 interpretation of a 17-character VIN.
type VINDecode struct {
	VIN             string `json:"vin"`
	WMI             string `json:"wmi"`
	Make            string `json:"make"`
	Country         string `json:"country"`
	ModelYear       int    `json:"modelYear"`
	ModelYearCode   string `json:"modelYearCode"`
	CheckDigit      string `json:"checkDigit"`
	CheckDigitValid bool   `json:"checkDigitValid"`
}

var vinTranslation = map[byte]int{
	'0': 0, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7, '8': 8, '9': 9,
	'A': 1, 'B': 2, 'C': 3, 'D': 4, 'E': 5, 'F': 6, 'G': 7, 'H': 8,
	'J': 1, 'K': 2, 'L': 3, 'M': 4, 'N': 5, 'P': 7, 'R': 9,
	'S': 2, 'T': 3, 'U': 4, 'V': 5, 'W': 6, 'X': 7, 'Y': 8, 'Z': 9,
}

var vinWeights = [17]int{8, 7, 6, 5, 4, 3, 2, 10, 0, 9, 8, 7, 6, 5, 4, 3, 2}

// Model year code order per ISO 3779, repeated every 30 years starting 1980.
const vinYearCodes = "ABCDEFGHJKLMNPRSTVWXY123456789"

var vinWMIMakes = map[string]string{
	// BMW
	"WBA": "BMW", "WBS": "BMW", "WBY": "BMW", "WBX": "BMW", "5UX": "BMW", "5UM": "BMW", "5US": "BMW", "4US": "BMW",
	// Volkswagen Group
	"WVW": "Volkswagen", "WV1": "Volkswagen", "WV2": "Volkswagen", "1VW": "Volkswagen", "1V1": "Volkswagen",
	"3VW": "Volkswagen", "3VX": "Volkswagen", "XW8": "Volkswagen", "XW7": "Volkswagen", "WVG": "Volkswagen",
	"WAU": "Audi", "WA1": "Audi", "WUA": "Audi", "TRU": "Audi", "93A": "Audi",
	"TMB": "Skoda", "TMP": "Skoda",
	// Toyota / Lexus
	"JTD": "Toyota", "JTM": "Toyota", "JT2": "Toyota", "JT3": "Toyota", "JT4": "Toyota", "JTE": "Toyota",
	"4T1": "Toyota", "4T3": "Toyota", "5TD": "Toyota", "5TF": "Toyota", "SB1": "Toyota", "NMT": "Toyota",
	"JTH": "Lexus", "JTJ": "Lexus", "JT6": "Lexus", "JTB": "Lexus", "2T2": "Lexus", "58A": "Lexus",
	// Hyundai / Kia
	"KMH": "Hyundai", "KM8": "Hyundai", "KMJ": "Hyundai", "5NP": "Hyundai", "5NM": "Hyundai", "TMA": "Hyundai", "NLH": "Hyundai",
	"KNA": "Kia", "KND": "Kia", "KNM": "Kia", "KNJ": "Kia", "5XX": "Kia", "5XY": "Kia",
	// Mercedes
	"WDB": "Mercedes", "WDD": "Mercedes", "W1K": "Mercedes", "W1N": "Mercedes", "W1V": "Mercedes",
	"4JG": "Mercedes", "55S": "Mercedes", "WDC": "Mercedes", "WDF": "Mercedes",
	// Geely
	"L6T": "Geely", "LZE": "Geely", "LBE": "Geely", "LB3": "Geely", "Y4K": "Geely",
	// Chery
	"LVV": "Chery", "LFP": "Chery", "LVR": "Chery", "Y6D": "Chery",
	// Haval / Great Wall
	"LGW": "Haval", "LGD": "Haval", "LGU": "Haval",
	// Mazda
	"JM1": "Mazda", "JM3": "Mazda", "JMZ": "Mazda", "JM7": "Mazda", "3MZ": "Mazda", "4F4": "Mazda",
	// Nissan
	"JN1": "Nissan", "JN6": "Nissan", "JN8": "Nissan", "1N4": "Nissan", "1N6": "Nissan",
	"3N1": "Nissan", "5N1": "Nissan", "5N6": "Nissan", "SJN": "Nissan", "VSK": "Nissan", "Z8N": "Nissan",
	// Honda
	"1HG": "Honda", "2HG": "Honda", "3HG": "Honda", "2HK": "Honda", "1HT": "Honda",
	"JHM": "Honda", "JHL": "Honda", "JH4": "Honda", "5FN": "Honda", "5J6": "Honda", "SHH": "Honda", "19X": "Honda",
	// Subaru
	"JF1": "Subaru", "JF2": "Subaru", "JF4": "Subaru", "4S3": "Subaru", "4S4": "Subaru",
	// Volvo
	"YV1": "Volvo", "YV2": "Volvo", "YV4": "Volvo", "LYV": "Volvo", "7JR": "Volvo",
	// Lada / AvtoVAZ
	"XTA": "Lada", "XTT": "Lada", "X9L": "Lada", "X7L": "Lada", "X3L": "Lada",
}

var vinCountryByFirst = map[byte]string{
	'1': "USA", '4': "USA", '5': "USA", '2': "Canada", '3': "Mexico",
	'6': "Australia", '7': "New Zealand", '8': "South America", '9': "South America",
	'A': "South Africa", 'B': "Africa", 'C': "Africa", 'D': "Africa", 'E': "Africa",
	'F': "Africa", 'G': "Africa", 'H': "Africa",
	'J': "Japan", 'K': "South Korea", 'L': "China", 'M': "India", 'N': "Asia", 'P': "Asia", 'R': "Asia",
	'S': "United Kingdom", 'T': "Europe", 'U': "Europe", 'V': "Europe", 'W': "Germany",
	'X': "Russia", 'Y': "Sweden/Finland", 'Z': "Italy",
}

func validVINByte(b byte) bool {
	return b >= '0' && b <= '9' || b >= 'A' && b <= 'Z' && b != 'I' && b != 'O' && b != 'Q'
}

// VINCheckDigit computes the ISO 3779 check digit for a normalized 17-character
// VIN. It returns "X" when the remainder is 10.
func VINCheckDigit(vin string) string {
	if len(vin) != 17 {
		return ""
	}
	sum := 0
	for i := 0; i < 17; i++ {
		value, ok := vinTranslation[vin[i]]
		if !ok {
			return ""
		}
		sum += value * vinWeights[i]
	}
	remainder := sum % 11
	if remainder == 10 {
		return "X"
	}
	return string(rune('0' + remainder))
}

func decodeModelYear(code byte, currentYear int) (int, bool) {
	index := strings.IndexByte(vinYearCodes, code)
	if index < 0 {
		return 0, false
	}
	base := 1980 + index
	latest := base + 30
	limit := currentYear + 1
	switch {
	case latest <= limit:
		return latest, true
	case base <= limit:
		return base, true
	default:
		return base, true
	}
}

// DecodeVIN validates format and check digit, then resolves the WMI make,
// country and model year. currentYear disambiguates the 30-year year cycle.
func DecodeVIN(raw string, currentYear int) (VINDecode, error) {
	vin := strings.ToUpper(strings.TrimSpace(raw))
	if len(vin) != 17 {
		return VINDecode{}, &ValidationError{Field: "vin", Message: "Укажите VIN из 17 латинских букв и цифр."}
	}
	for i := 0; i < len(vin); i++ {
		if !validVINByte(vin[i]) {
			return VINDecode{}, &ValidationError{Field: "vin", Message: "VIN содержит недопустимые символы. Буквы I, O и Q не используются."}
		}
	}
	expected := VINCheckDigit(vin)
	actual := string(vin[8])
	decoded := VINDecode{
		VIN: vin, WMI: vin[:3], CheckDigit: actual,
		CheckDigitValid: expected == actual,
		Make:            vinWMIMakes[vin[:3]],
		Country:         vinCountryByFirst[vin[0]],
		ModelYearCode:   string(vin[9]),
	}
	year, ok := decodeModelYear(vin[9], currentYear)
	if !ok {
		return VINDecode{}, &ValidationError{Field: "vin", Message: "Не удалось определить год выпуска по 10-му символу VIN."}
	}
	decoded.ModelYear = year
	if !decoded.CheckDigitValid {
		return VINDecode{}, &ValidationError{Field: "vin", Message: "Контрольная цифра VIN не совпадает. Проверьте номер."}
	}
	return decoded, nil
}
