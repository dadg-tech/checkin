package domain

import (
	"math"
	"math/big"
	"time"
)

type Kopecks int64

type Category string

const (
	Fuel        Category = "fuel"
	Service     Category = "service"
	Wash        Category = "wash"
	Parking     Category = "parking"
	Insurance   Category = "insurance"
	TireExpense Category = "tires"
	Other       Category = "other"
)

type EntrySource string

const (
	Manual     EntrySource = "manual"
	QR         EntrySource = "qr"
	Photo      EntrySource = "photo"
	Voice      EntrySource = "voice"
	Sber       EntrySource = "sber"
	Tbank      EntrySource = "tbank"
	Alfa       EntrySource = "alfa"
	VTB        EntrySource = "vtb"
	Ozon       EntrySource = "ozon"
	YandexPay  EntrySource = "yandex_pay"
	Raiffeisen EntrySource = "raiffeisen"
	Notice     EntrySource = "notice"
	Bank       EntrySource = "bank"
)

type PhotoStyle string

const (
	Cover  PhotoStyle = "cover"
	Studio PhotoStyle = "studio"
)

type Expense struct {
	LedgerCurrency        string            `json:"ledgerCurrency,omitempty"`
	Exchange              *ExpenseExchange  `json:"exchange,omitempty"`
	ID                    int64             `json:"id"`
	Date                  string            `json:"date"`
	TripID                *int64            `json:"tripId,omitempty"`
	DatePrecision         DatePrecision     `json:"datePrecision"`
	Category              Category          `json:"category"`
	Subcategory           string            `json:"subcategory,omitempty"`
	Amount                Kopecks           `json:"amountKopecks"`
	LitersML              *int64            `json:"-"`
	OdometerKm            *int64            `json:"odometerKm"`
	IsFullTank            bool              `json:"isFullTank"`
	TankStatus            TankStatus        `json:"tankStatus"`
	MissedPrevious        bool              `json:"missedPrevious"`
	Comment               string            `json:"comment"`
	Source                EntrySource       `json:"source"`
	ExternalTransactionID *string           `json:"externalTransactionId"`
	OFDFiscalKey          string            `json:"ofdFiscalKey,omitempty"`
	EnergyWh              *int64            `json:"energyWh,omitempty"`
	ChargingType          *ChargingType     `json:"chargingType,omitempty"`
	BatterySoHPct         *float64          `json:"batterySohPct,omitempty"`
	LineItems             []ExpenseLineItem `json:"lineItems"`
	RefundOfExpenseID     *int64            `json:"refundOfExpenseId"`
	RefundReason          string            `json:"refundReason,omitempty"`
	IsRefund              bool              `json:"isRefund"`
	Links                 []ExpenseLink     `json:"links"`
	BudgetMaintenanceID   *int64            `json:"budgetMaintenanceId,omitempty"`
	BudgetTemplateID      *int64            `json:"budgetTemplateId,omitempty"`
	AttachmentCount       int               `json:"attachmentCount"`
	CreatedBy             *RecordAuthor     `json:"createdBy,omitempty"`
	CreatedAt             string            `json:"createdAt"`
	UpdatedAt             string            `json:"updatedAt"`
}

type Reading struct {
	ID            int64           `json:"id"`
	OdometerKm    int64           `json:"odometerKm"`
	RecordedDate  string          `json:"recordedDate"`
	Source        string          `json:"source"`
	ExpenseID     *int64          `json:"expenseId"`
	ServiceLogID  *int64          `json:"serviceLogId"`
	CreatedBy     *RecordAuthor   `json:"createdBy,omitempty"`
	CreatedAt     string          `json:"createdAt"`
	CaptureSource TelemetrySource `json:"captureSource,omitempty"`
	ObservedAt    string          `json:"observedAt,omitempty"`
}

type StudioLight struct {
	X  float64 `json:"x"`
	Y  float64 `json:"y"`
	RX float64 `json:"rx"`
	RY float64 `json:"ry"`
}

type Car struct {
	Currency           string        `json:"currency,omitempty"`
	ID                 int64         `json:"id"`
	Name               string        `json:"name"`
	Spec               string        `json:"spec"`
	Plate              string        `json:"plate"`
	OdometerKm         int64         `json:"odometerKm"`
	OdometerUpdatedAt  *string       `json:"odometerUpdatedAt"`
	VIN                string        `json:"-"`
	PhotoPath          *string       `json:"-"`
	PhotoUpdatedAt     *string       `json:"-"`
	PhotoFocalY        int64         `json:"photoFocalY"`
	PhotoStyle         PhotoStyle    `json:"photoStyle"`
	StudioLights       []StudioLight `json:"studioLights,omitempty"`
	BodyCode           string        `json:"bodyCode"`
	CoverCatalogID     string        `json:"coverCatalogId"`
	CoverSource        string        `json:"coverSource"`
	CoverPinned        bool          `json:"-"`
	ArchivedAt         *string       `json:"archivedAt"`
	Powertrain         Powertrain    `json:"powertrain"`
	BatteryCapacityKwh *float64      `json:"batteryCapacityKwh,omitempty"`
	FuelStats          FuelStats     `json:"fuelStats"`
}

type FuelStats struct {
	AvgLitersPer100Km         *float64 `json:"avgLitersPer100Km"`
	LastPricePerLiterKopecks  *big.Int `json:"lastPricePerLiterKopecks"`
	Baseline90dLitersPer100Km *float64 `json:"baseline90dLitersPer100Km,omitempty"`
	TankVolumeLiters          *float64 `json:"tankVolumeLiters,omitempty"`
	EstimatedRangeKm          *int64   `json:"estimatedRangeKm,omitempty"`
	ConsumptionAnomalyPercent *int     `json:"consumptionAnomalyPercent,omitempty"`
}

func EnrichFuelStats(stats *FuelStats, tankLiters, baseline90d *float64) {
	stats.TankVolumeLiters = tankLiters
	stats.Baseline90dLitersPer100Km = nil
	stats.EstimatedRangeKm = nil
	stats.ConsumptionAnomalyPercent = nil
	if baseline90d != nil {
		stats.Baseline90dLitersPer100Km = new(math.Round(*baseline90d*10) / 10)
	}
	rate := stats.AvgLitersPer100Km
	if rate == nil || *rate <= 0 {
		rate = stats.Baseline90dLitersPer100Km
	}
	if tankLiters != nil && *tankLiters > 0 && rate != nil && *rate > 0 {
		stats.EstimatedRangeKm = new(int64(math.Round(*tankLiters / *rate * 100)))
	}
	if avg := stats.AvgLitersPer100Km; avg != nil && baseline90d != nil && *baseline90d > 0 {
		pct := (*avg - *baseline90d) / *baseline90d * 100
		// Allow for floating-point error at the exact threshold.
		if pct > 15+1e-12 {
			stats.ConsumptionAnomalyPercent = new(int(math.Round(pct)))
		}
	}
}

type FuelPricePoint struct {
	ExpenseID            int64    `json:"expenseId"`
	Date                 string   `json:"date"`
	PricePerLiterKopecks *big.Int `json:"pricePerLiterKopecks"`
}

type FuelConsumptionPoint struct {
	ExpenseID      int64    `json:"expenseId"`
	Date           string   `json:"date"`
	StartDate      string   `json:"startDate,omitempty"`
	LitersPer100Km *float64 `json:"litersPer100Km"`
}

type FuelCompletion struct {
	Expense
	Liters     *float64 `json:"liters"`
	Missing    string   `json:"missing"`
	Reconciled bool     `json:"reconciled"`
	AfterKm    int64    `json:"afterKm,omitempty"`
	BeforeKm   int64    `json:"beforeKm,omitempty"`
}

type FuelCompletionCheck struct {
	Month      string `json:"month"`
	UpdatedAt  string `json:"updatedAt"`
	Reconciled bool   `json:"reconciled"`
}

type FuelHistory struct {
	Prices      []FuelPricePoint       `json:"prices"`
	Consumption []FuelConsumptionPoint `json:"consumption"`
	Completion  *FuelCompletion        `json:"completion,omitempty"`
	Guidance    string                 `json:"guidance,omitempty"`
}

type CategorySummary struct {
	Category     Category `json:"category"`
	TotalKopecks *big.Int `json:"totalKopecks"`
	Count        int64    `json:"count"`
	SharePercent int64    `json:"sharePercent"`
}

type NormReason struct {
	Category     Category `json:"category"`
	TotalKopecks *big.Int `json:"totalKopecks"`
}

type RecurringBacktest struct {
	Months                   int      `json:"months"`
	MeanAbsoluteErrorKopecks *big.Int `json:"meanAbsoluteErrorKopecks"`
	LastMonth                string   `json:"lastMonth"`
	ExpectedKopecks          *big.Int `json:"expectedKopecks"`
	ActualKopecks            *big.Int `json:"actualKopecks"`
}

type MonthlyNorm struct {
	Backtest                  *RecurringBacktest `json:"backtest,omitempty"`
	RecurringKopecks          *big.Int           `json:"recurringKopecks,omitempty"`
	BudgetFuelKopecks         *big.Int           `json:"budgetFuelKopecks,omitempty"`
	BudgetOtherRunningKopecks *big.Int           `json:"budgetOtherRunningKopecks,omitempty"`
	RegularKopecks            *big.Int           `json:"regularKopecks"`
	ReserveKopecks            *big.Int           `json:"reserveKopecks"`
	OneOffKopecks             *big.Int           `json:"oneOffKopecks"`
	TotalKopecks              *big.Int           `json:"totalKopecks"`
	HistoryMonths             int                `json:"historyMonths"`
	Reason                    *NormReason        `json:"reason,omitempty"`
}

// OwnershipCost contains accrued costs over the tracked part of the period.
// Market price changes are an opt-in estimate, calculated from the web cache.
type OwnershipCost struct {
	From               string   `json:"from"`
	Through            string   `json:"through"`
	Days               int64    `json:"days"`
	DistanceKm         *int64   `json:"distanceKm"`
	FuelWashKopecks    *big.Int `json:"fuelWashKopecks"`
	ParkingKopecks     *big.Int `json:"parkingKopecks"`
	OtherKopecks       *big.Int `json:"otherKopecks"`
	ServiceKopecks     *big.Int `json:"serviceKopecks"`
	InsuranceKopecks   *big.Int `json:"insuranceKopecks"`
	TiresKopecks       *big.Int `json:"tiresKopecks"`
	TireSets           int      `json:"tireSets"`
	TireMileageMissing bool     `json:"tireMileageMissing"`
}

type SummaryPeriod string

const (
	SummaryMonth SummaryPeriod = "month"
	SummaryYear  SummaryPeriod = "year"
	SummaryAll   SummaryPeriod = "all"
)

type Summary struct {
	ReconciledAt      string            `json:"reconciledAt,omitempty"`
	Month             string            `json:"month"`
	TotalKopecks      *big.Int          `json:"totalKopecks"`
	EntryCount        int64             `json:"entryCount"`
	FuelCount         int64             `json:"fuelCount"`
	ServiceVisitCount int64             `json:"serviceVisitCount"`
	TotalLiters       float64           `json:"totalLiters"`
	DistanceKm        *int64            `json:"distanceKm"`
	DistanceCoverage  PeriodCoverage    `json:"distanceCoverage"`
	CostPerKmKopecks  *big.Int          `json:"costPerKmKopecks"`
	CostPerDayKopecks *big.Int          `json:"costPerDayKopecks"`
	TrackingStartedOn *string           `json:"trackingStartedOn"`
	ByCategory        []CategorySummary `json:"byCategory"`
	AvailableMonths   []string          `json:"availableMonths"`
	MonthlyNorm       *MonthlyNorm      `json:"monthlyNorm,omitempty"`
	Forecast          *Forecast         `json:"forecast,omitempty"`
	OwnershipCost     *OwnershipCost    `json:"ownershipCost,omitempty"`
}

func Today() string {
	return Now().Format(time.DateOnly)
}

// MaxClientDate is the latest local calendar date at this instant (UTC+14).
func MaxClientDate(now time.Time) string {
	return now.UTC().Add(14 * time.Hour).Format(time.DateOnly)
}

func MaxClientToday() string {
	return MaxClientDate(time.Now())
}

func CurrentMonth() string {
	return Now().Format("2006-01")
}

func Timestamp() string {
	return time.Now().UTC().Format(time.RFC3339Nano)
}
