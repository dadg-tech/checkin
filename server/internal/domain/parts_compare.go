package domain

import (
	"net/url"
	"strings"
	"unicode"
)

type PartQuoteKind string

const (
	PartQuoteOEM         PartQuoteKind = "oem"
	PartQuoteAftermarket PartQuoteKind = "aftermarket"
)

type PartPriceQuote struct {
	ID           int64         `json:"id"`
	PartPlanID   *string       `json:"partPlanId"`
	OEMNumber    string        `json:"oemNumber"`
	Brand        string        `json:"brand"`
	PartNumber   string        `json:"partNumber"`
	Kind         PartQuoteKind `json:"kind"`
	Seller       string        `json:"seller"`
	PriceKopecks int64         `json:"priceKopecks"`
	Currency     string        `json:"currency"`
	URL          string        `json:"url"`
	QuotedOn     string        `json:"quotedOn"`
	CreatedAt    string        `json:"createdAt"`
}

type PartQuoteInput struct {
	PartPlanID   *string       `json:"partPlanId"`
	OEMNumber    string        `json:"oemNumber"`
	Brand        string        `json:"brand"`
	PartNumber   string        `json:"partNumber"`
	Kind         PartQuoteKind `json:"kind"`
	Seller       string        `json:"seller"`
	PriceKopecks int64         `json:"priceKopecks"`
	Currency     string        `json:"currency"`
	URL          string        `json:"url"`
	QuotedOn     string        `json:"quotedOn"`
}

type PartCrossRef struct {
	ID           int64  `json:"id"`
	OEMNumber    string `json:"oemNumber"`
	AnalogBrand  string `json:"analogBrand"`
	AnalogNumber string `json:"analogNumber"`
	Note         string `json:"note"`
	CreatedAt    string `json:"createdAt"`
}

type PartCrossRefInput struct {
	OEMNumber    string `json:"oemNumber"`
	AnalogBrand  string `json:"analogBrand"`
	AnalogNumber string `json:"analogNumber"`
	Note         string `json:"note"`
}

// PartQuoteComparison is the best OEM vs best aftermarket quote for one OEM
// number in the car ledger currency. SavingsMinor is positive when the best
// aftermarket quote is cheaper than the best OEM quote.
type PartQuoteComparison struct {
	OEMNumber       string          `json:"oemNumber"`
	Currency        string          `json:"currency"`
	BestOEM         *PartPriceQuote `json:"bestOem"`
	BestAftermarket *PartPriceQuote `json:"bestAftermarket"`
	SavingsMinor    *int64          `json:"savingsMinor"`
}

func NormalizePartNumber(value string) string {
	return strings.ToUpper(strings.Join(strings.Fields(value), " "))
}

func cleanPartLine(field, value string, max int, required bool) (string, error) {
	value = strings.TrimSpace(value)
	if strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return "", &ValidationError{Field: field, Message: "Укажите значение в одну строку."}
	}
	value = strings.Join(strings.Fields(value), " ")
	if required && value == "" {
		return "", &ValidationError{Field: field, Message: "Обязательное поле не заполнено."}
	}
	if err := ValidateLength(field, value, max); err != nil {
		return "", err
	}
	return value, nil
}

func validatePartLink(value string) error {
	if value == "" {
		return nil
	}
	parsed, err := url.Parse(value)
	if err != nil || len(value) > 2048 || parsed.Scheme != "https" || parsed.Hostname() == "" ||
		parsed.User != nil || strings.ContainsAny(value, " \\") || strings.IndexFunc(value, unicode.IsControl) >= 0 {
		return &ValidationError{Field: "url", Message: "Укажите ссылку на товар с https:// без логина и пароля."}
	}
	return nil
}

// Normalize trims, normalizes case and validates a quote. An empty currency is
// allowed for the caller to fill from the car ledger currency.
func (in *PartQuoteInput) Normalize(today string) error {
	var err error
	if in.OEMNumber, err = cleanPartLine("oemNumber", in.OEMNumber, 80, true); err != nil {
		return err
	}
	in.OEMNumber = NormalizePartNumber(in.OEMNumber)
	if in.Brand, err = cleanPartLine("brand", in.Brand, 80, false); err != nil {
		return err
	}
	if in.PartNumber, err = cleanPartLine("partNumber", in.PartNumber, 80, true); err != nil {
		return err
	}
	if in.Seller, err = cleanPartLine("seller", in.Seller, 120, false); err != nil {
		return err
	}
	if in.Kind != PartQuoteOEM && in.Kind != PartQuoteAftermarket {
		return &ValidationError{Field: "kind", Message: "Выберите тип детали: oem или aftermarket."}
	}
	if in.PriceKopecks <= 0 || in.PriceKopecks > int64(MaxExpectedAmountKopecks) {
		return &ValidationError{Field: "priceKopecks", Message: "Укажите цену в копейках больше нуля."}
	}
	in.Currency = strings.ToUpper(strings.TrimSpace(in.Currency))
	if in.Currency != "" && !SupportedCurrency(in.Currency) {
		return &ValidationError{Field: "currency", Message: "Выберите поддерживаемую валюту."}
	}
	in.URL = strings.TrimSpace(in.URL)
	if err := validatePartLink(in.URL); err != nil {
		return err
	}
	in.QuotedOn = strings.TrimSpace(in.QuotedOn)
	if in.QuotedOn == "" {
		in.QuotedOn = today
	}
	if err := ValidateDate("quotedOn", in.QuotedOn); err != nil {
		return err
	}
	if in.PartPlanID != nil {
		plan := strings.TrimSpace(*in.PartPlanID)
		if plan == "" {
			in.PartPlanID = nil
		} else {
			if strings.IndexFunc(plan, unicode.IsControl) >= 0 {
				return &ValidationError{Field: "partPlanId", Message: "Некорректный идентификатор детали плана."}
			}
			if err := ValidateLength("partPlanId", plan, 80); err != nil {
				return err
			}
			in.PartPlanID = &plan
		}
	}
	return nil
}

func (in *PartCrossRefInput) Normalize() error {
	var err error
	if in.OEMNumber, err = cleanPartLine("oemNumber", in.OEMNumber, 80, true); err != nil {
		return err
	}
	in.OEMNumber = NormalizePartNumber(in.OEMNumber)
	if in.AnalogBrand, err = cleanPartLine("analogBrand", in.AnalogBrand, 80, true); err != nil {
		return err
	}
	if in.AnalogNumber, err = cleanPartLine("analogNumber", in.AnalogNumber, 80, true); err != nil {
		return err
	}
	in.AnalogNumber = NormalizePartNumber(in.AnalogNumber)
	if in.Note, err = cleanPartLine("note", in.Note, 500, false); err != nil {
		return err
	}
	return nil
}

func betterPartQuote(candidate, current PartPriceQuote) bool {
	if candidate.PriceKopecks != current.PriceKopecks {
		return candidate.PriceKopecks < current.PriceKopecks
	}
	if candidate.QuotedOn != current.QuotedOn {
		return candidate.QuotedOn > current.QuotedOn
	}
	return candidate.ID > current.ID
}

// ComparePartQuotes picks the cheapest quote of each kind for the requested
// OEM number in the given ledger currency.
func ComparePartQuotes(quotes []PartPriceQuote, oemNumber, currency string) PartQuoteComparison {
	oem := NormalizePartNumber(oemNumber)
	currency = strings.ToUpper(strings.TrimSpace(currency))
	result := PartQuoteComparison{OEMNumber: oem, Currency: currency}
	for _, quote := range quotes {
		if NormalizePartNumber(quote.OEMNumber) != oem || strings.ToUpper(strings.TrimSpace(quote.Currency)) != currency {
			continue
		}
		copy := quote
		switch quote.Kind {
		case PartQuoteOEM:
			if result.BestOEM == nil || betterPartQuote(copy, *result.BestOEM) {
				result.BestOEM = &copy
			}
		case PartQuoteAftermarket:
			if result.BestAftermarket == nil || betterPartQuote(copy, *result.BestAftermarket) {
				result.BestAftermarket = &copy
			}
		}
	}
	if result.BestOEM != nil && result.BestAftermarket != nil {
		savings := result.BestOEM.PriceKopecks - result.BestAftermarket.PriceKopecks
		result.SavingsMinor = &savings
	}
	return result
}
