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

// Model year code order per ISO 3779 / 49 CFR 565.15. The 7th character selects
// the 1980-2009 (numeric) or 2010-2039 (alphabetic) cycle.
const vinYearCodes = "ABCDEFGHJKLMNPRSTVWXY123456789"

var vinWMIMakes = map[string]string{
	// BMW
	"WBA": "BMW", "WBS": "BMW", "WBY": "BMW", "WBX": "BMW", "5UX": "BMW", "5UM": "BMW", "5US": "BMW", "4US": "BMW",
	// Volkswagen Group
	"WVW": "Volkswagen", "WV1": "Volkswagen", "WV2": "Volkswagen", "1VW": "Volkswagen", "1V1": "Volkswagen",
	"3VW": "Volkswagen", "3VX": "Volkswagen", "XW8": "Volkswagen", "XW7": "Volkswagen", "WVG": "Volkswagen",
	"WAU": "Audi", "WA1": "Audi", "WUA": "Audi", "TRU": "Audi", "93A": "Audi",
	"TMB": "Škoda", "TMP": "Škoda",
	// Toyota / Lexus
	"JTD": "Toyota", "JTM": "Toyota", "JT2": "Toyota", "JT3": "Toyota", "JT4": "Toyota", "JTE": "Toyota",
	"4T1": "Toyota", "4T3": "Toyota", "5TD": "Toyota", "5TF": "Toyota", "SB1": "Toyota", "NMT": "Toyota",
	"JTH": "Lexus", "JTJ": "Lexus", "JT6": "Lexus", "JTB": "Lexus", "2T2": "Lexus", "58A": "Lexus",
	// Hyundai / Kia
	"KMH": "Hyundai", "KM8": "Hyundai", "KMJ": "Hyundai", "5NP": "Hyundai", "5NM": "Hyundai", "TMA": "Hyundai", "NLH": "Hyundai", "LBE": "Hyundai",
	"KNA": "Kia", "KND": "Kia", "KNM": "Kia", "KNJ": "Kia", "5XX": "Kia", "5XY": "Kia",
	// Mercedes
	"WDB": "Mercedes", "WDD": "Mercedes", "W1K": "Mercedes", "W1N": "Mercedes", "W1V": "Mercedes",
	"4JG": "Mercedes", "55S": "Mercedes", "WDC": "Mercedes", "WDF": "Mercedes",
	// Geely
	"L6T": "Geely", "LZE": "Geely", "LB3": "Geely", "Y4K": "Geely",
	// Chery
	"LVV": "Chery", "LFP": "Chery", "LVR": "Chery", "Y6D": "Chery",
	// Haval / Great Wall
	"LGW": "Haval", "LGD": "Haval", "LGU": "Haval",
	// Mazda
	"JM1": "Mazda", "JM3": "Mazda", "JMZ": "Mazda", "JM7": "Mazda", "3MZ": "Mazda", "4F4": "Mazda",
	// Nissan
	"JN1": "Nissan", "JN6": "Nissan", "JN8": "Nissan", "1N4": "Nissan", "1N6": "Nissan",
	"3N1": "Nissan", "5N1": "Nissan", "5N6": "Nissan", "SJN": "Nissan", "VSK": "Nissan", "Z8N": "Nissan",
	// Honda / Acura
	"1HG": "Honda", "2HG": "Honda", "3HG": "Honda", "2HK": "Honda", "1HT": "Honda",
	"JHM": "Honda", "JHL": "Honda", "5FN": "Honda", "5J6": "Honda", "SHH": "Honda", "19X": "Honda",
	"JH4": "Acura",
	// Subaru
	"JF1": "Subaru", "JF2": "Subaru", "JF4": "Subaru", "4S3": "Subaru", "4S4": "Subaru",
	// Volvo
	"YV1": "Volvo", "YV2": "Volvo", "YV4": "Volvo", "LYV": "Volvo", "7JR": "Volvo",
	// Lada / AvtoVAZ
	"XTA": "Lada", "XTT": "Lada", "X9L": "Lada", "X7L": "Lada", "X3L": "Lada",
}

// Explicit WMI country overrides take precedence over the first-character
// region table so European and Czech plants are reported accurately.
var vinWMICountries = map[string]string{
	"TMB": "Czech Republic", "TMP": "Czech Republic", "TMA": "Czech Republic",
	"TRU": "Hungary",
	"WVW": "Germany", "WVG": "Germany", "WV1": "Germany", "WV2": "Germany",
	"WAU": "Germany", "WA1": "Germany", "WUA": "Germany",
	"WBA": "Germany", "WBS": "Germany", "WBY": "Germany", "WBX": "Germany",
	"WDB": "Germany", "WDD": "Germany", "W1K": "Germany", "W1N": "Germany", "W1V": "Germany", "WDC": "Germany", "WDF": "Germany",
	"YV1": "Sweden", "YV2": "Sweden", "YV4": "Sweden",
	"LYV": "China", "7JR": "USA",
	"1VW": "USA", "1V1": "USA", "3VW": "Mexico", "3VX": "Mexico", "XW8": "Russia", "XW7": "Russia",
	"XTA": "Russia", "XTT": "Russia", "X9L": "Russia", "X7L": "Russia", "X3L": "Russia",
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

func usesNorthAmericanYearCycle(vin, expectedCheckDigit string) bool {
	switch vin[0] {
	case '1', '2', '3', '4', '5', '7':
		return true
	}
	return expectedCheckDigit != "" && expectedCheckDigit == string(vin[8])
}

func decodeModelYear(yearCode, seventh byte, northAmerican bool) (int, bool) {
	index := strings.IndexByte(vinYearCodes, yearCode)
	if index < 0 {
		return 0, false
	}
	// The 49 CFR 565.15 7th-character cycle only applies to North American
	// VINs. Other markets use the modern 2010-2039 cycle because position 7 is
	// part of the model designation there.
	start := 2010
	if northAmerican && seventh >= '0' && seventh <= '9' {
		start = 1980
	}
	return start + index, true
}

// DecodeVIN validates format and resolves the WMI make, country and model year
// using the 7th-character year-cycle rule. The North American check digit is
// reported as a boolean because many valid European VINs use a filler in
// position 9 instead of the checksum.
func DecodeVIN(raw string) (VINDecode, error) {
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
	country, ok := vinWMICountries[vin[:3]]
	if !ok {
		country = vinCountryByFirst[vin[0]]
	}
	year, ok := decodeModelYear(vin[9], vin[6], usesNorthAmericanYearCycle(vin, expected))
	if !ok {
		return VINDecode{}, &ValidationError{Field: "vin", Message: "Не удалось определить год выпуска по 10-му символу VIN."}
	}
	return VINDecode{
		VIN: vin, WMI: vin[:3], CheckDigit: actual,
		CheckDigitValid: expected != "" && expected == actual,
		Make:            vinWMIMakes[vin[:3]],
		Country:         country,
		ModelYear:       year,
		ModelYearCode:   string(vin[9]),
	}, nil
}
