package domain

import (
	"fmt"
	"math/big"
)

type GaragePortfolioCar struct {
	Car             CarOption
	CashKopecks     *big.Int
	Ownership       *OwnershipCost
	Market          *MarketValueChange
	OdometerKm      int64
	LastReadingDate *string
	Forecast        Forecast
	Pace            MileageForecast
	TireSeason      *TireSeason
	TireUsage       []TireUsageSummary
	Policies        []InsurancePolicy
}

func BuildGaragePortfolio(month, today, until string, cars []GaragePortfolioCar) (GaragePortfolioRollup, GarageUnifiedCalendar) {
	portfolio := GaragePortfolioRollup{
		Month: month,
		Cars:  make([]GaragePortfolioCarRollup, 0, len(cars)),
	}
	currencies := make(map[string]struct{})
	for _, car := range cars {
		if car.Car.ArchivedAt == nil {
			currencies[car.Car.Currency] = struct{}{}
		}
	}
	if len(currencies) <= 1 {
		portfolio.CashTotalKopecks = new(big.Int)
		portfolio.Accrual = &GaragePortfolioAccrual{
			FuelWashKopecks:        new(big.Int),
			OtherKopecks:           new(big.Int),
			ServiceKopecks:         new(big.Int),
			InsuranceKopecks:       new(big.Int),
			TiresKopecks:           new(big.Int),
			TotalKopecks:           new(big.Int),
			TotalWithMarketKopecks: new(big.Int),
		}
		portfolio.SinkingFund = &GaragePortfolioSinkingFund{
			AsOf:                 today,
			Until:                until,
			Maintenance3mKopecks: new(big.Int),
			Insurance3mKopecks:   new(big.Int),
			Total3mKopecks:       new(big.Int),
			IncompleteCarIDs:     []CarID{},
		}
	}
	calendar := GarageUnifiedCalendar{
		AsOf: today, Until: until,
		Events: []GarageCalendarEvent{}, Incomplete: []GarageCalendarIncompleteItem{},
	}
	for _, car := range cars {
		portfolio.Coverage.TotalAccessibleCars++
		if car.Car.ArchivedAt != nil {
			portfolio.Coverage.ArchivedCars++
			portfolio.Coverage.ExcludedArchivedCars++
			continue
		}
		row := GaragePortfolioCarRollup{
			CarID: car.Car.ID, CarName: car.Car.Name, AccessRole: car.Car.AccessRole,
			CashKopecks: car.CashKopecks,
		}
		portfolio.addCarCosts(car, &row)
		addCarCalendar(&portfolio, &calendar, car, &row)
		portfolio.Cars = append(portfolio.Cars, row)
	}

	if accrual := portfolio.Accrual; accrual != nil {
		accrual.TotalWithMarketKopecks.Set(accrual.TotalKopecks)
		if accrual.MarketKopecks != nil {
			accrual.TotalWithMarketKopecks.Add(accrual.TotalWithMarketKopecks, accrual.MarketKopecks)
		}
	}
	if fund := portfolio.SinkingFund; fund != nil {
		fund.MonthlyReserveKopecks = monthlyGarageReserve(fund.Total3mKopecks)
	}
	SortGarageCalendarEvents(calendar.Events)
	return portfolio, calendar
}

func (portfolio *GaragePortfolioRollup) addCarCosts(car GaragePortfolioCar, row *GaragePortfolioCarRollup) {
	portfolio.Coverage.ActiveCars++
	portfolio.Coverage.CashIncludedCars++
	if portfolio.CashTotalKopecks != nil {
		portfolio.CashTotalKopecks.Add(portfolio.CashTotalKopecks, car.CashKopecks)
	}
	cost := car.Ownership
	if cost == nil {
		return
	}
	portfolio.Coverage.AccrualIncludedCars++
	other := new(big.Int).Set(cost.OtherKopecks)
	if cost.ParkingKopecks != nil {
		other.Add(other, cost.ParkingKopecks)
	}
	total := new(big.Int).Add(cost.FuelWashKopecks, other)
	total.Add(total, cost.ServiceKopecks)
	total.Add(total, cost.InsuranceKopecks)
	total.Add(total, cost.TiresKopecks)
	row.AccrualKopecks = total
	accrual := portfolio.Accrual
	if accrual != nil {
		accrual.FuelWashKopecks.Add(accrual.FuelWashKopecks, cost.FuelWashKopecks)
		accrual.OtherKopecks.Add(accrual.OtherKopecks, other)
		accrual.ServiceKopecks.Add(accrual.ServiceKopecks, cost.ServiceKopecks)
		accrual.InsuranceKopecks.Add(accrual.InsuranceKopecks, cost.InsuranceKopecks)
		accrual.TiresKopecks.Add(accrual.TiresKopecks, cost.TiresKopecks)
		accrual.TotalKopecks.Add(accrual.TotalKopecks, total)
	}
	if car.Market != nil && car.Market.AmountKopecks != nil {
		row.MarketKopecks = new(big.Int).Set(car.Market.AmountKopecks)
		portfolio.Coverage.MarketIncludedCars++
		if accrual != nil {
			if accrual.MarketKopecks == nil {
				accrual.MarketKopecks = new(big.Int)
			}
			accrual.MarketKopecks.Add(accrual.MarketKopecks, row.MarketKopecks)
		}
	}
}

func addCarCalendar(portfolio *GaragePortfolioRollup, calendar *GarageUnifiedCalendar, car GaragePortfolioCar, row *GaragePortfolioCarRollup) {
	opt := car.Car
	stale, detail := IsOdometerStale(car.OdometerKm, car.LastReadingDate, calendar.AsOf)
	if stale {
		portfolio.Coverage.MissingOdometerCars++
		calendar.addIncomplete(opt, IncompleteStaleOdometer, "Устаревший или отсутствующий одометр", detail)
	}
	calendar.addMaintenanceForecast(opt, car.Forecast)
	tireEvents, tireIncomplete := BuildUnifiedTireEvents(opt.ID, opt.Name, opt.AccessRole, car.TireSeason, car.TireUsage, car.Pace, calendar.AsOf, calendar.Until)
	calendar.Events = append(calendar.Events, tireEvents...)
	calendar.Incomplete = append(calendar.Incomplete, tireIncomplete...)
	insuranceEvents, insuranceTotal, insuranceUnknown := BuildUnifiedInsuranceEvents(opt.ID, opt.Name, opt.AccessRole, car.Policies, calendar.AsOf, calendar.Until)
	calendar.Events = append(calendar.Events, insuranceEvents...)

	portfolio.Coverage.SinkingFundIncludedCars++
	row.SinkingFund3mKopecks = new(big.Int).Add(car.Forecast.TotalKopecks, insuranceTotal)
	row.SinkingFundMonthlyKopecks = monthlyGarageReserve(row.SinkingFund3mKopecks)
	incomplete := car.Forecast.Incomplete || insuranceUnknown > 0 || stale
	if !incomplete {
		portfolio.Coverage.SinkingFundCompleteCars++
	}
	if fund := portfolio.SinkingFund; fund != nil {
		fund.Maintenance3mKopecks.Add(fund.Maintenance3mKopecks, car.Forecast.TotalKopecks)
		fund.Insurance3mKopecks.Add(fund.Insurance3mKopecks, insuranceTotal)
		fund.Total3mKopecks.Add(fund.Total3mKopecks, row.SinkingFund3mKopecks)
		fund.UnknownCount += car.Forecast.UnknownCount + insuranceUnknown
		if incomplete {
			fund.IncompleteCarIDs = append(fund.IncompleteCarIDs, opt.ID)
		}
	}
}

func monthlyGarageReserve(total *big.Int) *big.Int {
	reserve := new(big.Int).Add(total, big.NewInt(2))
	return reserve.Quo(reserve, big.NewInt(3))
}

func (calendar *GarageUnifiedCalendar) addMaintenanceForecast(car CarOption, forecast Forecast) {
	for _, entry := range forecast.Entries {
		trigger := CalendarTriggerDate
		switch entry.Reason {
		case "overdue":
			trigger = CalendarTriggerOverdue
		case "mileage":
			trigger = CalendarTriggerMileage
		}
		daysLeft := CalendarDaysBetween(calendar.AsOf, entry.Date)
		calendar.Events = append(calendar.Events, GarageCalendarEvent{
			ID:    fmt.Sprintf("maint:%d:%d:%s", car.ID, entry.ItemID, entry.Date),
			CarID: car.ID, CarName: car.Name, AccessRole: car.AccessRole,
			Source: CalendarSourceMaintenance, Trigger: trigger,
			Date: entry.Date, Title: entry.Title, AmountKopecks: entry.AmountKopecks,
			AmountSource: entry.Source, DaysRemaining: &daysLeft,
		})
	}
	for _, title := range forecast.Unscheduled {
		calendar.addIncomplete(car, IncompleteUnscheduled, title, "ТО задано только по пробегу, но темп пробега не определён.")
	}
	for _, title := range forecast.MissingTarget {
		calendar.addIncomplete(car, IncompleteMissingTarget, title, "В плане ТО не указана следующая дата или целевой пробег.")
	}
	for _, title := range forecast.CalendarOnly {
		calendar.addIncomplete(car, IncompleteCalendarOnly, title, "Учтена только календарная дата: нет темпа пробега для пробегового триггера.")
	}
}

func (calendar *GarageUnifiedCalendar) addIncomplete(car CarOption, kind GarageIncompleteKind, title, detail string) {
	calendar.Incomplete = append(calendar.Incomplete, GarageCalendarIncompleteItem{
		CarID: car.ID, CarName: car.Name, AccessRole: car.AccessRole,
		Kind: kind, Title: title, Detail: detail,
	})
}

type GarageCohortWindow struct {
	Days       int64
	DistanceKm *int64
}

func GarageCohortTargets(mode GarageCohortMode, windows []GarageCohortWindow) (days, km *int64) {
	for _, window := range windows {
		switch mode {
		case GarageCohortEqualDays:
			if window.Days > 0 && (days == nil || window.Days < *days) {
				days = &window.Days
			}
		case GarageCohortEqualKm:
			if window.DistanceKm != nil && *window.DistanceKm > 0 && (km == nil || *window.DistanceKm < *km) {
				target := *window.DistanceKm
				km = &target
			}
		}
	}
	return days, km
}

func BuildGarageComparison(mode GarageCohortMode, targetDays, targetKm *int64, cars []GarageCarTcoBenchmark, currenciesByCarID map[CarID]string) GarageTcoComparison {
	comparison := GarageTcoComparison{
		CohortMode: mode, CohortTargetDays: targetDays, CohortTargetKm: targetKm, Cars: cars,
	}
	currencies := make(map[string]struct{})
	for _, currency := range currenciesByCarID {
		currencies[currency] = struct{}{}
	}
	if len(currencies) <= 1 {
		totals := ComputeTcoRatioOfSums(cars)
		comparison.Totals = &totals
		comparison.SparklineSharedMaxKopecks = SparklineSharedMax(cars)
	}
	comparison.MinYear, comparison.MaxYear, comparison.NominalWarning = ComparisonYearBounds(cars)
	return comparison
}
