package fxrates

import (
	"bytes"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math/big"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// Quote is one official rate as published by a source. RateMicros is quote
// currency units per one base currency unit in millionths.
type Quote struct {
	Date       string
	Base       string
	Quote      string
	RateMicros int64
	Source     string
	FetchedAt  time.Time
}

const maxBodyBytes = 1 << 20

type cbrValCurs struct {
	XMLName xml.Name    `xml:"ValCurs"`
	Date    string      `xml:"Date,attr"`
	Valutes []cbrValute `xml:"Valute"`
}

type cbrValute struct {
	CharCode string `xml:"CharCode"`
	Nominal  string `xml:"Nominal"`
	Value    string `xml:"Value"`
}

// ParseCBR parses the CBR daily XML. Each row is RUB per one unit of the
// listed currency; Value is for Nominal units. fallbackDate is used when the
// document omits its publication date.
func ParseCBR(r io.Reader, fallbackDate string) ([]Quote, error) {
	var doc cbrValCurs
	decoder := xml.NewDecoder(io.LimitReader(r, maxBodyBytes))
	decoder.CharsetReader = cbrCharsetReader
	if err := decoder.Decode(&doc); err != nil {
		return nil, fmt.Errorf("parse cbr xml: %w", err)
	}
	date := cbrDate(doc.Date)
	if date == "" {
		date = fallbackDate
	}
	if date == "" {
		return nil, errors.New("parse cbr xml: missing date")
	}
	quotes := make([]Quote, 0, len(doc.Valutes))
	for _, valute := range doc.Valutes {
		code := strings.ToUpper(strings.TrimSpace(valute.CharCode))
		if code == "" {
			continue
		}
		nominal, err := strconv.ParseInt(strings.TrimSpace(valute.Nominal), 10, 64)
		if err != nil || nominal <= 0 {
			continue
		}
		value, ok := parseDecimalRat(valute.Value)
		if !ok {
			continue
		}
		rate := new(big.Rat).Quo(value, new(big.Rat).SetInt64(nominal))
		micros, ok := ratToMicros(rate)
		if !ok {
			continue
		}
		quotes = append(quotes, Quote{Date: date, Base: code, Quote: "RUB", RateMicros: micros, Source: "cbr"})
	}
	return quotes, nil
}

type ecbEnvelope struct {
	Cubes []ecbCube `xml:"Cube>Cube"`
}

type ecbCube struct {
	Time  string    `xml:"time,attr"`
	Rates []ecbRate `xml:"Cube"`
}

type ecbRate struct {
	Currency string `xml:"currency,attr"`
	Rate     string `xml:"rate,attr"`
}

// ParseECB parses the ECB daily XML. Each row is units of the listed currency
// per one EUR.
func ParseECB(r io.Reader) ([]Quote, error) {
	var envelope ecbEnvelope
	if err := xml.NewDecoder(io.LimitReader(r, maxBodyBytes)).Decode(&envelope); err != nil {
		return nil, fmt.Errorf("parse ecb xml: %w", err)
	}
	for _, cube := range envelope.Cubes {
		date := strings.TrimSpace(cube.Time)
		if date == "" {
			continue
		}
		if _, err := time.Parse("2006-01-02", date); err != nil {
			continue
		}
		quotes := make([]Quote, 0, len(cube.Rates))
		for _, rate := range cube.Rates {
			code := strings.ToUpper(strings.TrimSpace(rate.Currency))
			if code == "" || code == "EUR" {
				continue
			}
			value, ok := parseDecimalRat(rate.Rate)
			if !ok {
				continue
			}
			micros, ok := ratToMicros(value)
			if !ok {
				continue
			}
			quotes = append(quotes, Quote{Date: date, Base: "EUR", Quote: code, RateMicros: micros, Source: "ecb"})
		}
		return quotes, nil
	}
	return nil, errors.New("parse ecb xml: missing date")
}

// cbrCharsetReader decodes the windows-1251 CBR document; only ASCII fields
// are consumed, so Cyrillic names are mapped or replaced without loss.
func cbrCharsetReader(charset string, input io.Reader) (io.Reader, error) {
	switch strings.ToLower(strings.TrimSpace(charset)) {
	case "windows-1251", "cp1251":
		data, err := io.ReadAll(input)
		if err != nil {
			return nil, err
		}
		return bytes.NewReader(decodeCP1251(data)), nil
	default:
		return nil, fmt.Errorf("unsupported charset %q", charset)
	}
}

func decodeCP1251(data []byte) []byte {
	var out strings.Builder
	out.Grow(len(data) * 2)
	for _, b := range data {
		switch {
		case b < utf8.RuneSelf:
			out.WriteByte(b)
		case b >= 0xC0:
			out.WriteRune(rune(b-0xC0) + 0x0410)
		case b == 0xA8:
			out.WriteRune(0x0401)
		case b == 0xB8:
			out.WriteRune(0x0451)
		default:
			out.WriteByte('?')
		}
	}
	return []byte(out.String())
}

func cbrDate(raw string) string {
	parsed, err := time.Parse("02.01.2006", strings.TrimSpace(raw))
	if err != nil {
		return ""
	}
	return parsed.Format("2006-01-02")
}

func parseDecimalRat(raw string) (*big.Rat, bool) {
	text := strings.ReplaceAll(strings.TrimSpace(raw), " ", "")
	text = strings.ReplaceAll(text, ",", ".")
	if text == "" {
		return nil, false
	}
	value, ok := new(big.Rat).SetString(text)
	if !ok || value.Sign() <= 0 {
		return nil, false
	}
	return value, true
}

func ratToMicros(value *big.Rat) (int64, bool) {
	if value == nil || value.Sign() <= 0 {
		return 0, false
	}
	scaled := new(big.Rat).Mul(value, big.NewRat(1_000_000, 1))
	rounded := roundHalfUp(scaled.Num(), scaled.Denom())
	if !rounded.IsInt64() {
		return 0, false
	}
	micros := rounded.Int64()
	return micros, micros > 0
}

// roundHalfUp rounds a positive rational num/den to the nearest integer.
func roundHalfUp(num, den *big.Int) *big.Int {
	twice := big.NewInt(2)
	numerator := new(big.Int).Mul(num, twice)
	numerator.Add(numerator, den)
	denominator := new(big.Int).Mul(den, twice)
	return new(big.Int).Quo(numerator, denominator)
}
