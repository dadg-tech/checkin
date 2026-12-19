package domain

import "strings"

// PaidLine is one priced row of a paid work order or service receipt.
type PaidLine struct {
	Name   string
	Amount Kopecks
}

// PaidPriceIncrease is a matched row whose paid price is above the estimate.
type PaidPriceIncrease struct {
	Name     string
	Estimate Kopecks
	Paid     Kopecks
}

// PaidPosition is a paid row that the estimate did not contain.
type PaidPosition struct {
	Name   string
	Amount Kopecks
}

// EstimatePaidComparison is the gap between an agreed estimate and a paid document.
// Delta is paid minus estimate: positive is an overpayment.
type EstimatePaidComparison struct {
	OK            bool
	EstimateTotal Kopecks
	PaidTotal     Kopecks
	Delta         Kopecks
	Percent       int
	HasPercent    bool
	Increases     []PaidPriceIncrease
	Added         []PaidPosition
}

// CompareEstimatePaid matches paid rows to an estimate with MatchOperation.
// Identical unmatched names pair with each other. A second job on one line
// stays unmatched, so it is reported as a new position instead of a price change.
func CompareEstimatePaid(estimateText string, paid []PaidLine, paidTotal Kopecks) EstimatePaidComparison {
	estimate := ParseEstimate(estimateText)
	if len(estimate.Rows) == 0 {
		return EstimatePaidComparison{}
	}
	type slot struct {
		name   string
		amount Kopecks
		code   string
		key    string
		used   bool
	}
	slots := make([]slot, len(estimate.Rows))
	for i, row := range estimate.Rows {
		code, _ := MatchOperation(row.Name)
		slots[i] = slot{name: row.Name, amount: row.Amount, code: code, key: operationKey(row.Name)}
	}
	var increases []PaidPriceIncrease
	var added []PaidPosition
	var lineSum Kopecks
	for _, line := range paid {
		name := strings.TrimSpace(line.Name)
		if name == "" || line.Amount <= 0 {
			continue
		}
		lineSum += line.Amount
		code, _ := MatchOperation(name)
		key := operationKey(name)
		matched := -1
		if code != "" {
			for i := range slots {
				if !slots[i].used && slots[i].code == code {
					matched = i
					break
				}
			}
		}
		if matched < 0 && code == "" && key != "" {
			for i := range slots {
				if !slots[i].used && slots[i].code == "" && slots[i].key == key {
					matched = i
					break
				}
			}
		}
		if matched < 0 {
			added = append(added, PaidPosition{Name: name, Amount: line.Amount})
			continue
		}
		slots[matched].used = true
		if line.Amount <= slots[matched].amount {
			continue
		}
		label := slots[matched].name
		if code != "" {
			if title := OperationTitle(code); title != "" {
				label = title
			}
		}
		increases = append(increases, PaidPriceIncrease{Name: label, Estimate: slots[matched].amount, Paid: line.Amount})
	}
	estimateTotal := estimate.Total
	if estimate.Quoted != nil {
		estimateTotal = *estimate.Quoted
	}
	paidSum := lineSum
	if paidTotal > 0 {
		paidSum = paidTotal
	}
	result := EstimatePaidComparison{
		OK: true, EstimateTotal: estimateTotal, PaidTotal: paidSum,
		Delta: paidSum - estimateTotal, Increases: increases, Added: added,
	}
	if estimateTotal > 0 {
		result.HasPercent = true
		abs := result.Delta
		sign := 1
		if abs < 0 {
			abs = -abs
			sign = -1
		}
		result.Percent = sign * int((abs*100+estimateTotal/2)/estimateTotal)
	}
	return result
}
