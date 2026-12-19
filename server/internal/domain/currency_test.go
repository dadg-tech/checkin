package domain

import "testing"

func TestExchangeValidation(t *testing.T) {
	for _, tc := range []struct {
		currency     string
		amount, rate int64
		total        Kopecks
		valid        bool
	}{
		{"USD", 1, 1499999, 1, true},
		{"USD", 1, 1500000, 2, true},
		{"USD", 1, 1500000, 1, false},
		{"USD", 10_000_000_000, 99_999_999_999_999, 1, false},
		{"USD", 10_000_000_000, 1_000_000, 10_000_000_000, true},
		{"USD", 1, 0, 1, false},
		{"USD", -1, 1_000_000, 1, false},
		{"RUB", 1, 1_000_000, 1, false},
		{"ZZZ", 1, 1_000_000, 1, false},
	} {
		e := Expense{Amount: tc.total, Exchange: &ExpenseExchange{Currency: tc.currency, AmountMinor: tc.amount, RateMicros: tc.rate}}
		if err := e.validateExchange(); (err == nil) != tc.valid {
			t.Errorf("%+v: %v", tc, err)
		}
	}
}
