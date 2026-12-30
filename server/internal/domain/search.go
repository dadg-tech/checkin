package domain

import "math/big"

type SearchScope string

const (
	SearchAll         SearchScope = "all"
	SearchExpenses    SearchScope = "expenses"
	SearchServiceLogs SearchScope = "service_logs"
)

type SearchFilter struct {
	Query    string
	Category *Category
	From     string
	To       string
	Scope    SearchScope
	Limit    int
}

type SearchResult struct {
	Query               string       `json:"query"`
	Expenses            []Expense    `json:"expenses"`
	ServiceLogs         []ServiceLog `json:"serviceLogs"`
	TotalExpenseKopecks *big.Int     `json:"totalExpenseKopecks"`
}
