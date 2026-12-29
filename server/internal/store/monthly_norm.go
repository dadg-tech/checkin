package store

import (
	"context"
	"database/sql"
	"math/big"
	"slices"
	"time"

	"checkin/server/internal/domain"
)

// Use only completed calendar months with recurring spending. An empty month
// may be a gap in the journal. A single large bill cannot dominate the median.
func queryMonthlyNorm(ctx context.Context, tx *sql.Tx, pg bool, carID domain.CarID, start time.Time, summary domain.Summary) (*domain.MonthlyNorm, error) {
	rows, err := tx.QueryContext(ctx, paidWork(pg)+`
		SELECT substr(e.entry_date, 1, 7), e.category, e.amount_kopecks,
			sl.maintenance_item_id IS NOT NULL OR EXISTS (
				SELECT 1 FROM tire_sets t WHERE t.car_id = e.car_id AND t.purchase_expense_id = e.id
			),
			e.refund_of_expense_id IS NOT NULL,
			EXISTS (SELECT 1 FROM recurring_template_confirmations c
				JOIN expense_templates t ON t.id = c.template_id
				WHERE c.expense_id = COALESCE(e.refund_of_expense_id, e.id)
				  AND t.car_id = e.car_id AND t.recurrence_kind <> '')
		FROM expenses e
		LEFT JOIN paid_work sl ON sl.expense_id = e.id
		WHERE e.car_id = ?1 AND e.entry_date >= ?2 AND e.entry_date < ?3`,
		carID, start.AddDate(0, -24, 0).Format(time.DateOnly), start.AddDate(0, 1, 0).Format(time.DateOnly))
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type spending map[domain.Category]*big.Int
	add := func(bucket spending, key domain.Category, amount *big.Int) {
		if bucket[key] == nil {
			bucket[key] = new(big.Int)
		}
		bucket[key].Add(bucket[key], amount)
	}
	history := make(map[string]spending)
	budgetHistory := make(map[string]spending)
	replay := make(map[string]*big.Int)
	historyStart := start.AddDate(0, -12, 0).Format("2006-01")
	current := spending{}
	oneOff := new(big.Int)
	annual := new(big.Int)
	annualStart := start.AddDate(0, -11, 0).Format("2006-01")
	currentMonth := summary.Month
	for rows.Next() {
		var month string
		var category domain.Category
		var amount int64
		var linked, refund, scheduled bool
		if err := rows.Scan(&month, &category, &amount, &linked, &refund, &scheduled); err != nil {
			return nil, err
		}
		value := big.NewInt(amount)
		if refund {
			value.Neg(value)
		}
		switch domain.ClassifyExpense(category, linked) {
		case domain.CadenceRecurring:
			if month == currentMonth {
				add(current, category, value)
				continue
			}
			if replay[month] == nil {
				replay[month] = new(big.Int)
			}
			replay[month].Add(replay[month], value)
			if month < historyStart {
				continue
			}
			if history[month] == nil {
				history[month] = spending{}
				budgetHistory[month] = spending{}
			}
			add(history[month], "", value)
			add(history[month], category, value)
			if !scheduled {
				budgetCategory := domain.Category("")
				if category == domain.Fuel {
					budgetCategory = domain.Fuel
				}
				add(budgetHistory[month], budgetCategory, value)
			}
		case domain.CadenceAnnual:
			if month >= annualStart && month <= currentMonth {
				annual.Add(annual, value)
			}
			if month == currentMonth {
				oneOff.Add(oneOff, value)
			}
		case domain.CadenceEpisodic:
			if month == currentMonth {
				oneOff.Add(oneOff, value)
			}
		}
	}
	if err := rows.Err(); err != nil || len(history) < 3 {
		return nil, err
	}
	median := func(months map[string]spending, category domain.Category) *big.Int {
		values := make([]*big.Int, 0, len(months))
		for _, month := range months {
			value := month[category]
			if value == nil {
				value = new(big.Int)
			}
			values = append(values, value)
		}
		return robustMedian(values)
	}
	annualPerMonth := domain.CostPerUnit(annual, 12)
	recurring := median(history, "")
	regular := new(big.Int).Add(recurring, annualPerMonth)
	reserve := new(big.Int)
	if summary.Forecast != nil && summary.Forecast.MonthlyReserveKopecks != nil {
		reserve.Set(summary.Forecast.MonthlyReserveKopecks)
	}
	norm := &domain.MonthlyNorm{
		Backtest:                  backtestRecurring(start, replay),
		RecurringKopecks:          recurring,
		BudgetFuelKopecks:         median(budgetHistory, domain.Fuel),
		BudgetOtherRunningKopecks: median(budgetHistory, ""),
		RegularKopecks:            regular,
		ReserveKopecks:            reserve,
		OneOffKopecks:             oneOff,
		TotalKopecks:              new(big.Int).Add(regular, reserve),
		HistoryMonths:             len(history),
	}
	regularActual := new(big.Int)
	for _, amount := range current {
		regularActual.Add(regularActual, amount)
	}
	if regularActual.Cmp(norm.TotalKopecks) > 0 {
		// Attribute the overrun to the largest increase among recurring
		// categories, not one-off work. Summary order breaks ties consistently.
		largest := new(big.Int)
		for _, group := range summary.ByCategory {
			if domain.ClassifyExpense(group.Category, false) != domain.CadenceRecurring {
				continue
			}
			if actual := current[group.Category]; actual != nil {
				increase := new(big.Int).Sub(actual, median(history, group.Category))
				if increase.Cmp(largest) > 0 {
					largest = increase
					norm.Reason = &domain.NormReason{Category: group.Category, TotalKopecks: new(big.Int).Set(actual)}
				}
			}
		}
	}
	return norm, nil
}

// Replay the same rolling baseline using only records before each target month.
// Missing months are gaps in the journal, not zero-cost observations.
func backtestRecurring(start time.Time, spending map[string]*big.Int) *domain.RecurringBacktest {
	result := &domain.RecurringBacktest{}
	absoluteError := new(big.Int)
	for offset := -12; offset < 0; offset++ {
		target := start.AddDate(0, offset, 0)
		month := target.Format("2006-01")
		actual := spending[month]
		if actual == nil {
			continue
		}
		values := make([]*big.Int, 0, 12)
		for n := 1; n <= 12; n++ {
			if amount := spending[target.AddDate(0, -n, 0).Format("2006-01")]; amount != nil {
				values = append(values, amount)
			}
		}
		if len(values) < 3 {
			continue
		}
		expected := robustMedian(values)
		diff := new(big.Int).Sub(actual, expected)
		absoluteError.Add(absoluteError, diff.Abs(diff))
		result.Months++
		result.LastMonth, result.ActualKopecks, result.ExpectedKopecks = month, actual, expected
	}
	if result.Months == 0 {
		return nil
	}
	result.MeanAbsoluteErrorKopecks = domain.CostPerUnit(absoluteError, int64(result.Months))
	return result
}

// robustMedian is the median after rejecting outliers with the NIST modified
// Z-score rule based on the median absolute deviation.
func robustMedian(values []*big.Int) *big.Int {
	med := medianKopecks(values)
	if len(values) == 0 {
		return med
	}
	deviations := make([]*big.Int, len(values))
	for i, value := range values {
		diff := new(big.Int).Sub(value, med)
		deviations[i] = diff.Abs(diff)
	}
	mad := medianKopecks(deviations)
	kept := make([]*big.Int, 0, len(values))
	for _, value := range values {
		diff := new(big.Int).Sub(value, med)
		diff.Abs(diff)
		if mad.Sign() == 0 {
			if diff.Sign() == 0 {
				kept = append(kept, value)
			}
			continue
		}
		if diff.Mul(diff, big.NewInt(6745)).Cmp(new(big.Int).Mul(mad, big.NewInt(35000))) <= 0 {
			kept = append(kept, value)
		}
	}
	if len(kept) == 0 {
		return med
	}
	return medianKopecks(kept)
}

func medianKopecks(values []*big.Int) *big.Int {
	if len(values) == 0 {
		return new(big.Int)
	}
	sorted := slices.Clone(values)
	slices.SortFunc(sorted, (*big.Int).Cmp)
	mid := len(sorted) / 2
	return domain.CostPerUnit(new(big.Int).Add(sorted[mid], sorted[(len(sorted)-1)/2]), 2)
}
