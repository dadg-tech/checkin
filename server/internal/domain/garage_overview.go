package domain

import (
	"cmp"
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"time"
)

type GarageRoleFilter string

const (
	GarageRoleAll    GarageRoleFilter = "all"
	GarageRoleOwner  GarageRoleFilter = "owner"
	GarageRoleEditor GarageRoleFilter = "editor"
)

func (f GarageRoleFilter) Valid() bool {
	return f == GarageRoleAll || f == GarageRoleOwner || f == GarageRoleEditor
}

func (f GarageRoleFilter) Matches(role AccessRole) bool {
	if f == GarageRoleAll {
		return true
	}
	return string(f) == string(role)
}

type GarageCohortMode string

const (
	GarageCohortAll       GarageCohortMode = "all"
	GarageCohortEqualDays GarageCohortMode = "equal_days"
	GarageCohortEqualKm   GarageCohortMode = "equal_km"
	GarageCohortMonth     GarageCohortMode = "month"
)

func (m GarageCohortMode) Valid() bool {
	return m == GarageCohortAll || m == GarageCohortEqualDays || m == GarageCohortEqualKm || m == GarageCohortMonth
}

type GarageCoverageEnvelope struct {
	TotalAccessibleCars     int `json:"totalAccessibleCars"`
	ActiveCars              int `json:"activeCars"`
	ArchivedCars            int `json:"archivedCars"`
	ExcludedArchivedCars    int `json:"excludedArchivedCars"`
	CashIncludedCars        int `json:"cashIncludedCars"`
	AccrualIncludedCars     int `json:"accrualIncludedCars"`
	SinkingFundIncludedCars int `json:"sinkingFundIncludedCars"`
	SinkingFundCompleteCars int `json:"sinkingFundCompleteCars"`
	MarketIncludedCars      int `json:"marketIncludedCars"`
	MissingOdometerCars     int `json:"missingOdometerCars"`
}

type GaragePortfolioAccrual struct {
	FuelWashKopecks        *big.Int `json:"fuelWashKopecks"`
	OtherKopecks           *big.Int `json:"otherKopecks"`
	ServiceKopecks         *big.Int `json:"serviceKopecks"`
	InsuranceKopecks       *big.Int `json:"insuranceKopecks"`
	TiresKopecks           *big.Int `json:"tiresKopecks"`
	MarketKopecks          *big.Int `json:"marketKopecks"`
	TotalKopecks           *big.Int `json:"totalKopecks"`
	TotalWithMarketKopecks *big.Int `json:"totalWithMarketKopecks"`
}

type GaragePortfolioSinkingFund struct {
	AsOf                  string  `json:"asOf"`
	Until                 string  `json:"until"`
	Maintenance3mKopecks  *big.Int `json:"maintenance3mKopecks"`
	Insurance3mKopecks    *big.Int `json:"insurance3mKopecks"`
	Total3mKopecks        *big.Int `json:"total3mKopecks"`
	MonthlyReserveKopecks *big.Int `json:"monthlyReserveKopecks"`
	UnknownCount          int     `json:"unknownCount"`
	IncompleteCarIDs      []CarID `json:"incompleteCarIds"`
}

type GaragePortfolioCarRollup struct {
	CarID                     CarID      `json:"carId"`
	CarName                   string     `json:"carName"`
	AccessRole                AccessRole `json:"accessRole"`
	CashKopecks               *big.Int   `json:"cashKopecks"`
	AccrualKopecks            *big.Int   `json:"accrualKopecks"`
	MarketKopecks             *big.Int   `json:"marketKopecks"`
	SinkingFund3mKopecks      *big.Int   `json:"sinkingFund3mKopecks"`
	SinkingFundMonthlyKopecks *big.Int   `json:"sinkingFundMonthlyKopecks"`
}

type GaragePortfolioRollup struct {
	Month            string                      `json:"month"`
	CashTotalKopecks *big.Int                    `json:"cashTotalKopecks"`
	Accrual          *GaragePortfolioAccrual     `json:"accrual"`
	SinkingFund      *GaragePortfolioSinkingFund `json:"sinkingFund"`
	Coverage         GarageCoverageEnvelope      `json:"coverage"`
	Cars             []GaragePortfolioCarRollup  `json:"cars"`
}

type GarageCalendarSource string

const (
	CalendarSourceMaintenance GarageCalendarSource = "maintenance"
	CalendarSourceTireSeason  GarageCalendarSource = "tire_season"
	CalendarSourceTireWear    GarageCalendarSource = "tire_wear"
	CalendarSourceInsurance   GarageCalendarSource = "insurance"
)

type GarageCalendarTrigger string

const (
	CalendarTriggerOverdue GarageCalendarTrigger = "overdue"
	CalendarTriggerDate    GarageCalendarTrigger = "date"
	CalendarTriggerMileage GarageCalendarTrigger = "mileage"
)

type GarageCalendarEvent struct {
	ID            string                `json:"id"`
	CarID         CarID                 `json:"carId"`
	CarName       string                `json:"carName"`
	AccessRole    AccessRole            `json:"accessRole"`
	Source        GarageCalendarSource  `json:"source"`
	Trigger       GarageCalendarTrigger `json:"trigger"`
	Date          string                `json:"date"`
	Title         string                `json:"title"`
	Detail        string                `json:"detail,omitempty"`
	AmountKopecks *Kopecks              `json:"amountKopecks"`
	AmountSource  string                `json:"amountSource,omitempty"`
	KmRemaining   *int64                `json:"kmRemaining,omitempty"`
	DaysRemaining *int64                `json:"daysRemaining,omitempty"`
	WearPercent   *int64                `json:"wearPercent,omitempty"`
}

type GarageIncompleteKind string

const (
	IncompleteUnscheduled       GarageIncompleteKind = "unscheduled"
	IncompleteMissingTarget     GarageIncompleteKind = "missing_target"
	IncompleteCalendarOnly      GarageIncompleteKind = "calendar_only"
	IncompleteStaleOdometer     GarageIncompleteKind = "stale_odometer"
	IncompleteTireMileageMissing GarageIncompleteKind = "tire_mileage_missing"
)

type GarageCalendarIncompleteItem struct {
	CarID      CarID                `json:"carId"`
	CarName    string               `json:"carName"`
	AccessRole AccessRole           `json:"accessRole"`
	Kind       GarageIncompleteKind `json:"kind"`
	Title      string               `json:"title"`
	Detail     string               `json:"detail"`
}

type GarageUnifiedCalendar struct {
	AsOf       string                         `json:"asOf"`
	Until      string                         `json:"until"`
	Events     []GarageCalendarEvent          `json:"events"`
	Incomplete []GarageCalendarIncompleteItem `json:"incomplete"`
}

type GarageSparklinePoint struct {
	Month       string   `json:"month"`
	CashKopecks *big.Int `json:"cashKopecks"`
}

type GarageCarTcoBenchmark struct {
	CarID                           CarID                  `json:"carId"`
	CarName                         string                 `json:"carName"`
	Spec                            string                 `json:"spec"`
	AccessRole                      AccessRole             `json:"accessRole"`
	ArchivedAt                      *string                `json:"archivedAt"`
	RightCensored                   bool                   `json:"rightCensored"`
	From                            *string                `json:"from"`
	Through                         *string                `json:"through"`
	Days                            int64                  `json:"days"`
	DistanceKm                      *int64                 `json:"distanceKm"`
	FullDays                        int64                  `json:"fullDays"`
	FullDistanceKm                  *int64                 `json:"fullDistanceKm"`
	CohortIncomplete                bool                   `json:"cohortIncomplete"`
	OwnershipYears                  []int                  `json:"ownershipYears"`
	YearSpanLabel                   string                 `json:"yearSpanLabel"`
	PriceBasis                      string                 `json:"priceBasis"`
	FixedInsuranceKopecks           *big.Int               `json:"fixedInsuranceKopecks"`
	FixedMarketKopecks              *big.Int               `json:"fixedMarketKopecks"`
	FixedTotalKopecks               *big.Int               `json:"fixedTotalKopecks"`
	FixedTotalWithMarketKopecks     *big.Int               `json:"fixedTotalWithMarketKopecks"`
	FixedPerMonthKopecks            *big.Int               `json:"fixedPerMonthKopecks"`
	FixedPerMonthWithMarketKopecks  *big.Int               `json:"fixedPerMonthWithMarketKopecks"`
	VariableFuelWashKopecks         *big.Int               `json:"variableFuelWashKopecks"`
	VariableServiceKopecks          *big.Int               `json:"variableServiceKopecks"`
	VariableTiresKopecks            *big.Int               `json:"variableTiresKopecks"`
	VariableOtherKopecks            *big.Int               `json:"variableOtherKopecks"`
	VariableTotalKopecks            *big.Int               `json:"variableTotalKopecks"`
	VariablePerKmKopecks            *big.Int               `json:"variablePerKmKopecks"`
	TotalKopecks                    *big.Int               `json:"totalKopecks"`
	TotalWithMarketKopecks          *big.Int               `json:"totalWithMarketKopecks"`
	TotalPerMonthKopecks            *big.Int               `json:"totalPerMonthKopecks"`
	TotalPerMonthWithMarketKopecks  *big.Int               `json:"totalPerMonthWithMarketKopecks"`
	TotalPerKmKopecks               *big.Int               `json:"totalPerKmKopecks"`
	TotalPerKmWithMarketKopecks     *big.Int               `json:"totalPerKmWithMarketKopecks"`
	MarketAvailable                 bool                   `json:"marketAvailable"`
	TireMileageMissing              bool                   `json:"tireMileageMissing"`
	Sparkline                       []GarageSparklinePoint `json:"sparkline"`
}

type GarageTcoRatioOfSums struct {
	IncludedCars                   int      `json:"includedCars"`
	CarsWithDistance               int      `json:"carsWithDistance"`
	CarsWithMarket                 int      `json:"carsWithMarket"`
	TotalDays                      int64    `json:"totalDays"`
	TotalDistanceKm                int64    `json:"totalDistanceKm"`
	FixedTotalKopecks              *big.Int `json:"fixedTotalKopecks"`
	FixedTotalWithMarketKopecks    *big.Int `json:"fixedTotalWithMarketKopecks"`
	FixedPerMonthKopecks           *big.Int `json:"fixedPerMonthKopecks"`
	FixedPerMonthWithMarketKopecks *big.Int `json:"fixedPerMonthWithMarketKopecks"`
	VariableTotalKopecks           *big.Int `json:"variableTotalKopecks"`
	VariablePerKmKopecks           *big.Int `json:"variablePerKmKopecks"`
	TotalKopecks                   *big.Int `json:"totalKopecks"`
	TotalWithMarketKopecks         *big.Int `json:"totalWithMarketKopecks"`
	TotalPerMonthKopecks           *big.Int `json:"totalPerMonthKopecks"`
	TotalPerMonthWithMarketKopecks *big.Int `json:"totalPerMonthWithMarketKopecks"`
	TotalPerKmKopecks              *big.Int `json:"totalPerKmKopecks"`
	TotalPerKmWithMarketKopecks    *big.Int `json:"totalPerKmWithMarketKopecks"`
}

type GarageTcoComparison struct {
	CohortMode                GarageCohortMode        `json:"cohortMode"`
	CohortTargetDays          *int64                  `json:"cohortTargetDays"`
	CohortTargetKm            *int64                  `json:"cohortTargetKm"`
	NominalWarning            bool                    `json:"nominalWarning"`
	MinYear                   *int                    `json:"minYear"`
	MaxYear                   *int                    `json:"maxYear"`
	SparklineSharedMaxKopecks *big.Int                `json:"sparklineSharedMaxKopecks"`
	Cars                      []GarageCarTcoBenchmark `json:"cars"`
	Totals                    *GarageTcoRatioOfSums   `json:"totals"`
}

type GarageOverview struct {
	CurrenciesByCarID map[CarID]string      `json:"currenciesByCarId"`
	AsOf              string                `json:"asOf"`
	Month             string                `json:"month"`
	RoleFilter        GarageRoleFilter      `json:"roleFilter"`
	Portfolio         GaragePortfolioRollup `json:"portfolio"`
	Calendar          GarageUnifiedCalendar `json:"calendar"`
	Comparison        GarageTcoComparison   `json:"comparison"`
}

// MonthlyRateKopecks normalizes an amount over a tracked day span into a 30-day monthly run-rate.
func MonthlyRateKopecks(amount *big.Int, days int64) *big.Int {
	if amount == nil || days <= 0 {
		return nil
	}
	return roundedRatioSigned(new(big.Int).Mul(amount, big.NewInt(30)), days)
}

// PerKmRateKopecks computes kopecks per km using signed half-up integer rounding.
func PerKmRateKopecks(amount *big.Int, distanceKm int64) *big.Int {
	if amount == nil || distanceKm <= 0 {
		return nil
	}
	return roundedRatioSigned(amount, distanceKm)
}

func ownershipYearsRange(from, through *string) ([]int, string) {
	if from == nil || through == nil || len(*from) < 4 || len(*through) < 4 {
		return []int{}, "—"
	}
	startYear, err1 := strconv.Atoi((*from)[:4])
	endYear, err2 := strconv.Atoi((*through)[:4])
	if err1 != nil || err2 != nil || endYear < startYear {
		return []int{}, "—"
	}
	years := make([]int, 0, endYear-startYear+1)
	for y := startYear; y <= endYear; y++ {
		years = append(years, y)
	}
	if startYear == endYear {
		return years, strconv.Itoa(startYear)
	}
	return years, fmt.Sprintf("%d–%d", startYear, endYear)
}

// BuildCarTcoBenchmark derives Fixed/Variable TCO metrics from OwnershipCost and optional market depreciation.
func BuildCarTcoBenchmark(
	carID CarID,
	carName, spec string,
	role AccessRole,
	archivedAt *string,
	cost *OwnershipCost,
	marketChange *MarketValueChange,
	fullDays int64,
	fullDistanceKm *int64,
	cohortIncomplete bool,
	sparkline []GarageSparklinePoint,
) GarageCarTcoBenchmark {
	bench := GarageCarTcoBenchmark{
		CarID:                       carID,
		CarName:                     carName,
		Spec:                        spec,
		AccessRole:                  role,
		ArchivedAt:                  archivedAt,
		RightCensored:               archivedAt == nil,
		FullDays:                    fullDays,
		FullDistanceKm:              fullDistanceKm,
		CohortIncomplete:            cohortIncomplete,
		OwnershipYears:              []int{},
		YearSpanLabel:               "—",
		PriceBasis:                  "nominal",
		FixedInsuranceKopecks:       new(big.Int),
		FixedTotalKopecks:           new(big.Int),
		FixedTotalWithMarketKopecks: new(big.Int),
		VariableFuelWashKopecks:     new(big.Int),
		VariableServiceKopecks:      new(big.Int),
		VariableTiresKopecks:        new(big.Int),
		VariableOtherKopecks:        new(big.Int),
		VariableTotalKopecks:        new(big.Int),
		TotalKopecks:                new(big.Int),
		TotalWithMarketKopecks:      new(big.Int),
		Sparkline:                   sparkline,
	}
	if bench.Sparkline == nil {
		bench.Sparkline = []GarageSparklinePoint{}
	}
	if cost == nil || cost.Days <= 0 {
		return bench
	}

	from, through := cost.From, cost.Through
	bench.From = &from
	bench.Through = &through
	bench.Days = cost.Days
	bench.DistanceKm = cost.DistanceKm
	bench.TireMileageMissing = cost.TireMileageMissing
	bench.OwnershipYears, bench.YearSpanLabel = ownershipYearsRange(bench.From, bench.Through)

	bench.FixedInsuranceKopecks = sumBigInts(cost.InsuranceKopecks)
	bench.VariableFuelWashKopecks = sumBigInts(cost.FuelWashKopecks)
	bench.VariableServiceKopecks = sumBigInts(cost.ServiceKopecks)
	bench.VariableTiresKopecks = sumBigInts(cost.TiresKopecks)
	bench.VariableOtherKopecks = sumBigInts(cost.OtherKopecks, cost.ParkingKopecks)

	bench.FixedTotalKopecks = sumBigInts(bench.FixedInsuranceKopecks)
	bench.VariableTotalKopecks = sumBigInts(
		bench.VariableFuelWashKopecks,
		bench.VariableServiceKopecks,
		bench.VariableTiresKopecks,
		bench.VariableOtherKopecks,
	)

	var marketAmt *big.Int
	if marketChange != nil && marketChange.AmountKopecks != nil {
		marketAmt = new(big.Int).Set(marketChange.AmountKopecks)
		bench.FixedMarketKopecks = marketAmt
		bench.MarketAvailable = true
	}

	bench.FixedTotalWithMarketKopecks = sumBigInts(bench.FixedTotalKopecks, marketAmt)
	bench.TotalKopecks = sumBigInts(bench.FixedTotalKopecks, bench.VariableTotalKopecks)
	bench.TotalWithMarketKopecks = sumBigInts(bench.FixedTotalWithMarketKopecks, bench.VariableTotalKopecks)

	bench.FixedPerMonthKopecks = MonthlyRateKopecks(bench.FixedTotalKopecks, cost.Days)
	bench.FixedPerMonthWithMarketKopecks = MonthlyRateKopecks(bench.FixedTotalWithMarketKopecks, cost.Days)
	bench.TotalPerMonthKopecks = MonthlyRateKopecks(bench.TotalKopecks, cost.Days)
	bench.TotalPerMonthWithMarketKopecks = MonthlyRateKopecks(bench.TotalWithMarketKopecks, cost.Days)

	if cost.DistanceKm != nil && *cost.DistanceKm > 0 {
		bench.VariablePerKmKopecks = PerKmRateKopecks(bench.VariableTotalKopecks, *cost.DistanceKm)
		bench.TotalPerKmKopecks = PerKmRateKopecks(bench.TotalKopecks, *cost.DistanceKm)
		bench.TotalPerKmWithMarketKopecks = PerKmRateKopecks(bench.TotalWithMarketKopecks, *cost.DistanceKm)
	}
	return bench
}

// ComputeTcoRatioOfSums computes non-additive portfolio ratios strictly as sum(numerator)/sum(denominator).
func ComputeTcoRatioOfSums(cars []GarageCarTcoBenchmark) GarageTcoRatioOfSums {
	totals := GarageTcoRatioOfSums{
		FixedTotalKopecks:           new(big.Int),
		FixedTotalWithMarketKopecks: new(big.Int),
		VariableTotalKopecks:        new(big.Int),
		TotalKopecks:                new(big.Int),
		TotalWithMarketKopecks:      new(big.Int),
	}
	variableForKm := new(big.Int)
	totalForKm := new(big.Int)
	totalWithMarketForKm := new(big.Int)

	for _, car := range cars {
		if car.Days <= 0 {
			continue
		}
		totals.IncludedCars++
		totals.TotalDays += car.Days
		totals.FixedTotalKopecks.Add(totals.FixedTotalKopecks, car.FixedTotalKopecks)
		totals.FixedTotalWithMarketKopecks.Add(totals.FixedTotalWithMarketKopecks, car.FixedTotalWithMarketKopecks)
		totals.VariableTotalKopecks.Add(totals.VariableTotalKopecks, car.VariableTotalKopecks)
		totals.TotalKopecks.Add(totals.TotalKopecks, car.TotalKopecks)
		totals.TotalWithMarketKopecks.Add(totals.TotalWithMarketKopecks, car.TotalWithMarketKopecks)
		if car.MarketAvailable {
			totals.CarsWithMarket++
		}
		if car.DistanceKm != nil && *car.DistanceKm > 0 {
			totals.CarsWithDistance++
			totals.TotalDistanceKm += *car.DistanceKm
			variableForKm.Add(variableForKm, car.VariableTotalKopecks)
			totalForKm.Add(totalForKm, car.TotalKopecks)
			totalWithMarketForKm.Add(totalWithMarketForKm, car.TotalWithMarketKopecks)
		}
	}

	if totals.TotalDays > 0 {
		totals.FixedPerMonthKopecks = MonthlyRateKopecks(totals.FixedTotalKopecks, totals.TotalDays)
		totals.FixedPerMonthWithMarketKopecks = MonthlyRateKopecks(totals.FixedTotalWithMarketKopecks, totals.TotalDays)
		totals.TotalPerMonthKopecks = MonthlyRateKopecks(totals.TotalKopecks, totals.TotalDays)
		totals.TotalPerMonthWithMarketKopecks = MonthlyRateKopecks(totals.TotalWithMarketKopecks, totals.TotalDays)
	}
	if totals.TotalDistanceKm > 0 {
		totals.VariablePerKmKopecks = PerKmRateKopecks(variableForKm, totals.TotalDistanceKm)
		totals.TotalPerKmKopecks = PerKmRateKopecks(totalForKm, totals.TotalDistanceKm)
		totals.TotalPerKmWithMarketKopecks = PerKmRateKopecks(totalWithMarketForKm, totals.TotalDistanceKm)
	}
	return totals
}

func ComparisonYearBounds(cars []GarageCarTcoBenchmark) (minYear, maxYear *int, nominalWarning bool) {
	var lo, hi int
	found := false
	for _, car := range cars {
		for _, y := range car.OwnershipYears {
			if !found {
				lo, hi, found = y, y, true
			} else {
				if y < lo {
					lo = y
				}
				if y > hi {
					hi = y
				}
			}
		}
	}
	if !found {
		return nil, nil, false
	}
	return &lo, &hi, hi > lo
}

func SparklineSharedMax(cars []GarageCarTcoBenchmark) *big.Int {
	peak := new(big.Int)
	for _, car := range cars {
		for _, pt := range car.Sparkline {
			if pt.CashKopecks != nil && pt.CashKopecks.Cmp(peak) > 0 {
				peak.Set(pt.CashKopecks)
			}
		}
	}
	return peak
}

func CalendarDaysBetween(from, to string) int64 {
	start, err1 := time.Parse(time.DateOnly, from)
	end, err2 := time.Parse(time.DateOnly, to)
	if err1 != nil || err2 != nil {
		return 0
	}
	return (end.Unix() - start.Unix()) / 86400
}

// BuildUnifiedInsuranceEvents emits expiring or recently expired policies (latest per policy kind) in the 3-month window.
func BuildUnifiedInsuranceEvents(
	carID CarID,
	carName string,
	role AccessRole,
	policies []InsurancePolicy,
	today, until string,
) (events []GarageCalendarEvent, insurance3m *big.Int, unknownCount int) {
	insurance3m = new(big.Int)
	latestByKind := make(map[InsurancePolicyKind]InsurancePolicy)
	for _, p := range policies {
		prev, ok := latestByKind[p.Kind]
		if !ok || p.EndDate > prev.EndDate || (p.EndDate == prev.EndDate && p.ID > prev.ID) {
			latestByKind[p.Kind] = p
		}
	}
	cutoffPast := AddCalendarDays(today, -30)
	for _, p := range latestByKind {
		if p.EndDate < cutoffPast || p.EndDate > until {
			continue
		}
		daysLeft := CalendarDaysBetween(today, p.EndDate)
		trigger := CalendarTriggerDate
		if p.EndDate < today {
			trigger = CalendarTriggerOverdue
		}
		detail := p.Company
		if p.PolicyNumber != "" {
			detail = fmt.Sprintf("%s · № %s", p.Company, p.PolicyNumber)
		}
		amountSource := "unknown"
		if p.PremiumKopecks != nil {
			amountSource = "policy"
			insurance3m.Add(insurance3m, big.NewInt(int64(*p.PremiumKopecks)))
		} else {
			unknownCount++
		}
		events = append(events, GarageCalendarEvent{
			ID:            fmt.Sprintf("insurance:%d:%d", carID, p.ID),
			CarID:         carID,
			CarName:       carName,
			AccessRole:    role,
			Source:        CalendarSourceInsurance,
			Trigger:       trigger,
			Date:          p.EndDate,
			Title:         fmt.Sprintf("Продление %s", p.Kind.LabelRU()),
			Detail:        detail,
			AmountKopecks: p.PremiumKopecks,
			AmountSource:  amountSource,
			DaysRemaining: &daysLeft,
		})
	}
	return events, insurance3m, unknownCount
}

// TireUsageSummary describes accumulated mileage on a configured tire set.
type TireUsageSummary struct {
	Set    TireSet
	UsedKm int64
}

// BuildUnifiedTireEvents merges seasonal changeover windows and tire lifespan triggers.
func BuildUnifiedTireEvents(
	carID CarID,
	carName string,
	role AccessRole,
	currentSeason *TireSeason,
	sets []TireUsageSummary,
	pace MileageForecast,
	today, until string,
) (events []GarageCalendarEvent, incomplete []GarageCalendarIncompleteItem) {
	// 1. Seasonal changeover trigger based on currently installed season.
	if currentSeason != nil && len(today) == 10 {
		year, _ := strconv.Atoi(today[:4])
		var targetDate, title, detail string
		var targetSeason TireSeason
		if *currentSeason == WinterTires {
			// Spring changeover target: April 15.
			targetSeason = SummerTires
			targetDate = fmt.Sprintf("%04d-04-15", year)
			if today > fmt.Sprintf("%04d-05-31", year) {
				targetDate = fmt.Sprintf("%04d-04-15", year+1)
			}
			title = "Сезонная смена шин на летние"
			detail = "Сейчас установлен зимний комплект"
		} else {
			// Autumn changeover target: October 15.
			targetSeason = WinterTires
			targetDate = fmt.Sprintf("%04d-10-15", year)
			if today > fmt.Sprintf("%04d-11-30", year) {
				targetDate = fmt.Sprintf("%04d-10-15", year+1)
			}
			title = "Сезонная смена шин на зимние"
			detail = "Сейчас установлен летний комплект"
		}
		if targetDate <= until {
			daysLeft := CalendarDaysBetween(today, targetDate)
			trigger := CalendarTriggerDate
			if targetDate < today {
				trigger = CalendarTriggerOverdue
			}
			events = append(events, GarageCalendarEvent{
				ID:            fmt.Sprintf("tire-season:%d:%s:%s", carID, targetSeason, targetDate),
				CarID:         carID,
				CarName:       carName,
				AccessRole:    role,
				Source:        CalendarSourceTireSeason,
				Trigger:       trigger,
				Date:          targetDate,
				Title:         title,
				Detail:        detail,
				AmountKopecks: nil,
				DaysRemaining: &daysLeft,
			})
		}
	}

	// 2. Tire lifespan / wear trigger for sets with configured lifespanKm.
	for _, entry := range sets {
		if entry.Set.LifespanKm == nil || *entry.Set.LifespanKm <= 0 {
			continue
		}
		lifespan := *entry.Set.LifespanKm
		seasonLabel := "летние"
		if entry.Set.Season == WinterTires {
			seasonLabel = "зимние"
		}
		if entry.UsedKm <= 0 {
			incomplete = append(incomplete, GarageCalendarIncompleteItem{
				CarID:      carID,
				CarName:    carName,
				AccessRole: role,
				Kind:       IncompleteTireMileageMissing,
				Title:      fmt.Sprintf("Шины (%s): нет пробега комплекта", seasonLabel),
				Detail:     "Укажите переобувку и замеры одометра, чтобы отслеживать ресурс комплекта.",
			})
			continue
		}
		remainingKm := lifespan - entry.UsedKm
		wearPct := (entry.UsedKm * 100) / lifespan
		if wearPct > 100 {
			wearPct = 100
		}
		name := fmt.Sprintf("Ресурс шин (%s)", seasonLabel)
		if entry.Set.Model != "" {
			name = fmt.Sprintf("Ресурс шин: %s (%s)", entry.Set.Model, seasonLabel)
		}
		if remainingKm <= 0 {
			zero := int64(0)
			events = append(events, GarageCalendarEvent{
				ID:            fmt.Sprintf("tire-wear:%d:%s", carID, entry.Set.Season),
				CarID:         carID,
				CarName:       carName,
				AccessRole:    role,
				Source:        CalendarSourceTireWear,
				Trigger:       CalendarTriggerOverdue,
				Date:          today,
				Title:         name,
				Detail:        fmt.Sprintf("Пробег %d км при ресурсе %d км (100%%)", entry.UsedKm, lifespan),
				AmountKopecks: nil,
				KmRemaining:   &zero,
				WearPercent:   &wearPct,
			})
			continue
		}
		days, hasPace := pace.daysUntil(remainingKm)
		if hasPace && days <= 90 {
			estDate := AddCalendarDays(today, days)
			if estDate <= until {
				d := int64(days)
				events = append(events, GarageCalendarEvent{
					ID:            fmt.Sprintf("tire-wear:%d:%s", carID, entry.Set.Season),
					CarID:         carID,
					CarName:       carName,
					AccessRole:    role,
					Source:        CalendarSourceTireWear,
					Trigger:       CalendarTriggerMileage,
					Date:          estDate,
					Title:         name,
					Detail:        fmt.Sprintf("Износ %d%% · осталось ~%d км", wearPct, remainingKm),
					AmountKopecks: nil,
					KmRemaining:   &remainingKm,
					DaysRemaining: &d,
					WearPercent:   &wearPct,
				})
			}
		} else if wearPct >= 85 {
			events = append(events, GarageCalendarEvent{
				ID:            fmt.Sprintf("tire-wear:%d:%s", carID, entry.Set.Season),
				CarID:         carID,
				CarName:       carName,
				AccessRole:    role,
				Source:        CalendarSourceTireWear,
				Trigger:       CalendarTriggerMileage,
				Date:          until,
				Title:         name,
				Detail:        fmt.Sprintf("Износ %d%% · осталось %d км", wearPct, remainingKm),
				AmountKopecks: nil,
				KmRemaining:   &remainingKm,
				WearPercent:   &wearPct,
			})
		}
	}
	return events, incomplete
}

func SortGarageCalendarEvents(events []GarageCalendarEvent) {
	triggerRank := func(t GarageCalendarTrigger) int {
		if t == CalendarTriggerOverdue {
			return 0
		}
		return 1
	}
	slices.SortFunc(events, func(a, b GarageCalendarEvent) int {
		return cmp.Or(
			cmp.Compare(triggerRank(a.Trigger), triggerRank(b.Trigger)),
			cmp.Compare(a.Date, b.Date),
			cmp.Compare(a.CarID, b.CarID),
			cmp.Compare(a.ID, b.ID),
		)
	})
}

func IsOdometerStale(odometerKm int64, lastReadingDate *string, today string) (bool, string) {
	if odometerKm <= 0 || lastReadingDate == nil || *lastReadingDate == "" {
		return true, "Нет замера одометра — пробеговое ТО и износ шин не прогнозируются."
	}
	age := CalendarDaysBetween(*lastReadingDate, today)
	if age > 60 {
		return true, fmt.Sprintf("Одометр не обновлялся %d дн. (последний замер %s) — прогноз по пробегу устарел.", age, *lastReadingDate)
	}
	return false, ""
}
