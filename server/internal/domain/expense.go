package domain

import (
	"math"
	"strings"
	"time"
	"unicode/utf8"
)

type TankStatus string

const (
	TankFull    TankStatus = "full"
	TankPartial TankStatus = "partial"
	TankUnknown TankStatus = "unknown"
)

func (s TankStatus) Valid() bool {
	return s == TankFull || s == TankPartial || s == TankUnknown
}

func tankStatusFromFull(full bool) TankStatus {
	if full {
		return TankFull
	}
	return TankPartial
}

func ValidateTankChange(full *bool, status *TankStatus) error {
	if full != nil && status != nil && *full != (*status == TankFull) {
		return &ValidationError{Field: "tankStatus", Message: "Состояние бака не совпадает с признаком полного бака."}
	}
	return nil
}

// ApplyTankChange reconciles the legacy flag and explicit status for a fuel
// entry. A false flag alone means partial, but also agrees with explicit unknown.
// An empty status falls back to the flag during NormalizeExpense.
func (e *Expense) ApplyTankChange(full *bool, status *TankStatus) error {
	if err := ValidateTankChange(full, status); err != nil {
		return err
	}
	if full != nil {
		e.IsFullTank = *full
		e.TankStatus = tankStatusFromFull(*full)
	}
	if status != nil {
		e.TankStatus = *status
		if *status != "" {
			e.IsFullTank = *status == TankFull
		}
	}
	return nil
}

type DatePrecision string

const (
	DateDay   DatePrecision = "day"
	DateMonth DatePrecision = "month"
)

func (p DatePrecision) Valid() bool {
	return p == DateDay || p == DateMonth
}

type LineItemKind string

const (
	LineItemPart     LineItemKind = "part"
	LineItemWork     LineItemKind = "work"
	LineItemMaterial LineItemKind = "material"
	LineItemOther    LineItemKind = "other"
)

type ExpenseLineItem struct {
	Kind             string   `json:"kind"`
	Name             string   `json:"name"`
	Quantity         float64  `json:"quantity"`
	Unit             string   `json:"unit,omitempty"`
	UnitPriceKopecks *Kopecks `json:"unitPriceKopecks,omitempty"`
	AmountKopecks    Kopecks  `json:"amountKopecks"`
}

func (item *ExpenseLineItem) normalize() error {
	item.Kind = strings.ToLower(strings.TrimSpace(item.Kind))
	switch item.Kind {
	case "", "other":
		item.Kind = string(LineItemOther)
	case "part", "parts", "запчасть", "запчасти":
		item.Kind = string(LineItemPart)
	case "work", "works", "service", "работа", "работы":
		item.Kind = string(LineItemWork)
	case "material", "materials", "материал", "материалы":
		item.Kind = string(LineItemMaterial)
	default:
		return &ValidationError{"lineItems", "Укажите тип позиции: part, work, material или other."}
	}
	item.Name = strings.TrimSpace(item.Name)
	if item.Name == "" {
		return &ValidationError{"lineItems", "Укажите название каждой позиции расхода."}
	}
	if err := ValidateLength("lineItems", item.Name, 200); err != nil {
		return err
	}
	item.Unit = strings.TrimSpace(item.Unit)
	if err := ValidateLength("lineItems", item.Unit, 20); err != nil {
		return err
	}
	if math.IsNaN(item.Quantity) || math.IsInf(item.Quantity, 0) {
		return &ValidationError{"lineItems", "Укажите количество позиции."}
	}
	if item.Quantity == 0 {
		item.Quantity = 1
	}
	if item.Quantity < 0 || item.Quantity > 1_000_000 {
		return &ValidationError{"lineItems", "Количество должно быть положительным числом."}
	}
	if item.UnitPriceKopecks != nil && *item.UnitPriceKopecks < 0 {
		return &ValidationError{"lineItems", "Цена позиции не может быть отрицательной."}
	}
	if item.AmountKopecks <= 0 && item.UnitPriceKopecks != nil && *item.UnitPriceKopecks > 0 {
		item.AmountKopecks = Kopecks(math.Round(item.Quantity * float64(*item.UnitPriceKopecks)))
	}
	if item.AmountKopecks <= 0 {
		return &ValidationError{"lineItems", "Укажите положительную сумму каждой позиции."}
	}
	return nil
}

type ExpenseLink struct {
	Type       string `json:"type"`
	TargetType string `json:"targetType"`
	TargetID   int64  `json:"targetId,omitempty"`
	TargetKey  string `json:"targetKey,omitempty"`
}

var expenseLinkTargets = map[string]bool{
	"expense": true, "service_log": true, "work_order": true, "attachment": true,
	"part": true, "line_item": true, "document": true, "supply": true,
	"inspection": true, "symptom": true, "tire_set": true, "external": true,
}

func (link *ExpenseLink) normalize() error {
	link.Type = strings.ToLower(strings.TrimSpace(link.Type))
	link.TargetType = strings.ToLower(strings.TrimSpace(link.TargetType))
	if link.TargetType == "" {
		return &ValidationError{"links", "Укажите тип связанной записи."}
	}
	if len(link.TargetType) > 20 || !expenseLinkTargets[link.TargetType] {
		return &ValidationError{"links", "Укажите допустимый тип связанной записи."}
	}
	if link.Type == "" {
		link.Type = link.TargetType
	}
	if utf8.RuneCountInString(link.Type) > 40 {
		return &ValidationError{"links", "Тип связи не должен превышать 40 символов."}
	}
	link.TargetKey = strings.TrimSpace(link.TargetKey)
	if link.TargetType == "part" || link.TargetType == "tire_set" {
		if link.TargetID != 0 || link.TargetKey == "" || len(link.TargetKey) > 128 {
			return &ValidationError{"links", "Укажите ключ детали или сезон комплекта шин."}
		}
		return nil
	}
	if link.TargetID <= 0 || link.TargetKey != "" {
		return &ValidationError{"links", "Укажите положительный идентификатор связанной записи."}
	}
	return nil
}

func NormalizeExpense(e *Expense) error {
	e.Subcategory = strings.TrimSpace(e.Subcategory)
	if err := ValidateLength("subcategory", e.Subcategory, 60); err != nil {
		return err
	}
	if e.Source == "" {
		e.Source = Manual
	}
	if !e.Source.Valid() {
		return &ValidationError{"source", "Укажите допустимый источник расхода."}
	}
	precision := e.DatePrecision
	if precision == "" {
		if len(e.Date) == 7 {
			precision = DateMonth
		} else {
			precision = DateDay
		}
	}
	if !precision.Valid() {
		return &ValidationError{"datePrecision", "Укажите точность даты: day или month."}
	}
	if precision == DateMonth {
		date := strings.TrimSpace(e.Date)
		if len(date) == 10 {
			if _, err := time.Parse(time.DateOnly, date); err != nil {
				return &ValidationError{"date", "Укажите дату в формате ГГГГ-ММ или ГГГГ-ММ-ДД."}
			}
			date = date[:7]
		}
		month, err := time.Parse("2006-01", date)
		if err != nil || len(date) != 7 || month.Year() <= 0 || month.Format("2006-01") != date {
			return &ValidationError{"date", "Укажите месяц в формате ГГГГ-ММ."}
		}
		e.Date = date + "-01"
	} else {
		e.Date = strings.TrimSpace(e.Date)
		if err := ValidateDate("date", e.Date); err != nil {
			return err
		}
	}
	e.DatePrecision = precision

	if e.Category == Fuel {
		status := e.TankStatus
		if status == "" {
			status = tankStatusFromFull(e.IsFullTank)
		}
		if !status.Valid() {
			return &ValidationError{"tankStatus", "Укажите состояние бака: full, partial или unknown."}
		}
		e.TankStatus = status
		e.IsFullTank = status == TankFull
	} else {
		if e.TankStatus != "" && e.TankStatus != TankFull {
			return &ValidationError{"tankStatus", "Состояние бака относится только к заправке."}
		}
		e.TankStatus = TankFull
		e.IsFullTank = true
	}

	if e.ExternalTransactionID != nil {
		value := strings.TrimSpace(*e.ExternalTransactionID)
		if err := ValidateLength("externalTransactionId", value, 200); err != nil {
			return err
		}
		if strings.ContainsAny(value, "\r\n\x00") {
			return &ValidationError{"externalTransactionId", "Укажите идентификатор банковской операции без переводов строк."}
		}
		if value == "" {
			e.ExternalTransactionID = nil
		} else {
			e.ExternalTransactionID = &value
		}
	}

	e.OFDFiscalKey = strings.TrimSpace(e.OFDFiscalKey)
	if err := ValidateLength("ofdFiscalKey", e.OFDFiscalKey, 120); err != nil {
		return err
	}
	if strings.ContainsAny(e.OFDFiscalKey, "\r\n\x00") {
		return &ValidationError{"ofdFiscalKey", "Укажите фискальный ключ чека без переводов строк."}
	}

	if e.EnergyWh != nil && (*e.EnergyWh < 0 || *e.EnergyWh > 1_000_000_000) {
		return &ValidationError{"energyWh", "Укажите энергию зарядки от 0 до 1 000 000 000 Вт·ч."}
	}
	if e.ChargingType != nil {
		value := ChargingType(strings.ToLower(strings.TrimSpace(string(*e.ChargingType))))
		if value == "" {
			e.ChargingType = nil
		} else if !value.Valid() {
			return &ValidationError{"chargingType", "Укажите тип зарядки: home_day, home_night, dc_fast или ac_public."}
		} else {
			e.ChargingType = &value
		}
	}
	if e.BatterySoHPct != nil {
		value := *e.BatterySoHPct
		if math.IsNaN(value) || math.IsInf(value, 0) || value < 0 || value > 100 {
			return &ValidationError{"batterySohPct", "Укажите здоровье батареи от 0 до 100 %."}
		}
	}

	if len(e.LineItems) > 100 {
		return &ValidationError{"lineItems", "Укажите не более 100 позиций расхода."}
	}
	for i := range e.LineItems {
		if err := e.LineItems[i].normalize(); err != nil {
			return err
		}
	}
	e.LineItems = nonNilLineItems(e.LineItems)

	if e.RefundOfExpenseID != nil {
		if *e.RefundOfExpenseID == 0 {
			e.RefundOfExpenseID = nil
		} else if *e.RefundOfExpenseID < 0 || (e.ID > 0 && *e.RefundOfExpenseID == e.ID) {
			return &ValidationError{"refundOfExpenseId", "Укажите исходный расход для возврата."}
		}
	}
	e.RefundReason = strings.TrimSpace(e.RefundReason)
	if err := ValidateLength("refundReason", e.RefundReason, 500); err != nil {
		return err
	}
	if e.RefundOfExpenseID != nil && e.RefundReason == "" {
		return &ValidationError{"refundReason", "Укажите причину возврата."}
	}
	e.IsRefund = e.RefundOfExpenseID != nil

	if len(e.Links) > 100 {
		return &ValidationError{"links", "Укажите не более 100 связей расхода."}
	}
	seen := make(map[ExpenseLink]bool, len(e.Links))
	for i := range e.Links {
		if err := e.Links[i].normalize(); err != nil {
			return err
		}
		if seen[e.Links[i]] {
			return &ValidationError{"links", "Удалите повторяющуюся связь."}
		}
		seen[e.Links[i]] = true
	}
	e.Links = nonNilLinks(e.Links)
	return nil
}

func nonNilLineItems(items []ExpenseLineItem) []ExpenseLineItem {
	if items == nil {
		return []ExpenseLineItem{}
	}
	return items
}

func nonNilLinks(links []ExpenseLink) []ExpenseLink {
	if links == nil {
		return []ExpenseLink{}
	}
	return links
}
