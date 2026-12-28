package domain

import (
	"fmt"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MaxPassportEngineRunes     = 80
	MaxPassportEngineNumRunes  = 80
	MaxPassportTrimRunes       = 120
	MaxPassportColorRunes      = 60
	MaxPassportCountryRunes    = 80
	MaxPassportPriceKopecks    = Kopecks(1_000_000_000_000)
	MaxPassportInitialOdometer = int64(9_999_999)
)

type CarOwnership struct {
	PurchaseDate         string   `json:"purchaseDate"`
	PurchasePriceKopecks *Kopecks `json:"purchasePriceKopecks"`
	InitialOdometerKm    *int64   `json:"initialOdometerKm"`
	ReceivedDate         string   `json:"receivedDate"`
}

type CarPassport struct {
	VIN               string            `json:"vin"`
	Plate             string            `json:"plate"`
	Engine            string            `json:"engine"`
	EngineNumber      string            `json:"engineNumber"`
	Trim              string            `json:"trim"`
	Color             string            `json:"color"`
	ProductionDate    string            `json:"productionDate"`
	Country           string            `json:"country"`
	Ownership         CarOwnership      `json:"ownership"`
	InsurancePolicies []InsurancePolicy `json:"insurancePolicies"`
	Items             []CarPassportItem `json:"items"`
	TransparencyIndex TransparencyIndex `json:"transparencyIndex"`
}

type CarPassportItem struct {
	Key   string `json:"key"`
	Value string `json:"value"`
}

type CarPassportDetailsChanges struct {
	VIN            *string `json:"vin,omitempty"`
	Plate          *string `json:"plate,omitempty"`
	Engine         *string `json:"engine,omitempty"`
	EngineNumber   *string `json:"engineNumber,omitempty"`
	Trim           *string `json:"trim,omitempty"`
	Color          *string `json:"color,omitempty"`
	ProductionDate *string `json:"productionDate,omitempty"`
	Country        *string `json:"country,omitempty"`
}

func (p CarPassportDetailsChanges) Empty() bool {
	return p.VIN == nil && p.Plate == nil && p.Engine == nil && p.EngineNumber == nil &&
		p.Trim == nil && p.Color == nil && p.ProductionDate == nil && p.Country == nil
}

func NormalizeCarPassportDetails(p *CarPassportDetailsChanges) error {
	today := MaxClientToday()
	if p.VIN != nil {
		vin, err := normalizeVIN(*p.VIN)
		if err != nil {
			return err
		}
		p.VIN = &vin
	}
	for _, field := range []struct {
		field string
		value *string
		max   int
	}{
		{"plate", p.Plate, 24},
		{"engine", p.Engine, MaxPassportEngineRunes},
		{"engineNumber", p.EngineNumber, MaxPassportEngineNumRunes},
		{"trim", p.Trim, MaxPassportTrimRunes},
		{"color", p.Color, MaxPassportColorRunes},
		{"country", p.Country, MaxPassportCountryRunes},
	} {
		if field.value != nil {
			if err := normalizePassportLine(field.field, field.value, field.max); err != nil {
				return err
			}
		}
	}
	if p.ProductionDate != nil {
		if err := normalizePassportDate("productionDate", p.ProductionDate, today); err != nil {
			return err
		}
	}
	return nil
}

func NormalizeCarOwnership(o *CarOwnership) error {
	today := MaxClientToday()
	o.PurchaseDate = strings.TrimSpace(o.PurchaseDate)
	o.ReceivedDate = strings.TrimSpace(o.ReceivedDate)
	if o.PurchaseDate != "" {
		if err := ValidateDate("purchaseDate", o.PurchaseDate); err != nil {
			return err
		}
		if o.PurchaseDate > today {
			return &ValidationError{"purchaseDate", "Дата покупки не может быть в будущем."}
		}
	}
	if o.ReceivedDate != "" {
		if err := ValidateDate("receivedDate", o.ReceivedDate); err != nil {
			return err
		}
		if o.ReceivedDate > today {
			return &ValidationError{"receivedDate", "Дата получения не может быть в будущем."}
		}
	}
	if o.PurchaseDate != "" && o.ReceivedDate != "" && o.PurchaseDate > o.ReceivedDate {
		return &ValidationError{"receivedDate", "Дата получения не может быть раньше даты покупки."}
	}
	if o.PurchasePriceKopecks != nil && (*o.PurchasePriceKopecks <= 0 || *o.PurchasePriceKopecks > MaxPassportPriceKopecks) {
		return &ValidationError{"purchasePriceKopecks", "Укажите стоимость покупки в копейках — целое положительное число."}
	}
	if o.InitialOdometerKm != nil && (*o.InitialOdometerKm < 0 || *o.InitialOdometerKm > MaxPassportInitialOdometer) {
		return &ValidationError{"initialOdometerKm", "Укажите начальный пробег от 0 до 9999999 км."}
	}
	return nil
}

func normalizeVIN(value string) (string, error) {
	vin := strings.TrimSpace(value)
	if vin != "" && (len(vin) != 17 || strings.ContainsFunc(vin, func(r rune) bool {
		return r > unicode.MaxASCII || !strings.ContainsRune("0123456789ABCDEFGHJKLMNPRSTUVWXYZ", unicode.ToUpper(r))
	})) {
		return "", &ValidationError{"vin", "Укажите VIN из 17 латинских букв и цифр, без I, O и Q."}
	}
	return strings.ToUpper(vin), nil
}

func NormalizeCarPassport(passport *CarPassport) error {
	vin, err := normalizeVIN(passport.VIN)
	if err != nil {
		return err
	}
	passport.VIN = vin
	if len(passport.Items) > 12 {
		return &ValidationError{"items", "Добавьте не более 12 строк."}
	}
	for i := range passport.Items {
		item := &passport.Items[i]
		if err := normalizePassportText(i, "key", &item.Key, 40); err != nil {
			return err
		}
		if err := normalizePassportText(i, "value", &item.Value, 120); err != nil {
			return err
		}
		for _, previous := range passport.Items[:i] {
			if strings.EqualFold(item.Key, previous.Key) {
				return &ValidationError{fmt.Sprintf("items[%d].key", i), "Названия не должны повторяться."}
			}
		}
	}
	return nil
}

func normalizePassportText(row int, field string, value *string, max int) error {
	trimmed := strings.TrimSpace(*value)
	var message string
	switch {
	case strings.ContainsFunc(*value, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
	}):
		message = "Введите текст в одну строку без управляющих символов."
	case trimmed == "":
		message = "Заполните поле."
	case utf8.RuneCountInString(trimmed) > max:
		message = fmt.Sprintf("Максимальная длина — %d символов.", max)
	default:
		*value = trimmed
		return nil
	}
	return &ValidationError{fmt.Sprintf("items[%d].%s", row, field), message}
}

func normalizePassportLine(field string, value *string, max int) error {
	trimmed := strings.TrimSpace(*value)
	if strings.ContainsFunc(*value, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
	}) {
		return &ValidationError{field, "Введите текст в одну строку без управляющих символов."}
	}
	if utf8.RuneCountInString(trimmed) > max {
		return &ValidationError{field, fmt.Sprintf("Максимальная длина — %d символов.", max)}
	}
	*value = trimmed
	return nil
}

func normalizePassportDate(field string, value *string, today string) error {
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		*value = ""
		return nil
	}
	if err := ValidateDate(field, trimmed); err != nil {
		return err
	}
	if trimmed > today {
		return &ValidationError{field, "Дата не может быть в будущем."}
	}
	*value = trimmed
	return nil
}
