package domain

import (
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type TireSeason string

const (
	SummerTires TireSeason = "summer"
	WinterTires TireSeason = "winter"
)

func (s TireSeason) Valid() bool {
	return s == SummerTires || s == WinterTires
}

const (
	TireTreadSummerMinTenths    = 30
	TireTreadWinterMinTenths    = 40
	TireTreadMaxTenths          = 300
	DefaultTireRotationInterval = int64(10000)
	TireChangeoverStreakDays    = 5
	TireChangeoverThresholdC    = 7.0
)

type TireSetDetails struct {
	Model             string  `json:"model"`
	Size              string  `json:"size"`
	PurchaseDate      *string `json:"purchaseDate"`
	PurchaseExpenseID *int64  `json:"purchaseExpenseId"`
	LifespanKm        *int64  `json:"lifespanKm"`
	StorageLocation   string  `json:"storageLocation"`
}

func (details *TireSetDetails) Validate() error {
	details.Model = strings.TrimSpace(details.Model)
	details.Size = strings.TrimSpace(details.Size)
	details.StorageLocation = strings.TrimSpace(details.StorageLocation)
	for _, field := range []struct {
		name  string
		value string
		max   int
	}{
		{"model", details.Model, 120},
		{"size", details.Size, 80},
		{"storageLocation", details.StorageLocation, 160},
	} {
		if err := ValidateLength(field.name, field.value, field.max); err != nil {
			return err
		}
	}
	if details.PurchaseExpenseID != nil {
		if *details.PurchaseExpenseID < 1 || details.PurchaseDate == nil {
			return &ValidationError{"purchaseExpenseId", "Выберите расход за день покупки шин."}
		}
		if details.LifespanKm == nil || *details.LifespanKm < 1 || *details.LifespanKm > 9999999 {
			return &ValidationError{"lifespanKm", "Укажите ресурс комплекта от 1 до 9 999 999 км."}
		}
	} else if details.LifespanKm != nil {
		return &ValidationError{"purchaseExpenseId", "Для расчёта износа выберите расход на покупку шин."}
	}
	if details.PurchaseDate != nil {
		return ValidateDate("purchaseDate", *details.PurchaseDate)
	}
	return nil
}

type TireSet struct {
	Season TireSeason `json:"season"`
	TireSetDetails
	AccruedKm             int64  `json:"accruedKm"`
	LastOdometerKm        *int64 `json:"lastOdometerKm"`
	RotationIntervalKm    *int64 `json:"rotationIntervalKm"`
	LastRotationKm        *int64 `json:"lastRotationKm"`
	LastRotationTrackedKm *int64 `json:"lastRotationTrackedKm"`
	MinTreadTenths        *int   `json:"minTreadTenths"`
	TreadWarning          bool   `json:"treadWarning"`
	RotationDue           bool   `json:"rotationDue"`
	RotationKmRemaining   int64  `json:"rotationKmRemaining"`
}

type TireChangeoverInput struct {
	Season     TireSeason `json:"season"`
	Date       string     `json:"date"`
	OdometerKm int64      `json:"odometerKm"`
}

func (c TireChangeoverInput) Validate() error {
	if !c.Season.Valid() {
		return &ValidationError{"season", "Выберите летний или зимний комплект."}
	}
	if err := ValidateDate("date", c.Date); err != nil {
		return err
	}
	if c.Date > MaxClientToday() {
		return &ValidationError{"date", "Переобувка не может быть в будущем."}
	}
	if c.OdometerKm < 1 || c.OdometerKm > 9999999 {
		return &ValidationError{"odometerKm", "Укажите целый пробег от 1 до 9999999 км."}
	}
	return nil
}

type TireChangeover struct {
	ID int64 `json:"id"`
	TireChangeoverInput
}

type TireTreadLogInput struct {
	Season     TireSeason `json:"season"`
	MeasuredOn string     `json:"measuredOn"`
	FLMmTenths *int       `json:"flMmTenths"`
	FRMmTenths *int       `json:"frMmTenths"`
	RLMmTenths *int       `json:"rlMmTenths"`
	RRMmTenths *int       `json:"rrMmTenths"`
	OdometerKm int64      `json:"odometerKm"`
	Note       string     `json:"note"`
}

func (in *TireTreadLogInput) Normalize() error {
	if !in.Season.Valid() {
		return &ValidationError{"season", "Выберите летний или зимний комплект."}
	}
	if err := ValidateDate("measuredOn", in.MeasuredOn); err != nil {
		return err
	}
	if in.MeasuredOn > MaxClientToday() {
		return &ValidationError{"measuredOn", "Дата замера не может быть в будущем."}
	}
	for _, field := range []struct {
		name  string
		value *int
	}{
		{"flMmTenths", in.FLMmTenths},
		{"frMmTenths", in.FRMmTenths},
		{"rlMmTenths", in.RLMmTenths},
		{"rrMmTenths", in.RRMmTenths},
	} {
		if field.value == nil {
			return &ValidationError{field.name, "Укажите глубину протектора для каждого колеса."}
		}
		if *field.value < 0 || *field.value > TireTreadMaxTenths {
			return &ValidationError{field.name, "Укажите глубину протектора от 0 до 30.0 мм с шагом 0.1 мм."}
		}
	}
	if in.OdometerKm < 1 || in.OdometerKm > 9999999 {
		return &ValidationError{"odometerKm", "Укажите целый пробег от 1 до 9999999 км."}
	}
	in.Note = strings.TrimSpace(in.Note)
	if strings.ContainsFunc(in.Note, func(r rune) bool {
		return unicode.IsControl(r) || r == '\u2028' || r == '\u2029'
	}) {
		return &ValidationError{"note", "Введите комментарий в одну строку без управляющих символов."}
	}
	if utf8.RuneCountInString(in.Note) > 280 {
		return &ValidationError{"note", fmt.Sprintf("Максимальная длина — %d символов.", 280)}
	}
	return nil
}

type TireTreadLog struct {
	ID         int64      `json:"id"`
	Season     TireSeason `json:"season"`
	MeasuredOn string     `json:"measuredOn"`
	FLMmTenths int        `json:"flMmTenths"`
	FRMmTenths int        `json:"frMmTenths"`
	RLMmTenths int        `json:"rlMmTenths"`
	RRMmTenths int        `json:"rrMmTenths"`
	OdometerKm int64      `json:"odometerKm"`
	Note       string     `json:"note"`
	CreatedAt  string     `json:"createdAt"`
}

type TireTreadLogs struct {
	Logs []TireTreadLog `json:"logs"`
}

type TireRotationInput struct {
	Season TireSeason `json:"season"`
}

// TireTreadMin returns the smallest measured tread across the four wheels.
func TireTreadMin(log TireTreadLog) int {
	minTread := min(log.FLMmTenths, log.FRMmTenths)
	minTread = min(minTread, log.RLMmTenths)
	return min(minTread, log.RRMmTenths)
}

// TireTreadWarning reports whether the minimum tread is below the legal-safe
// threshold for the set's season.
func TireTreadWarning(season TireSeason, minTreadTenths int) bool {
	switch season {
	case SummerTires:
		return minTreadTenths < TireTreadSummerMinTenths
	case WinterTires:
		return minTreadTenths < TireTreadWinterMinTenths
	default:
		return false
	}
}

// AccrueTireMileage adds a positive odometer delta to the tracked mileage.
// A nil or newer last odometer seeds the baseline without accruing; negative
// deltas (odometer rollback or stale reads) are ignored and never decrease the
// tracked mileage.
func AccrueTireMileage(trackedKm int64, lastOdometerKm *int64, currentOdometerKm int64) (int64, *int64, int64) {
	if trackedKm < 0 {
		trackedKm = 0
	}
	if lastOdometerKm != nil && *lastOdometerKm < 0 {
		lastOdometerKm = nil
	}
	if currentOdometerKm <= 0 {
		if lastOdometerKm == nil {
			return trackedKm, nil, 0
		}
		last := *lastOdometerKm
		return trackedKm, &last, 0
	}
	if lastOdometerKm == nil {
		current := currentOdometerKm
		return trackedKm, &current, 0
	}
	if currentOdometerKm <= *lastOdometerKm {
		last := *lastOdometerKm
		return trackedKm, &last, 0
	}
	gained := currentOdometerKm - *lastOdometerKm
	current := currentOdometerKm
	return trackedKm + gained, &current, gained
}

type TireRotationStatus struct {
	Due             bool  `json:"due"`
	IntervalKm      int64 `json:"intervalKm"`
	KmSinceRotation int64 `json:"kmSinceRotation"`
	KmRemaining     int64 `json:"kmRemaining"`
}

func TireRotationDue(intervalKm, lastRotationTrackedKm *int64, trackedKm int64) TireRotationStatus {
	interval := DefaultTireRotationInterval
	if intervalKm != nil {
		interval = *intervalKm
	}
	status := TireRotationStatus{IntervalKm: interval}
	if interval <= 0 {
		return status
	}
	if trackedKm < 0 {
		trackedKm = 0
	}
	baseline := int64(0)
	if lastRotationTrackedKm != nil && *lastRotationTrackedKm > 0 {
		baseline = *lastRotationTrackedKm
	}
	if trackedKm > baseline {
		status.KmSinceRotation = trackedKm - baseline
	}
	if status.KmSinceRotation >= interval {
		status.Due = true
		return status
	}
	status.KmRemaining = interval - status.KmSinceRotation
	return status
}

type TireWeatherChangeover struct {
	CurrentSeason     TireSeason `json:"currentSeason"`
	ChangeRecommended bool       `json:"changeRecommended"`
	TargetSeason      TireSeason `json:"targetSeason,omitempty"`
	ConsecutiveDays   int        `json:"consecutiveDays"`
}

// EvaluateTireWeatherChangeover recommends switching summer tires to winter
// after five consecutive days below +7 C, or winter tires to summer after five
// consecutive days above +7 C. Missing readings and date gaps reset a streak.
func EvaluateTireWeatherChangeover(current TireSeason, today string, dates []string, minTemps []*float64) TireWeatherChangeover {
	status := TireWeatherChangeover{CurrentSeason: current}
	if !current.Valid() || len(dates) != len(minTemps) {
		return status
	}
	var last time.Time
	streak, best := 0, 0
	for i, iso := range dates {
		day, err := time.Parse(time.DateOnly, iso)
		if err != nil || iso < today || iso <= last.Format(time.DateOnly) {
			continue
		}
		if !last.IsZero() && !day.Equal(last.AddDate(0, 0, 1)) {
			streak = 0
		}
		last = day
		temp := minTemps[i]
		if temp == nil {
			streak = 0
			continue
		}
		qualifies := *temp < TireChangeoverThresholdC
		if current == WinterTires {
			qualifies = *temp > TireChangeoverThresholdC
		}
		if qualifies {
			streak++
			if streak > best {
				best = streak
			}
		} else {
			streak = 0
		}
	}
	status.ConsecutiveDays = best
	if best >= TireChangeoverStreakDays {
		status.ChangeRecommended = true
		if current == SummerTires {
			status.TargetSeason = WinterTires
		} else {
			status.TargetSeason = SummerTires
		}
	}
	return status
}

type Tires struct {
	Sets              []TireSet             `json:"sets"`
	Changeovers       []TireChangeover      `json:"changeovers"`
	TreadLogs         []TireTreadLog        `json:"treadLogs"`
	WeatherChangeover TireWeatherChangeover `json:"weatherChangeover"`
}
