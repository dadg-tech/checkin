package domain_test

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func testVIN(wmi string, seventh, yearCode byte) string {
	raw := []byte(wmi + "3B1" + string(seventh) + "10" + string(yearCode) + "A123456")
	digit := domain.VINCheckDigit(string(raw))
	if digit == "" {
		panic("invalid test VIN")
	}
	raw[8] = digit[0]
	return string(raw)
}

func TestVINDecodeWMIYearCycleAndCheckDigit(t *testing.T) {
	t.Parallel()
	cases := []struct {
		wmi           string
		seventh       byte
		make, country string
		yearCode      byte
		year          int
	}{
		{"WBA", 'A', "BMW", "Germany", 'S', 2025},
		{"WVW", 'A', "Volkswagen", "Germany", 'P', 2023},
		{"WAU", 'A', "Audi", "Germany", 'S', 2025},
		{"TMB", 'A', "Škoda", "Czech Republic", 'T', 2026},
		{"JTD", 'A', "Toyota", "Japan", 'S', 2025},
		{"JTH", 'A', "Lexus", "Japan", 'T', 2026},
		{"KMH", 'A', "Hyundai", "South Korea", 'R', 2024},
		{"KNA", 'A', "Kia", "South Korea", 'P', 2023},
		{"LBE", 'A', "Hyundai", "China", 'N', 2022},
		{"WDB", 'A', "Mercedes", "Germany", 'A', 2010},
		{"L6T", 'A', "Geely", "China", 'N', 2022},
		{"LVV", 'A', "Chery", "China", 'M', 2021},
		{"LGW", 'A', "Haval", "China", 'L', 2020},
		{"JM1", 'A', "Mazda", "Japan", 'K', 2019},
		{"JN1", 'A', "Nissan", "Japan", 'J', 2018},
		{"JHM", 'A', "Honda", "Japan", 'H', 2017},
		{"JF1", 'A', "Subaru", "Japan", 'G', 2016},
		{"YV1", 'A', "Volvo", "Sweden", 'F', 2015},
		{"XTA", 'A', "Lada", "Russia", 'E', 2014},
	}
	for _, tc := range cases {
		vin := testVIN(tc.wmi, tc.seventh, tc.yearCode)
		decoded, err := domain.DecodeVIN(" " + vin + " ")
		if err != nil {
			t.Fatalf("%s decode: %v", vin, err)
		}
		if decoded.VIN != vin || decoded.WMI != tc.wmi || decoded.Make != tc.make ||
			decoded.Country != tc.country || decoded.ModelYear != tc.year ||
			decoded.ModelYearCode != string(tc.yearCode) || !decoded.CheckDigitValid ||
			decoded.CheckDigit != domain.VINCheckDigit(vin) {
			t.Fatalf("%s decode = %+v", vin, decoded)
		}
	}
	// For North American VINs the 7th character switches the 30-year cycle:
	// numeric 1980-2009, alphabetic 2010-2039. Year code P is 1993 or 2023.
	if decoded, err := domain.DecodeVIN(testVIN("1HG", '0', 'P')); err != nil || decoded.ModelYear != 1993 {
		t.Fatalf("numeric 7th char year = %+v, %v", decoded, err)
	}
	if decoded, err := domain.DecodeVIN(testVIN("1HG", 'A', 'P')); err != nil || decoded.ModelYear != 2023 {
		t.Fatalf("alphabetic 7th char year = %+v, %v", decoded, err)
	}
}

func TestVINDecodeKnownAndEuropeanNonChecksumVINs(t *testing.T) {
	t.Parallel()
	known, err := domain.DecodeVIN("1M8GDM9AXKP042788")
	if err != nil || known.WMI != "1M8" || known.Country != "USA" || known.ModelYear != 1989 ||
		known.CheckDigit != "X" || !known.CheckDigitValid {
		t.Fatalf("known decode = %+v, %v", known, err)
	}
	acura, err := domain.DecodeVIN("JH4KA7561PC008269")
	if err != nil || acura.WMI != "JH4" || acura.Make != "Acura" || acura.Country != "Japan" ||
		acura.ModelYear != 1993 || acura.CheckDigit != "1" || !acura.CheckDigitValid {
		t.Fatalf("acura decode = %+v, %v", acura, err)
	}
	// Valid European VIN with a Z filler in position 9 and no North American checksum.
	european, err := domain.DecodeVIN("WVWZZZ1JZXW000001")
	if err != nil || european.WMI != "WVW" || european.Make != "Volkswagen" ||
		european.Country != "Germany" || european.ModelYear != 2029 ||
		european.CheckDigit != "Z" || european.CheckDigitValid {
		t.Fatalf("european decode = %+v, %v", european, err)
	}
}

func TestVINDecodeValidation(t *testing.T) {
	t.Parallel()
	valid := testVIN("WBA", 'A', 'S')
	badCheck := []byte(valid)
	if badCheck[8] == '0' {
		badCheck[8] = '1'
	} else {
		badCheck[8] = '0'
	}
	decoded, err := domain.DecodeVIN(string(badCheck))
	if err != nil || decoded.CheckDigitValid {
		t.Fatalf("bad check digit decode = %+v, %v; want success with checkDigitValid=false", decoded, err)
	}
	badYear := []byte(valid)
	badYear[9] = 'U'
	for _, tc := range []struct {
		name, vin string
	}{
		{"short", "WBA3B11000A12345"},
		{"forbidden letter", "WBA3B11I00A123456"},
		{"invalid year code", string(badYear)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := domain.DecodeVIN(tc.vin)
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

func TestDecodeVINEuropeanMarketYearCycle(t *testing.T) {
	t.Parallel()
	// European-market Passat: position 7 belongs to the model designation, so a
	// numeric character must not move the year code into the 1980-2009 cycle.
	decoded, err := domain.DecodeVIN("WVWZZZ3CZCE131258")
	if err != nil || decoded.WMI != "WVW" || decoded.Make != "Volkswagen" ||
		decoded.Country != "Germany" || decoded.ModelYear != 2012 ||
		decoded.ModelYearCode != "C" || decoded.CheckDigit != "Z" || decoded.CheckDigitValid {
		t.Fatalf("european market decode = %+v, %v", decoded, err)
	}
}

func TestDecodeVINNorthAmericanYearCycle(t *testing.T) {
	t.Parallel()
	pre := testVIN("1HG", '7', 'K')
	decoded, err := domain.DecodeVIN(pre)
	if err != nil || decoded.ModelYear != 1989 {
		t.Fatalf("pre-2010 NA VIN %s = %+v, %v", pre, decoded, err)
	}
	post := testVIN("1HG", 'A', 'P')
	decoded, err = domain.DecodeVIN(post)
	if err != nil || decoded.ModelYear != 2023 {
		t.Fatalf("post-2010 NA VIN %s = %+v, %v", post, decoded, err)
	}
}

func TestDecodeVINVolvoWMICountries(t *testing.T) {
	t.Parallel()
	china, err := domain.DecodeVIN("LYV402FK0GB089801")
	if err != nil || china.WMI != "LYV" || china.Make != "Volvo" ||
		china.Country != "China" || china.ModelYear != 2016 {
		t.Fatalf("LYV decode = %+v, %v", china, err)
	}
	usa, err := domain.DecodeVIN(testVIN("7JR", 'A', 'G'))
	if err != nil || usa.WMI != "7JR" || usa.Make != "Volvo" || usa.Country != "USA" || usa.ModelYear != 2016 {
		t.Fatalf("7JR decode = %+v, %v", usa, err)
	}
	sweden, err := domain.DecodeVIN(testVIN("YV4", 'A', 'G'))
	if err != nil || sweden.Make != "Volvo" || sweden.Country != "Sweden" || sweden.ModelYear != 2016 {
		t.Fatalf("YV4 decode = %+v, %v", sweden, err)
	}
}
