package domain

import (
	"strings"
	"unicode"
	"unicode/utf8"
)

// BenchmarkCohort is the normalized self-declared cohort key for anonymous
// cross-brand benchmarks. Cohort membership is not a verified vehicle identity.
type BenchmarkCohort struct {
	Make       string
	Model      string
	Generation string
	YearBand   string
	Engine     string
	FuelType   string
	Key        string
}

func normalizeBenchmarkField(field, value string, required bool) (string, error) {
	value = strings.ToLower(strings.Join(strings.Fields(strings.TrimSpace(value)), " "))
	if value == "" {
		if required {
			return "", &ValidationError{Field: field, Message: "Заполните обязательное поле группы бенчмарка."}
		}
		return "", nil
	}
	if utf8.RuneCountInString(value) > 60 {
		return "", &ValidationError{Field: field, Message: "Поле группы бенчмарка должно быть не длиннее 60 символов."}
	}
	for _, r := range value {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && r != ' ' && r != '.' && r != '_' && r != '-' && r != '+' {
			return "", &ValidationError{Field: field, Message: "Поле группы бенчмарка содержит недопустимые символы."}
		}
	}
	return value, nil
}

// NormalizeBenchmarkCohort validates the tuple (make, model,
// generation/year_band, engine/fuel_type) and derives its stable cohort key.
func NormalizeBenchmarkCohort(makeName, model, generation, yearBand, engine, fuelType string) (BenchmarkCohort, error) {
	var c BenchmarkCohort
	var err error
	if c.Make, err = normalizeBenchmarkField("make", makeName, true); err != nil {
		return c, err
	}
	if c.Model, err = normalizeBenchmarkField("model", model, true); err != nil {
		return c, err
	}
	if c.Generation, err = normalizeBenchmarkField("generation", generation, false); err != nil {
		return c, err
	}
	if c.YearBand, err = normalizeBenchmarkField("yearBand", yearBand, false); err != nil {
		return c, err
	}
	if c.Engine, err = normalizeBenchmarkField("engine", engine, false); err != nil {
		return c, err
	}
	if c.FuelType, err = normalizeBenchmarkField("fuelType", fuelType, false); err != nil {
		return c, err
	}
	// Keep every positional field, including empty optional slots. An explicit
	// delimiter prevents distinct tuples from collapsing into the same cohort.
	c.Key = strings.Join([]string{c.Make, c.Model, c.Generation, c.YearBand, c.Engine, c.FuelType}, "|")
	return c, nil
}
