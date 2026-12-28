package domain

import (
	"fmt"
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

type ValidationError struct {
	Field   string
	Message string
}

func (e *ValidationError) Error() string {
	return e.Field + ": " + e.Message
}

func (c Category) Valid() bool {
	switch c {
	case Fuel, Service, Wash, Parking, Insurance, TireExpense, Other:
		return true
	}
	return false
}

func (s EntrySource) Valid() bool {
	switch s {
	case Manual, QR, Photo, Voice, Sber, Tbank, Alfa, VTB, Ozon, YandexPay, Raiffeisen, Notice, Bank:
		return true
	}
	return false
}

func ValidateDate(field, value string) error {
	if len(value) == len(time.DateOnly) {
		date, err := time.Parse(time.DateOnly, value)
		if err == nil && date.Year() > 0 && date.Format(time.DateOnly) == value {
			return nil
		}
	}
	return &ValidationError{field, "Укажите дату в формате ГГГГ-ММ-ДД."}
}

func ParseMonth(value string) (time.Time, error) {
	const layout = "2006-01"
	if len(value) == len(layout) {
		month, err := time.Parse(layout, value)
		if err == nil && month.Year() > 0 && month.Format(layout) == value {
			return month, nil
		}
	}
	return time.Time{}, &ValidationError{"month", "Укажите месяц в формате ГГГГ-ММ."}
}

func ValidateExpense(e Expense) error {
	return PrepareExpense(&e)
}

// PrepareExpense normalizes the record that will be written, then validates it.
func PrepareExpense(e *Expense) error {
	if err := e.validateExchange(); err != nil {
		return err
	}
	if err := NormalizeExpense(e); err != nil {
		return err
	}
	if !e.Category.Valid() {
		return &ValidationError{"category", "Выберите категорию расхода."}
	}
	if e.Amount <= 0 {
		return &ValidationError{"amountKopecks", "Сумма в копейках должна быть целым числом больше нуля."}
	}
	if e.DatePrecision == DateMonth {
		if len(e.Date) != 10 {
			return &ValidationError{"date", "Укажите месяц в формате ГГГГ-ММ."}
		}
	} else if err := ValidateDate("date", e.Date); err != nil {
		return err
	}
	if e.OdometerKm != nil && *e.OdometerKm <= 0 {
		return &ValidationError{"odometerKm", "Пробег должен быть целым числом больше нуля."}
	}
	if !e.Source.Valid() {
		return &ValidationError{"source", "Укажите допустимый источник расхода."}
	}
	if e.LitersML != nil && *e.LitersML <= 0 {
		return &ValidationError{"litersMl", "Объём должен быть положительным."}
	}
	if e.Category != Fuel && e.LitersML != nil {
		return &ValidationError{"category", "Объём топлива относится только к заправке."}
	}
	return ValidateLength("comment", e.Comment, 500)
}

func Milliliters(liters *float64) (*int64, error) {
	if liters == nil {
		return nil, nil
	}
	ml := math.Round(*liters * 1000)
	if math.IsNaN(ml) || ml < 1 || ml >= float64(math.MaxInt64) {
		return nil, &ValidationError{"liters", "Объём должен быть положительным и помещаться в целое число миллилитров."}
	}
	result := int64(ml)
	return &result, nil
}

func Liters(ml *int64) *float64 {
	if ml == nil {
		return nil
	}
	value := float64(*ml) / 1000
	return &value
}

func ValidateLength(field, value string, max int) error {
	if utf8.RuneCountInString(value) > max {
		return &ValidationError{field, fmt.Sprintf("Максимальная длина — %d символов.", max)}
	}
	return nil
}

func ValidateCar(c Car) error {
	if strings.TrimSpace(c.Name) == "" {
		return &ValidationError{"name", "Введите название автомобиля."}
	}
	for _, field := range []struct {
		name, value string
		max         int
	}{
		{"name", c.Name, 80},
		{"spec", c.Spec, 80},
		{"plate", c.Plate, 24},
	} {
		if err := ValidateLength(field.name, field.value, field.max); err != nil {
			return err
		}
	}
	if c.PhotoFocalY < 0 || c.PhotoFocalY > 100 {
		return &ValidationError{"photoFocalY", "Укажите положение фотографии от 0 до 100."}
	}
	if c.PhotoStyle != Cover && c.PhotoStyle != Studio {
		return &ValidationError{"photoStyle", "Выберите допустимый стиль фотографии."}
	}
	if c.Powertrain != "" && !c.Powertrain.Valid() {
		return &ValidationError{"powertrain", "Укажите тип силовой установки: ice, hybrid, phev или ev."}
	}
	if err := ValidateBatteryCapacityKwh(c.BatteryCapacityKwh); err != nil {
		return err
	}
	return nil
}

func ValidateReading(km int64, date string) error {
	if km <= 0 || km > 9999999 {
		return &ValidationError{"odometerKm", "Укажите целый пробег от 1 до 9999999 км."}
	}
	return ValidateDate("recordedDate", date)
}
