package domain

import "strings"

type TireSeason string

const (
	SummerTires TireSeason = "summer"
	WinterTires TireSeason = "winter"
)

func (s TireSeason) Valid() bool {
	return s == SummerTires || s == WinterTires
}

type TireSetDetails struct {
	Model             string  `json:"model"`
	Size              string  `json:"size"`
	PurchaseDate      *string `json:"purchaseDate"`
	PurchaseExpenseID *int64  `json:"purchaseExpenseId"`
	LifespanKm        *int64  `json:"lifespanKm"`
	StorageLocation   string  `json:"storageLocation"`
}

func (details *TireSetDetails) Validate() error {
	details.Model = strings.TrimSpace(details.Model)
	details.Size = strings.TrimSpace(details.Size)
	details.StorageLocation = strings.TrimSpace(details.StorageLocation)
	for _, field := range []struct {
		name  string
		value string
		max   int
	}{
		{"model", details.Model, 120},
		{"size", details.Size, 80},
		{"storageLocation", details.StorageLocation, 160},
	} {
		if err := ValidateLength(field.name, field.value, field.max); err != nil {
			return err
		}
	}
	if details.PurchaseExpenseID != nil {
		if *details.PurchaseExpenseID < 1 || details.PurchaseDate == nil {
			return &ValidationError{"purchaseExpenseId", "Выберите расход за день покупки шин."}
		}
		if details.LifespanKm == nil || *details.LifespanKm < 1 || *details.LifespanKm > 9999999 {
			return &ValidationError{"lifespanKm", "Укажите ресурс комплекта от 1 до 9 999 999 км."}
		}
	} else if details.LifespanKm != nil {
		return &ValidationError{"purchaseExpenseId", "Для расчёта износа выберите расход на покупку шин."}
	}
	if details.PurchaseDate != nil {
		return ValidateDate("purchaseDate", *details.PurchaseDate)
	}
	return nil
}

type TireSet struct {
	Season TireSeason `json:"season"`
	TireSetDetails
}

type TireChangeoverInput struct {
	Season     TireSeason `json:"season"`
	Date       string     `json:"date"`
	OdometerKm int64      `json:"odometerKm"`
}

func (c TireChangeoverInput) Validate() error {
	if !c.Season.Valid() {
		return &ValidationError{"season", "Выберите летний или зимний комплект."}
	}
	if err := ValidateDate("date", c.Date); err != nil {
		return err
	}
	if c.Date > MaxClientToday() {
		return &ValidationError{"date", "Переобувка не может быть в будущем."}
	}
	if c.OdometerKm < 1 || c.OdometerKm > 9999999 {
		return &ValidationError{"odometerKm", "Укажите целый пробег от 1 до 9999999 км."}
	}
	return nil
}

type TireChangeover struct {
	ID int64 `json:"id"`
	TireChangeoverInput
}

type Tires struct {
	Sets        []TireSet        `json:"sets"`
	Changeovers []TireChangeover `json:"changeovers"`
}
