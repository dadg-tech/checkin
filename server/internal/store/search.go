package store

import (
	"context"
	"database/sql"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"

	"github.com/georgysavva/scany/v2/sqlscan"

	"checkin/server/internal/domain"
)

func (s *ExpenseRepo) Search(ctx context.Context, filter domain.SearchFilter) (domain.SearchResult, error) {
	limit := filter.Limit
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	scope := filter.Scope
	if scope == "" {
		scope = domain.SearchAll
	}
	needle := strings.ToLower(strings.TrimSpace(filter.Query))

	result := domain.SearchResult{
		Query:               strings.TrimSpace(filter.Query),
		Expenses:            make([]domain.Expense, 0),
		ServiceLogs:         make([]domain.ServiceLog, 0),
		TotalExpenseKopecks: new(big.Int),
	}

	if scope == domain.SearchAll || scope == domain.SearchExpenses {
		expenses, err := s.searchExpenses(ctx, needle, filter.Category, filter.From, filter.To, limit)
		if err != nil {
			return result, err
		}
		result.Expenses = expenses
		for _, e := range expenses {
			amount := big.NewInt(int64(e.Amount))
			if e.RefundOfExpenseID != nil {
				amount.Neg(amount)
			}
			result.TotalExpenseKopecks.Add(result.TotalExpenseKopecks, amount)
		}
	}

	if (scope == domain.SearchAll || scope == domain.SearchServiceLogs) && filter.Category == nil {
		logs, err := s.searchServiceLogs(ctx, needle, filter.From, filter.To, limit)
		if err != nil {
			return result, err
		}
		result.ServiceLogs = logs
	}

	return result, nil
}

func (s *ExpenseRepo) searchExpenses(ctx context.Context, needle string, category *domain.Category, from, to string, limit int) ([]domain.Expense, error) {
	where, args := carDatePredicate(s.scope.CarID, "e.car_id", "e.entry_date", from, to)
	if category != nil {
		where = append(where, "e.category = ?")
		args = append(args, *category)
	}

	query := "SELECT " + expenseSelectCols(s.isPG()) + " FROM expenses e"
	query += " WHERE " + strings.Join(where, " AND ")
	query += " ORDER BY e.entry_date DESC, e.id DESC"

	rows, err := s.DB.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	rowScanner := sqlscan.NewRowScanner(rows)
	items := make([]domain.Expense, 0, limit)
	for rows.Next() {
		var row expenseRow
		if err := rowScanner.Scan(&row); err != nil {
			return nil, err
		}
		e, err := row.toDomain()
		if err != nil {
			return nil, err
		}
		if needle != "" && !expenseMatchesQuery(e, needle) {
			continue
		}
		items = append(items, e)
		if limit > 0 && len(items) >= limit {
			break
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return items, nil
}

func expenseMatchesQuery(e domain.Expense, needle string) bool {
	if strings.Contains(strings.ToLower(e.Comment), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(domain.CategoryLabelRU(e.Category)), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(string(e.Category)), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(e.Subcategory), needle) {
		return true
	}
	for _, item := range e.LineItems {
		if strings.Contains(strings.ToLower(item.Name), needle) {
			return true
		}
	}
	if strings.Contains(e.Date, needle) {
		return true
	}
	if strings.Contains(domain.FormatRublesCSV(e.Amount), needle) || strings.Contains(strconv.FormatInt(int64(e.Amount)/100, 10), needle) {
		return true
	}
	if e.OdometerKm != nil && strings.Contains(strconv.FormatInt(*e.OdometerKm, 10), needle) {
		return true
	}
	return false
}

func (s *ExpenseRepo) searchServiceLogs(ctx context.Context, needle, from, to string, limit int) ([]domain.ServiceLog, error) {
	where, args := carDatePredicate(s.scope.CarID, "sl.car_id", "sl.done_date", from, to)

	query := "SELECT " + logSelectCols(s.isPG()) + " FROM service_logs sl"
	query += " WHERE " + strings.Join(where, " AND ")
	query += " ORDER BY sl.done_date DESC, sl.id DESC"

	return queryMatchingItems(ctx, s.DB, func(row scanner) (domain.ServiceLog, error) {
		return scanServiceLogWithCount(row)
	}, []domain.ServiceLog{}, func(item domain.ServiceLog) bool {
		return needle == "" || serviceLogMatchesQuery(item, needle)
	}, limit, query, args...)
}

func serviceLogMatchesQuery(l domain.ServiceLog, needle string) bool {
	for _, supply := range l.Supplies {
		if strings.Contains(strings.ToLower(supply.Name), needle) {
			return true
		}
	}
	if strings.Contains(strings.ToLower(l.Title), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(l.Comment), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(domain.ServiceLogKindLabelRU(l.Kind)), needle) {
		return true
	}
	if strings.Contains(strings.ToLower(string(l.Kind)), needle) {
		return true
	}
	if strings.Contains(l.DoneDate, needle) {
		return true
	}
	if l.Amount != nil && (strings.Contains(domain.FormatRublesCSV(*l.Amount), needle) || strings.Contains(strconv.FormatInt(int64(*l.Amount)/100, 10), needle)) {
		return true
	}
	if l.OdometerKm != nil && strings.Contains(strconv.FormatInt(*l.OdometerKm, 10), needle) {
		return true
	}
	return false
}

type periodBucket struct {
	totals     domain.PeriodTotals
	byCategory map[domain.Category]*catAccum
}

type catAccum struct {
	total *big.Int
	count int64
}

func (s *ExpenseRepo) CompareExpenses(ctx context.Context, from, to, compareFrom, compareTo string, categoryFilter *domain.Category) (domain.CompareResult, error) {
	tx, err := s.DB.BeginTx(ctx, &sql.TxOptions{ReadOnly: true})
	if err != nil {
		return domain.CompareResult{}, err
	}
	defer tx.Rollback()

	cur, err := queryPeriodBucket(ctx, tx, s.scope.CarID, from, to, categoryFilter)
	if err != nil {
		return domain.CompareResult{}, err
	}
	prev, err := queryPeriodBucket(ctx, tx, s.scope.CarID, compareFrom, compareTo, categoryFilter)
	if err != nil {
		return domain.CompareResult{}, err
	}

	delta := new(big.Int).Sub(cur.totals.TotalKopecks, prev.totals.TotalKopecks)
	res := domain.CompareResult{
		Current:        cur.totals,
		Previous:       prev.totals,
		DeltaKopecks:   delta,
		DeltaPercent:   domain.DeltaPercent(delta, prev.totals.TotalKopecks),
		CategoryFilter: categoryFilter,
	}

	res.ByCategory = comparePeriodCategories(cur, prev)
	return res, nil
}

func comparePeriodCategories(cur, prev periodBucket) []domain.CategoryComparison {
	comparisons := make([]domain.CategoryComparison, 0)
	seen := make(map[domain.Category]struct{})
	for c := range cur.byCategory {
		seen[c] = struct{}{}
	}
	for c := range prev.byCategory {
		seen[c] = struct{}{}
	}

	for c := range seen {
		curTotal := new(big.Int)
		var curCount int64
		if b, ok := cur.byCategory[c]; ok {
			curTotal.Set(b.total)
			curCount = b.count
		}
		prevTotal := new(big.Int)
		var prevCount int64
		if b, ok := prev.byCategory[c]; ok {
			prevTotal.Set(b.total)
			prevCount = b.count
		}
		catDelta := new(big.Int).Sub(curTotal, prevTotal)
		comparisons = append(comparisons, domain.CategoryComparison{
			Category:        c,
			CurrentKopecks:  curTotal,
			PreviousKopecks: prevTotal,
			DeltaKopecks:    catDelta,
			DeltaPercent:    domain.DeltaPercent(catDelta, prevTotal),
			CurrentCount:    curCount,
			PreviousCount:   prevCount,
		})
	}

	sort.Slice(comparisons, func(i, j int) bool {
		a, b := comparisons[i], comparisons[j]
		if cmp := a.CurrentKopecks.Cmp(b.CurrentKopecks); cmp != 0 {
			return cmp > 0
		}
		if cmp := a.PreviousKopecks.Cmp(b.PreviousKopecks); cmp != 0 {
			return cmp > 0
		}
		return a.Category < b.Category
	})

	return comparisons
}

func queryPeriodBucket(ctx context.Context, tx *sql.Tx, carID domain.CarID, from, to string, categoryFilter *domain.Category) (periodBucket, error) {
	bucket := periodBucket{
		totals: domain.PeriodTotals{
			From:         from,
			To:           to,
			TotalKopecks: new(big.Int),
		},
		byCategory: make(map[domain.Category]*catAccum),
	}
	query := "SELECT category, amount_kopecks, liters_ml, refund_of_expense_id IS NOT NULL FROM expenses WHERE car_id = ? AND entry_date BETWEEN ? AND ?"
	args := []any{carID, from, to}
	if categoryFilter != nil {
		query += " AND category = ?"
		args = append(args, *categoryFilter)
	}
	rows, err := tx.QueryContext(ctx, query, args...)
	if err != nil {
		return bucket, err
	}
	defer rows.Close()

	var totalML big.Int
	for rows.Next() {
		var cat domain.Category
		var amount domain.Kopecks
		var ml *int64
		var refund bool
		if err = rows.Scan(&cat, &amount, &ml, &refund); err != nil {
			return bucket, fmt.Errorf("scan compare period: %w", err)
		}
		if refund {
			amount = -amount
		}
		k := big.NewInt(int64(amount))
		bucket.totals.TotalKopecks.Add(bucket.totals.TotalKopecks, k)
		bucket.totals.EntryCount++
		if cat == domain.Fuel && !refund {
			bucket.totals.FuelCount++
			if ml != nil {
				totalML.Add(&totalML, big.NewInt(*ml))
			}
		}
		acc := bucket.byCategory[cat]
		if acc == nil {
			acc = &catAccum{total: new(big.Int)}
			bucket.byCategory[cat] = acc
		}
		acc.total.Add(acc.total, k)
		acc.count++
	}
	if err = rows.Err(); err != nil {
		return bucket, err
	}
	bucket.totals.TotalLiters, _ = new(big.Rat).SetFrac(&totalML, big.NewInt(1000)).Float64()
	return bucket, nil
}

func (s *ExpenseRepo) ExpensesForExport(ctx context.Context, month, from, to string, category *domain.Category) ([]domain.Expense, error) {
	return expensesForExport(ctx, s.DB, s.isPG(), s.scope.CarID, month, from, to, category)
}

func expensesForExport(ctx context.Context, db rowsQuerier, pg bool, carID domain.CarID, month, from, to string, category *domain.Category) ([]domain.Expense, error) {
	if month != "" {
		from, to = "", ""
	}
	where, args := carDatePredicate(carID, "car_id", "entry_date", from, to)
	if month != "" {
		where = append(where, "entry_date BETWEEN ? AND ?")
		args = append(args, month+"-01", month+"-31")
	}
	if category != nil {
		where = append(where, "category = ?")
		args = append(args, *category)
	}
	query := "SELECT " + expenseSelectCols(pg) + " FROM expenses e"
	query += " WHERE " + strings.Join(where, " AND ")
	query += " ORDER BY e.entry_date DESC, e.id DESC"

	return scanAllExpenses(ctx, db, query, args...)
}

func carDatePredicate(carID domain.CarID, carColumn, dateColumn, from, to string) ([]string, []any) {
	where := []string{carColumn + " = ?"}
	args := []any{carID}
	if from != "" {
		where = append(where, dateColumn+" >= ?")
		args = append(args, from)
	}
	if to != "" {
		where = append(where, dateColumn+" <= ?")
		args = append(args, to)
	}
	return where, args
}
