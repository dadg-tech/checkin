package domain

import (
	"math/big"
	"slices"
)

// All supported currencies have two minor digits. Omission means RUB for old clients.
func LedgerCurrency(code string) string {
	if code == "" {
		return "RUB"
	}
	return code
}

// LedgerCurrencies returns a fresh list of supported two-decimal ISO codes.
func LedgerCurrencies() []string {
	return []string{"RUB", "USD", "EUR", "GBP", "CNY", "KZT", "BYN", "GEL", "AMD", "TRY", "AED", "CAD", "AUD", "CHF", "PLN", "UAH", "INR", "BRL", "MXN"}
}

func SupportedCurrency(code string) bool {
	return slices.Contains(LedgerCurrencies(), code)
}

type ExpenseExchange struct {
	Currency    string `json:"currency"`
	AmountMinor int64  `json:"amountMinor"`
	RateMicros  int64  `json:"rateMicros"`
}

func (e Expense) validateExchange() error {
	base := LedgerCurrency(e.LedgerCurrency)
	if !SupportedCurrency(base) {
		return &ValidationError{"ledgerCurrency", "Выберите поддерживаемую валюту."}
	}
	x := e.Exchange
	if x == nil {
		return nil
	}
	if !SupportedCurrency(x.Currency) || x.Currency == base || x.AmountMinor <= 0 || x.AmountMinor > 10_000_000_000 ||
		x.RateMicros <= 0 || x.RateMicros >= 100_000_000_000_000 {
		return &ValidationError{"exchange", "Проверьте валюту, сумму и курс."}
	}
	// The intermediate product can exceed int64. Round half up exactly once.
	total := new(big.Int).Mul(big.NewInt(x.AmountMinor), big.NewInt(x.RateMicros))
	total.Add(total, big.NewInt(500_000)).Quo(total, big.NewInt(1_000_000))
	if !total.IsInt64() || total.Int64() != int64(e.Amount) || e.Amount > 10_000_000_000 {
		return &ValidationError{"exchange", "Сумма не соответствует указанному курсу."}
	}
	return nil
}
