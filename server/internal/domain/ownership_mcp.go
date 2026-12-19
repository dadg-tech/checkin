package domain

import (
	"cmp"
	"math/big"
	"slices"
	"time"
)

type OwnershipRates struct {
	RunningKopecks     *big.Int
	MaintenanceKopecks *big.Int
	TotalKopecks       *big.Int
	CostPerKmKopecks   *big.Int
	CostPerDayKopecks  *big.Int
}

func sumBigInts(values ...*big.Int) *big.Int {
	total := new(big.Int)
	for _, value := range values {
		if value != nil {
			total.Add(total, value)
		}
	}
	return total
}

func OwnershipCostRates(cost *OwnershipCost, marketChange *big.Int) OwnershipRates {
	if cost == nil {
		return OwnershipRates{
			RunningKopecks: new(big.Int), MaintenanceKopecks: new(big.Int), TotalKopecks: new(big.Int),
		}
	}
	running := sumBigInts(cost.FuelWashKopecks, cost.ParkingKopecks, cost.OtherKopecks)
	maintenance := sumBigInts(cost.InsuranceKopecks, cost.ServiceKopecks, cost.TiresKopecks)
	total := sumBigInts(running, maintenance, marketChange)
	var perKm, perDay *big.Int
	if cost.Days > 0 {
		perDay = roundedRatioSigned(total, cost.Days)
	}
	if cost.DistanceKm != nil && *cost.DistanceKm > 0 {
		perKm = roundedRatioSigned(total, *cost.DistanceKm)
	}
	return OwnershipRates{
		RunningKopecks: running, MaintenanceKopecks: maintenance, TotalKopecks: total,
		CostPerKmKopecks: perKm, CostPerDayKopecks: perDay,
	}
}

func roundedRatioSigned(value *big.Int, denominator int64) *big.Int {
	if value == nil || denominator <= 0 {
		return nil
	}
	magnitude := new(big.Int).Abs(value)
	magnitude.Add(magnitude, big.NewInt(denominator/2))
	magnitude.Quo(magnitude, big.NewInt(denominator))
	if value.Sign() < 0 {
		magnitude.Neg(magnitude)
	}
	return magnitude
}

type MarketValueQuote struct {
	Month        string `json:"month"`
	PriceKopecks int64  `json:"priceKopecks"`
}

type MarketValueChange struct {
	AmountKopecks     *big.Int `json:"amountKopecks"`
	FromMonth         string   `json:"fromMonth"`
	ThroughMonth      string   `json:"throughMonth"`
	StartPriceKopecks int64    `json:"startPriceKopecks"`
	EndPriceKopecks   int64    `json:"endPriceKopecks"`
	Projected         bool     `json:"projected"`
}

func shiftMonth(yearMonth string, months int) (string, bool) {
	if len(yearMonth) != 7 {
		return "", false
	}
	month, err := time.Parse("2006-01", yearMonth)
	if err != nil || month.Format("2006-01") != yearMonth {
		return "", false
	}
	return month.AddDate(0, months, 0).Format("2006-01"), true
}

func monthSpanDays(first, last string) int64 {
	start, err := time.Parse(time.DateOnly, first)
	if err != nil {
		return 0
	}
	end, err := time.Parse(time.DateOnly, last)
	if err != nil {
		return 0
	}
	return (end.Unix() - start.Unix()) / 86400
}

func OwnershipMarketChange(cost *OwnershipCost, stale bool, currentMonth string, quotes []MarketValueQuote) *MarketValueChange {
	if cost == nil || stale || cost.Days <= 0 || len(cost.From) < 7 || len(cost.Through) < 7 {
		return nil
	}
	endMonth, fromMonth := cost.Through[:7], cost.From[:7]
	previous, ok := shiftMonth(fromMonth, -1)
	if !ok {
		return nil
	}
	ordered := slices.Clone(quotes)
	slices.SortFunc(ordered, func(a, b MarketValueQuote) int {
		return cmp.Compare(a.Month, b.Month)
	})
	throughEnd := ordered[:0]
	for _, quote := range ordered {
		if quote.Month <= endMonth {
			throughEnd = append(throughEnd, quote)
		}
	}
	if len(throughEnd) == 0 {
		return nil
	}
	last := throughEnd[len(throughEnd)-1]
	nextLast, ok := shiftMonth(last.Month, 1)
	if !ok {
		return nil
	}
	live := endMonth == currentMonth && nextLast == endMonth
	if !live && last.Month != endMonth {
		return nil
	}
	var first *MarketValueQuote
	if live && fromMonth == endMonth {
		first = &throughEnd[0]
	} else {
		for i := range throughEnd {
			if throughEnd[i].Month == previous {
				first = &throughEnd[i]
				break
			}
		}
	}
	if first == nil || first.Month == last.Month {
		return nil
	}
	firstNext, ok := shiftMonth(first.Month, 1)
	if !ok {
		return nil
	}
	days := monthSpanDays(firstNext+"-01", nextLast+"-01")
	if days <= 0 {
		return nil
	}
	loss := new(big.Int).Sub(big.NewInt(first.PriceKopecks), big.NewInt(last.PriceKopecks))
	amount := roundedRatioSigned(new(big.Int).Mul(loss, big.NewInt(cost.Days)), days)
	return &MarketValueChange{
		AmountKopecks: amount, FromMonth: first.Month, ThroughMonth: last.Month,
		StartPriceKopecks: first.PriceKopecks, EndPriceKopecks: last.PriceKopecks, Projected: live,
	}
}

type ExpenseForecastMonth struct {
	Month                string   `json:"month"`
	RecurringBaseKopecks *big.Int `json:"recurringBaseKopecks"`
	PlannedKopecks       *big.Int `json:"plannedKopecks"`
	TotalKopecks         *big.Int `json:"totalKopecks"`
	UnknownCount         int      `json:"unknownCount"`
}

func ExpenseForecastMonths(base *big.Int, forecast Forecast) []ExpenseForecastMonth {
	if len(forecast.AsOf) < 7 || len(forecast.Until) < 7 {
		return []ExpenseForecastMonth{}
	}
	start, err := ParseMonth(forecast.AsOf[:7])
	if err != nil {
		return []ExpenseForecastMonth{}
	}
	end, err := ParseMonth(forecast.Until[:7])
	if err != nil || end.Before(start) {
		return []ExpenseForecastMonth{}
	}
	planned := make(map[string]*big.Int)
	unknown := make(map[string]int)
	for _, entry := range forecast.Entries {
		month := ""
		if len(entry.Date) >= 7 {
			month = entry.Date[:7]
		}
		if entry.AmountKopecks == nil {
			unknown[month]++
			continue
		}
		if planned[month] == nil {
			planned[month] = new(big.Int)
		}
		planned[month].Add(planned[month], big.NewInt(int64(*entry.AmountKopecks)))
	}
	months := make([]ExpenseForecastMonth, 0, 4)
	for month := start; !month.After(end); month = month.AddDate(0, 1, 0) {
		label := month.Format("2006-01")
		plannedAmount := new(big.Int)
		if value := planned[label]; value != nil {
			plannedAmount.Set(value)
		}
		var baseAmount *big.Int
		total := new(big.Int).Set(plannedAmount)
		if base != nil {
			baseAmount = new(big.Int).Set(base)
			total.Add(total, baseAmount)
		}
		months = append(months, ExpenseForecastMonth{
			Month: label, RecurringBaseKopecks: baseAmount, PlannedKopecks: plannedAmount,
			TotalKopecks: total, UnknownCount: unknown[label],
		})
	}
	return months
}
