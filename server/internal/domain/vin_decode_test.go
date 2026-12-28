package domain_test

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func testVIN(wmi, yearCode string) string {
	raw := []byte(wmi + "3B110" + "0" + yearCode + "A" + "123456")
	digit := domain.VINCheckDigit(string(raw))
	if digit == "" {
		panic("invalid test VIN")
	}
	raw[8] = digit[0]
	return string(raw)
}

func TestVINDecodeWMIYearAndCheckDigit(t *testing.T) {
	t.Parallel()
	cases := []struct {
		wmi, make, country, yearCode string
		year                         int
	}{
		{"WBA", "BMW", "Germany", "S", 2025},
		{"WVW", "Volkswagen", "Germany", "P", 2023},
		{"WAU", "Audi", "Germany", "Y", 2000},
		{"TMB", "Skoda", "Europe", "1", 2001},
		{"JTD", "Toyota", "Japan", "S", 2025},
		{"JTH", "Lexus", "Japan", "T", 2026},
		{"KMH", "Hyundai", "South Korea", "R", 2024},
		{"KNA", "Kia", "South Korea", "P", 2023},
		{"WDB", "Mercedes", "Germany", "A", 2010},
		{"L6T", "Geely", "China", "N", 2022},
		{"LVV", "Chery", "China", "M", 2021},
		{"LGW", "Haval", "China", "L", 2020},
		{"JM1", "Mazda", "Japan", "K", 2019},
		{"JN1", "Nissan", "Japan", "J", 2018},
		{"JHM", "Honda", "Japan", "H", 2017},
		{"JF1", "Subaru", "Japan", "G", 2016},
		{"YV1", "Volvo", "Sweden/Finland", "F", 2015},
		{"XTA", "Lada", "Russia", "E", 2014},
	}
	for _, tc := range cases {
		vin := testVIN(tc.wmi, tc.yearCode)
		decoded, err := domain.DecodeVIN(" "+vin+" ", 2026)
		if err != nil {
			t.Fatalf("%s decode: %v", tc.wmi, err)
		}
		if decoded.VIN != vin || decoded.WMI != tc.wmi || decoded.Make != tc.make ||
			decoded.Country != tc.country || decoded.ModelYear != tc.year ||
			decoded.ModelYearCode != tc.yearCode || !decoded.CheckDigitValid ||
			decoded.CheckDigit != domain.VINCheckDigit(vin) {
			t.Fatalf("%s decode = %+v", vin, decoded)
		}
	}
	for _, vin := range []string{"1M8GDM9AXKP042788", "JH4KA7561PC008269"} {
		decoded, err := domain.DecodeVIN(vin, 2026)
		if err != nil || !decoded.CheckDigitValid {
			t.Fatalf("known valid %s = %+v, %v", vin, decoded, err)
		}
	}
	known, err := domain.DecodeVIN("1M8GDM9AXKP042788", 2026)
	if err != nil || known.WMI != "1M8" || known.Country != "USA" || known.ModelYear != 2019 || known.CheckDigit != "X" {
		t.Fatalf("known decode = %+v, %v", known, err)
	}
	honda, err := domain.DecodeVIN("JH4KA7561PC008269", 2026)
	if err != nil || honda.Make != "Honda" || honda.Country != "Japan" || honda.ModelYear != 2023 {
		t.Fatalf("honda decode = %+v, %v", honda, err)
	}
}

func TestVINDecodeValidation(t *testing.T) {
	t.Parallel()
	valid := testVIN("WBA", "S")
	badCheck := []byte(valid)
	if badCheck[8] == '0' {
		badCheck[8] = '1'
	} else {
		badCheck[8] = '0'
	}
	for _, tc := range []struct {
		name, vin string
	}{
		{"short", "WBA3B11000A12345"},
		{"forbidden letter", "WBA3B11I00A123456"},
		{"bad check digit", string(badCheck)},
		{"invalid year code", string([]byte(valid[:9])[0:9]) + "0" + valid[10:]},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := domain.DecodeVIN(tc.vin, 2026)
			var validation *domain.ValidationError
			if !errors.As(err, &validation) || validation.Field != "vin" {
				t.Fatalf("decode %q error = %v", tc.vin, err)
			}
		})
	}
	if got := domain.VINCheckDigit("short"); got != "" {
		t.Fatalf("short check digit = %q", got)
	}
	if got := domain.VINCheckDigit("1M8GDM9AXKP042788"); got != "X" {
		t.Fatalf("known check digit = %q", got)
	}
}
