package domain

import (
	"fmt"
	"math/big"
	"reflect"
	"time"
)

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

const MonthlyExpenseMonths = 12

type MonthlyExpensePoint struct {
	Month        string   `json:"month"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	EntryCount   int64    `json:"entryCount"`
}

type PeriodTotals struct {
	From         string   `json:"from"`
	To           string   `json:"to"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	EntryCount   int64    `json:"entryCount"`
	FuelCount    int64    `json:"fuelCount"`
	TotalLiters  float64  `json:"totalLiters"`
}

type CategoryComparison struct {
	Category        Category `json:"category"`
	CurrentKopecks  *big.Int `json:"currentKopecks"`
	PreviousKopecks *big.Int `json:"previousKopecks"`
	DeltaKopecks    *big.Int `json:"deltaKopecks"`
	DeltaPercent    *int64   `json:"deltaPercent"`
	CurrentCount    int64    `json:"currentCount"`
	PreviousCount   int64    `json:"previousCount"`
}

type CompareResult struct {
	Current        PeriodTotals         `json:"current"`
	Previous       PeriodTotals         `json:"previous"`
	DeltaKopecks   *big.Int             `json:"deltaKopecks"`
	DeltaPercent   *int64               `json:"deltaPercent"`
	CategoryFilter *Category            `json:"categoryFilter"`
	ByCategory     []CategoryComparison `json:"byCategory"`
}

// DeltaPercent computes rounded integer percentage change from previous to current using exact big.Int math.
// Returns nil when previous is zero.
func DeltaPercent(delta, previous *big.Int) *int64 {
	pct := ExactDeltaPercent(delta, previous)
	if pct == nil {
		return nil
	}
	value := pct.Int64()
	return &value
}

func ExactDeltaPercent(delta, previous *big.Int) *big.Int {
	if previous == nil || previous.Sign() == 0 {
		return nil
	}
	absDelta := new(big.Int).Abs(delta)
	absPrev := new(big.Int).Abs(previous)
	pct := roundedRatio(absDelta, 100, absPrev)
	if delta.Sign() < 0 {
		pct.Neg(pct)
	}
	return pct
}

// ComputeComparisonPeriod picks a natural preceding period for a validated [from, to] range.
func ComputeComparisonPeriod(from, to string) (string, string) {
	start, err1 := time.Parse(time.DateOnly, from)
	end, err2 := time.Parse(time.DateOnly, to)
	if err1 != nil || err2 != nil || end.Before(start) {
		return from, to
	}
	// Full calendar year -> previous calendar year
	if start.Month() == time.January && start.Day() == 1 &&
		end.Month() == time.December && end.Day() == 31 && start.Year() == end.Year() {
		return fmt.Sprintf("%04d-01-01", start.Year()-1), fmt.Sprintf("%04d-12-31", start.Year()-1)
	}
	// Full calendar month(s): starts on 1st and ends on last day of month -> same number of preceding calendar months
	nextDay := end.AddDate(0, 0, 1)
	if start.Day() == 1 && nextDay.Day() == 1 {
		months := (end.Year()-start.Year())*12 + int(end.Month()-start.Month()) + 1
		prevStart := start.AddDate(0, -months, 0)
		prevEnd := start.AddDate(0, 0, -1)
		return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
	}
	// Arbitrary range -> immediately preceding range of equal inclusive length
	days := int(end.Sub(start)/(24*time.Hour)) + 1
	prevEnd := start.AddDate(0, 0, -1)
	prevStart := prevEnd.AddDate(0, 0, -(days - 1))
	return prevStart.Format(time.DateOnly), prevEnd.Format(time.DateOnly)
}
