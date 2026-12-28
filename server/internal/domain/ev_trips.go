package domain

import (
	"math"
	"math/big"
)

type TripPurpose string

const (
	TripPurposePersonal TripPurpose = "personal"
	TripPurposeBusiness TripPurpose = "business"
)

func (p TripPurpose) Valid() bool {
	return p == TripPurposePersonal || p == TripPurposeBusiness
}

func NormalizeTripPurpose(p TripPurpose) (TripPurpose, error) {
	if p == "" {
		return TripPurposePersonal, nil
	}
	if !p.Valid() {
		return "", &ValidationError{Field: "purpose", Message: "Укажите назначение поездки: personal или business."}
	}
	return p, nil
}

type TripSource string

const (
	TripSourceManual TripSource = "manual"
	TripSourceAuto   TripSource = "auto"
)

func (s TripSource) Valid() bool {
	return s == TripSourceManual || s == TripSourceAuto
}

func NormalizeTripSource(s TripSource) (TripSource, error) {
	if s == "" {
		return TripSourceManual, nil
	}
	if !s.Valid() {
		return "", &ValidationError{Field: "source", Message: "Укажите источник поездки: manual или auto."}
	}
	return s, nil
}

type Powertrain string

const (
	PowertrainICE    Powertrain = "ice"
	PowertrainHybrid Powertrain = "hybrid"
	PowertrainPHEV   Powertrain = "phev"
	PowertrainEV     Powertrain = "ev"
)

func (p Powertrain) Valid() bool {
	return p == PowertrainICE || p == PowertrainHybrid || p == PowertrainPHEV || p == PowertrainEV
}

func NormalizePowertrain(p Powertrain) (Powertrain, error) {
	if p == "" {
		return PowertrainICE, nil
	}
	if !p.Valid() {
		return "", &ValidationError{Field: "powertrain", Message: "Укажите тип силовой установки: ice, hybrid, phev или ev."}
	}
	return p, nil
}

const MaxBatteryCapacityKwh = 500

func ValidateBatteryCapacityKwh(kwh *float64) error {
	if kwh == nil {
		return nil
	}
	if math.IsNaN(*kwh) || math.IsInf(*kwh, 0) || *kwh <= 0 || *kwh > MaxBatteryCapacityKwh {
		return &ValidationError{Field: "batteryCapacityKwh", Message: "Укажите ёмкость батареи от 0 до 500 кВт·ч."}
	}
	return nil
}

type ChargingType string

const (
	ChargingHomeDay   ChargingType = "home_day"
	ChargingHomeNight ChargingType = "home_night"
	ChargingDCFast    ChargingType = "dc_fast"
	ChargingACPublic  ChargingType = "ac_public"
)

var chargingTypeOrder = []ChargingType{ChargingHomeDay, ChargingHomeNight, ChargingDCFast, ChargingACPublic}

func (c ChargingType) Valid() bool {
	return c == ChargingHomeDay || c == ChargingHomeNight || c == ChargingDCFast || c == ChargingACPublic
}

func ValidateChargingType(c *ChargingType) error {
	if c == nil || *c == "" {
		return nil
	}
	if !c.Valid() {
		return &ValidationError{Field: "chargingType", Message: "Укажите тип зарядки: home_day, home_night, dc_fast или ac_public."}
	}
	return nil
}

type EVStatsEntry struct {
	Date          string
	Category      Category
	AmountKopecks Kopecks
	EnergyWh      *int64
	ChargingType  *ChargingType
	OdometerKm    *int64
	BatterySoHPct *float64
	Refund        bool
	// Original expense fields for monetary refund classification.
	OriginalDate         string
	OriginalCategory     *Category
	OriginalEnergyWh     *int64
	OriginalChargingType *ChargingType
}

type EVTariffCost struct {
	ChargingType      ChargingType `json:"chargingType"`
	EnergyKwh         float64      `json:"energyKwh"`
	CostKopecks       int64        `json:"costKopecks"`
	CostPerKwhKopecks *int64       `json:"costPerKwhKopecks"`
}

type EVStats struct {
	ChargingCount            int            `json:"chargingCount"`
	TotalEnergyWh            int64          `json:"totalEnergyWh"`
	TotalKwh                 float64        `json:"totalKwh"`
	DistanceKm               int64          `json:"distanceKm"`
	AverageKwhPer100Km       *float64       `json:"averageKwhPer100Km"`
	TotalChargingKopecks     int64          `json:"totalChargingKopecks"`
	TotalFuelKopecks         int64          `json:"totalFuelKopecks"`
	CostPerKwhKopecks        *int64         `json:"costPerKwhKopecks"`
	Tariffs                  []EVTariffCost `json:"tariffs"`
	ElectricCostPerKmKopecks *int64         `json:"electricCostPerKmKopecks"`
	FuelCostPerKmKopecks     *int64         `json:"fuelCostPerKmKopecks"`
	LatestBatterySoHPct      *float64       `json:"latestBatterySohPct"`
}

func (e EVStatsEntry) hasLinkedOriginal() bool {
	return e.Refund && (e.OriginalDate != "" || e.OriginalCategory != nil || e.OriginalEnergyWh != nil || e.OriginalChargingType != nil)
}

func (e EVStatsEntry) electric() bool {
	if e.hasLinkedOriginal() {
		return e.OriginalEnergyWh != nil || e.OriginalChargingType != nil
	}
	return e.EnergyWh != nil || e.ChargingType != nil
}

func (e EVStatsEntry) effectiveCategory() Category {
	if e.hasLinkedOriginal() && e.OriginalCategory != nil {
		return *e.OriginalCategory
	}
	return e.Category
}

func (e EVStatsEntry) tariffType() *ChargingType {
	if e.hasLinkedOriginal() {
		return e.OriginalChargingType
	}
	return e.ChargingType
}

func (e EVStatsEntry) coverageDate() string {
	if e.Refund && e.OriginalDate != "" {
		return e.OriginalDate
	}
	return e.Date
}

func CalculateEVStats(entries []EVStatsEntry) EVStats {
	stats := EVStats{Tariffs: []EVTariffCost{}}
	type bucket struct {
		wh   int64
		cost int64
	}
	buckets := make(map[ChargingType]*bucket)
	var minOdo, maxOdo int64
	hasOdo := false
	for _, entry := range entries {
		if entry.OdometerKm == nil || *entry.OdometerKm <= 0 {
			continue
		}
		odo := *entry.OdometerKm
		if !hasOdo || odo < minOdo {
			minOdo = odo
		}
		if !hasOdo || odo > maxOdo {
			maxOdo = odo
		}
		hasOdo = true
	}
	minOdoDate, maxOdoDate := "", ""
	if hasOdo {
		for _, entry := range entries {
			if entry.OdometerKm == nil {
				continue
			}
			if *entry.OdometerKm == minOdo && (minOdoDate == "" || entry.Date < minOdoDate) {
				minOdoDate = entry.Date
			}
			if *entry.OdometerKm == maxOdo && (maxOdoDate == "" || entry.Date > maxOdoDate) {
				maxOdoDate = entry.Date
			}
		}
	}
	if hasOdo && maxOdo > minOdo {
		stats.DistanceKm = maxOdo - minOdo
	}

	var coveredEnergyWh int64
	latestSoHDate := ""
	for _, entry := range entries {
		signedAmount := int64(entry.AmountKopecks)
		if entry.Refund {
			signedAmount = -signedAmount
		}
		if entry.BatterySoHPct != nil && (stats.LatestBatterySoHPct == nil || entry.Date >= latestSoHDate) {
			latestSoHDate = entry.Date
			stats.LatestBatterySoHPct = new(float64(*entry.BatterySoHPct))
		}
		signedWh := int64(0)
		if entry.EnergyWh != nil {
			signedWh = *entry.EnergyWh
			if entry.Refund {
				signedWh = -signedWh
			}
		}
		if entry.electric() {
			if !entry.Refund {
				stats.ChargingCount++
			}
			stats.TotalChargingKopecks += signedAmount
			stats.TotalEnergyWh += signedWh
			if stats.DistanceKm > 0 {
				coveredDate := entry.coverageDate()
				if coveredDate > minOdoDate && coveredDate <= maxOdoDate {
					coveredEnergyWh += signedWh
				}
			}
			if chargingType := entry.tariffType(); chargingType != nil && chargingType.Valid() {
				b := buckets[*chargingType]
				if b == nil {
					b = &bucket{}
					buckets[*chargingType] = b
				}
				b.wh += signedWh
				b.cost += signedAmount
			}
		} else if entry.effectiveCategory() == Fuel {
			stats.TotalFuelKopecks += signedAmount
		}
	}

	stats.TotalKwh = float64(stats.TotalEnergyWh) / 1000
	if stats.DistanceKm > 0 {
		if coveredEnergyWh > 0 {
			avg := math.Round((float64(coveredEnergyWh)/10/float64(stats.DistanceKm))*100) / 100
			stats.AverageKwhPer100Km = &avg
		}
		stats.ElectricCostPerKmKopecks = kopecksPerUnit(stats.TotalChargingKopecks, stats.DistanceKm)
		stats.FuelCostPerKmKopecks = kopecksPerUnit(stats.TotalFuelKopecks, stats.DistanceKm)
	}
	if stats.TotalEnergyWh > 0 && stats.TotalChargingKopecks > 0 {
		stats.CostPerKwhKopecks = kopecksPerThousandWh(stats.TotalChargingKopecks, stats.TotalEnergyWh)
	}
	types := append([]ChargingType{}, chargingTypeOrder...)
	for t := range buckets {
		found := false
		for _, ordered := range types {
			if ordered == t {
				found = true
				break
			}
		}
		if !found {
			types = append(types, t)
		}
	}
	for _, t := range types {
		b := buckets[t]
		if b == nil {
			continue
		}
		item := EVTariffCost{ChargingType: t, EnergyKwh: float64(b.wh) / 1000, CostKopecks: b.cost}
		if b.wh > 0 && b.cost > 0 {
			item.CostPerKwhKopecks = kopecksPerThousandWh(b.cost, b.wh)
		}
		stats.Tariffs = append(stats.Tariffs, item)
	}
	return stats
}

func kopecksPerUnit(amount, units int64) *int64 {
	if amount <= 0 || units <= 0 {
		return nil
	}
	value := roundedRatio(big.NewInt(amount), 1, big.NewInt(units)).Int64()
	return &value
}

func kopecksPerThousandWh(amount, wh int64) *int64 {
	if amount <= 0 || wh <= 0 {
		return nil
	}
	value := roundedRatio(big.NewInt(amount), 1000, big.NewInt(wh)).Int64()
	return &value
}
