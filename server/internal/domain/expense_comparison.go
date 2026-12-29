package domain

import "reflect"

// SameAutomationFuel treats a missing date as the original request date,
// even when a retry arrives after midnight.
func SameAutomationFuel(a, b Expense) bool {
	if b.Date == "" {
		b.Date = a.Date
	}
	return SameExpenseFields(a, b)
}

func sameOptionalValue[T comparable](a, b *T) bool {
	return a == b || (a != nil && b != nil && *a == *b)
}

// SameExpenseFields compares the business payload, excluding identity, author
// and audit metadata. Line order matters, link order does not. Callers must
// check car scope and permissions separately.
func SameExpenseFields(a, b Expense) bool {
	_ = NormalizeExpense(&a)
	_ = NormalizeExpense(&b)
	return a.Date == b.Date && a.DatePrecision == b.DatePrecision && a.Category == b.Category &&
		LedgerCurrency(a.LedgerCurrency) == LedgerCurrency(b.LedgerCurrency) && sameOptionalValue(a.Exchange, b.Exchange) && a.Subcategory == b.Subcategory && a.Amount == b.Amount &&
		sameOptionalValue(a.LitersML, b.LitersML) && sameOptionalValue(a.OdometerKm, b.OdometerKm) &&
		a.IsFullTank == b.IsFullTank && a.TankStatus == b.TankStatus && a.MissedPrevious == b.MissedPrevious &&
		a.Comment == b.Comment && a.Source == b.Source &&
		sameOptionalValue(a.ExternalTransactionID, b.ExternalTransactionID) && a.OFDFiscalKey == b.OFDFiscalKey &&
		sameOptionalValue(a.EnergyWh, b.EnergyWh) && sameOptionalValue(a.ChargingType, b.ChargingType) &&
		sameOptionalValue(a.BatterySoHPct, b.BatterySoHPct) &&
		reflect.DeepEqual(a.LineItems, b.LineItems) &&
		sameOptionalValue(a.RefundOfExpenseID, b.RefundOfExpenseID) && a.RefundReason == b.RefundReason &&
		a.IsRefund == b.IsRefund && sameExpenseLinks(a.Links, b.Links)
}

func sameExpenseLinks(a, b []ExpenseLink) bool {
	if len(a) != len(b) {
		return false
	}
	counts := make(map[ExpenseLink]int, len(a))
	for _, link := range a {
		counts[link]++
	}
	for _, link := range b {
		if counts[link] == 0 {
			return false
		}
		counts[link]--
	}
	return true
}
