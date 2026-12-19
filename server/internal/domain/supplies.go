package domain

import "strings"

type SupplyLocation string
type SupplyUnit string

const (
	SupplyGarage      SupplyLocation = "garage"
	SupplyTrunk       SupplyLocation = "trunk"
	SupplyPieces      SupplyUnit     = "pcs"
	SupplyMilliliters SupplyUnit     = "ml"
)

type Supply struct {
	ID           int64          `json:"id"`
	Name         string         `json:"name"`
	Location     SupplyLocation `json:"location"`
	Unit         SupplyUnit     `json:"unit"`
	Quantity     int64          `json:"quantity"`
	PurchaseDate string         `json:"purchaseDate"`
	ExpenseID    *int64         `json:"expenseId"`
}

type CreateSupplyInput struct {
	Name         string         `json:"name"`
	Location     SupplyLocation `json:"location"`
	Unit         SupplyUnit     `json:"unit"`
	Quantity     int64          `json:"quantity"`
	PurchaseDate string         `json:"purchaseDate"`
	Amount       *Kopecks       `json:"amountKopecks"`
}

type SupplyUse struct {
	SupplyID int64 `json:"supplyId"`
	Quantity int64 `json:"quantity"`
}

type UsedSupply struct {
	SupplyUse
	Name     string         `json:"name"`
	Location SupplyLocation `json:"location"`
	Unit     SupplyUnit     `json:"unit"`
}

func (input CreateSupplyInput) Validate() error {
	if strings.TrimSpace(input.Name) == "" {
		return &ValidationError{"name", "Введите название запаса."}
	}
	if err := ValidateLength("name", input.Name, 120); err != nil {
		return err
	}
	if input.Location != SupplyGarage && input.Location != SupplyTrunk {
		return &ValidationError{"location", "Выберите гараж или багажник."}
	}
	if input.Unit != SupplyPieces && input.Unit != SupplyMilliliters {
		return &ValidationError{"unit", "Выберите штуки или миллилитры."}
	}
	if input.Quantity < 1 || input.Quantity > 9999999 {
		return &ValidationError{"quantity", "Укажите целое число от 1 до 9999999."}
	}
	if err := ValidateDate("purchaseDate", input.PurchaseDate); err != nil {
		return err
	}
	if input.PurchaseDate > MaxClientToday() {
		return &ValidationError{"purchaseDate", "Дата покупки не может быть в будущем."}
	}
	if input.Amount != nil && *input.Amount <= 0 {
		return &ValidationError{"amountKopecks", "Сумма в копейках должна быть целым числом больше нуля."}
	}
	return nil
}
