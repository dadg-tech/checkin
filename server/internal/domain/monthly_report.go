package domain

import "math/big"

// PeriodCoverage explains which odometer readings produced a period distance.
type PeriodCoverage struct {
	FromDate string `json:"fromDate,omitempty"`
	ToDate   string `json:"toDate,omitempty"`
	Complete bool   `json:"complete"`
}

// MonthlyFuel describes recorded fuel volume and completed full-tank intervals.
type MonthlyFuel struct {
	FillCount                 int64    `json:"fillCount"`
	MissingVolumeCount        int64    `json:"missingVolumeCount"`
	TotalLiters               float64  `json:"totalLiters"`
	ConsumptionLitersPer100Km *float64 `json:"consumptionLitersPer100Km,omitempty"`
	ConsumptionIntervals      int      `json:"consumptionIntervals"`
}

// MonthlyExpenseItem is one of the largest posted expenses in a month.
type MonthlyExpenseItem struct {
	ExpenseID     int64    `json:"expenseId"`
	Date          string   `json:"date"`
	Category      Category `json:"category"`
	AmountKopecks Kopecks  `json:"amountKopecks"`
	Comment       string   `json:"comment,omitempty"`
}

// MonthlyReportHistoryEntry is one month in the report history list.
type MonthlyReportHistoryEntry struct {
	Month        string   `json:"month"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	EntryCount   int64    `json:"entryCount"`
	Sent         bool     `json:"sent"`
}
