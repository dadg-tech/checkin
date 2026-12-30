package domain

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"unicode"
)

type CSVImportRowError struct {
	Field   string `json:"field,omitempty"`
	Row     int    `json:"row"`
	Message string `json:"message"`
}

type CSVImportResult struct {
	Imported int `json:"imported"`
	Skipped  int `json:"skipped"`
}

const RublesPattern = `((?:\d{1,3}(?:\p{Zs}\d{3})+|\d+)(?:[.,]\d{1,2})?)`

// ParseRublesToKopecks parses a decimal ruble amount strictly into integer kopecks without floats.
func ParseRublesToKopecks(raw string) (Kopecks, error) {
	cleaned := strings.TrimSpace(raw)
	cleaned = strings.TrimSuffix(cleaned, "₽")
	cleaned = strings.TrimSpace(cleaned)
	var b strings.Builder
	for _, r := range cleaned {
		if unicode.IsSpace(r) || r == '\u00A0' || r == '_' {
			continue
		}
		if r == ',' {
			b.WriteByte('.')
			continue
		}
		b.WriteRune(r)
	}
	normalized := b.String()
	if normalized == "" {
		return 0, &ValidationError{"amount", "Укажите сумму больше нуля."}
	}
	if strings.HasPrefix(normalized, "-") || strings.HasPrefix(normalized, "+") {
		return 0, &ValidationError{"amount", "Сумма должна быть положительным числом."}
	}
	parts := strings.Split(normalized, ".")
	if len(parts) > 2 {
		return 0, &ValidationError{"amount", "Некорректный формат суммы."}
	}
	wholeStr := parts[0]
	fracStr := ""
	if len(parts) == 2 {
		fracStr = parts[1]
	}
	if wholeStr == "" && fracStr == "" {
		return 0, &ValidationError{"amount", "Укажите сумму больше нуля."}
	}
	if wholeStr == "" {
		wholeStr = "0"
	}
	if len(fracStr) > 2 {
		return 0, &ValidationError{"amount", "Сумма может содержать не более двух знаков после запятой."}
	}
	for _, r := range wholeStr {
		if r < '0' || r > '9' {
			return 0, &ValidationError{"amount", "Некорректный формат суммы."}
		}
	}
	for _, r := range fracStr {
		if r < '0' || r > '9' {
			return 0, &ValidationError{"amount", "Некорректный формат суммы."}
		}
	}
	for len(fracStr) < 2 {
		fracStr += "0"
	}
	whole, err := strconv.ParseInt(wholeStr, 10, 64)
	if err != nil || whole > (math.MaxInt64-99)/100 {
		return 0, &ValidationError{"amount", "Сумма слишком большая."}
	}
	frac, err := strconv.ParseInt(fracStr, 10, 64)
	if err != nil {
		return 0, &ValidationError{"amount", "Некорректный формат суммы."}
	}
	total := whole*100 + frac
	if total <= 0 {
		return 0, &ValidationError{"amount", "Сумма должна быть больше нуля."}
	}
	return Kopecks(total), nil
}

// FormatRublesCSV formats exact integer kopecks as a plain decimal string (e.g. "3200.50").
func FormatRublesCSV(k Kopecks) string {
	val := int64(k)
	sign := ""
	if val < 0 {
		sign = "-"
		val = -val
	}
	return fmt.Sprintf("%s%d.%02d", sign, val/100, val%100)
}

// FormatLitersCSV formats integer milliliters as a decimal string without trailing zeros.
func FormatLitersCSV(ml *int64) string {
	if ml == nil {
		return ""
	}
	whole := *ml / 1000
	frac := *ml % 1000
	if frac == 0 {
		return strconv.FormatInt(whole, 10)
	}
	s := fmt.Sprintf("%d.%03d", whole, frac)
	return strings.TrimRight(s, "0")
}
