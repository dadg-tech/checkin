package domain

import (
	"fmt"
	"math"
	"math/bits"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

type ParkingCityCode string

const (
	DefaultParkingWarnMinutes = 10
	MaxParkingPhotoBytes      = 10 << 20
)

type ParkingSession struct {
	ID                int64           `json:"id"`
	CarID             CarID           `json:"carId"`
	SpotNote          string          `json:"spotNote"`
	ZoneCode          string          `json:"zoneCode"`
	CityCode          ParkingCityCode `json:"cityCode"`
	Latitude          *float64        `json:"latitude"`
	Longitude         *float64        `json:"longitude"`
	HasPhoto          bool            `json:"hasPhoto"`
	PhotoURL          string          `json:"photoUrl,omitempty"`
	StartedAt         string          `json:"startedAt"`
	ExpiresAt         *string         `json:"expiresAt"`
	WarnMinutes       int             `json:"warnMinutes"`
	WarnSentAt        *string         `json:"warnSentAt"`
	HourlyRateKopecks *int64          `json:"hourlyRateKopecks"`
	ExpenseID         *int64          `json:"expenseId"`
	CreatedBy         *RecordAuthor   `json:"createdBy"`
	EndedAt           *string         `json:"endedAt"`
	CreatedAt         string          `json:"createdAt"`
	UpdatedAt         string          `json:"updatedAt"`
}

type StartParkingInput struct {
	SpotNote          string          `json:"spotNote"`
	ZoneCode          string          `json:"zoneCode"`
	CityCode          ParkingCityCode `json:"cityCode"`
	Latitude          *float64        `json:"latitude"`
	Longitude         *float64        `json:"longitude"`
	DurationMinutes   *int            `json:"durationMinutes"`
	WarnMinutes       *int            `json:"warnMinutes"`
	HourlyRateKopecks *int64          `json:"hourlyRateKopecks"`
}

type UpdateParkingInput struct {
	SpotNote          *string          `json:"spotNote"`
	ZoneCode          *string          `json:"zoneCode"`
	CityCode          *ParkingCityCode `json:"cityCode"`
	Latitude          *float64         `json:"latitude"`
	Longitude         *float64         `json:"longitude"`
	ClearLocation     bool             `json:"-"`
	DurationMinutes   *int             `json:"durationMinutes"`
	ExtendMinutes     *int             `json:"extendMinutes"`
	ClearTimer        bool             `json:"clearTimer"`
	HourlyRateKopecks *int64           `json:"hourlyRateKopecks"`
	ClearHourlyRate   bool             `json:"-"`
}

type RecordParkingExpenseInput struct {
	AmountKopecks int64  `json:"amountKopecks"`
	Date          string `json:"date"`
	Comment       string `json:"comment"`
	Finish        bool   `json:"finish"`
	TripID        *int64 `json:"tripId,omitempty"`
}

func (in *StartParkingInput) Validate() error {
	for _, field := range []struct {
		name  string
		value *string
		max   int
	}{{"spotNote", &in.SpotNote, 120}, {"zoneCode", &in.ZoneCode, 32}} {
		if strings.ContainsFunc(*field.value, unicode.IsControl) {
			return &ValidationError{Field: field.name, Message: "Уберите управляющие символы."}
		}
		*field.value = strings.TrimSpace(*field.value)
		if utf8.RuneCountInString(*field.value) > field.max {
			return &ValidationError{Field: field.name, Message: fmt.Sprintf("Максимум %d символов.", field.max)}
		}
	}
	switch in.CityCode {
	case "", "msk", "spb", "kzn":
	default:
		return &ValidationError{Field: "cityCode", Message: "Выберите доступный город."}
	}
	if (in.Latitude == nil) != (in.Longitude == nil) {
		return &ValidationError{Field: "latitude", Message: "Укажите широту и долготу вместе."}
	}
	if in.Latitude != nil && !(math.Abs(*in.Latitude) <= 90 && math.Abs(*in.Longitude) <= 180) {
		return &ValidationError{Field: "latitude", Message: "Укажите корректные координаты."}
	}
	if err := ValidateParkingMinutes("durationMinutes", in.DurationMinutes); err != nil {
		return err
	}
	if in.WarnMinutes != nil && (*in.WarnMinutes < 1 || *in.WarnMinutes > 120) {
		return &ValidationError{Field: "warnMinutes", Message: "Укажите от 1 до 120 минут."}
	}
	if in.HourlyRateKopecks != nil && (*in.HourlyRateKopecks < 1 || *in.HourlyRateKopecks > 10_000_000) {
		return &ValidationError{Field: "hourlyRateKopecks", Message: "Укажите тариф от 1 копейки до 100 000 ₽ в час."}
	}
	return nil
}

func ValidateParkingMinutes(field string, minutes *int) error {
	if minutes != nil && (*minutes < 5 || *minutes > 1440) {
		return &ValidationError{Field: field, Message: "Укажите от 5 до 1440 минут."}
	}
	return nil
}

func FormatParkingSMS(city ParkingCityCode, zone, plate string, hours int, action string) (number string, body string) {
	var prefix, suffix, extend, stop string
	switch city {
	case "msk":
		number, extend, stop = "7757", "Х%d", "С"
	case "spb":
		number, suffix, extend, stop = "3065", "*B", "X*%d*0", "S"
	case "kzn":
		number, prefix, extend, stop = "3116", "Р16*", "Р16*Х*%d", "Р16*С"
	default:
		return "", ""
	}
	switch action {
	case "start":
		plate = strings.ToUpper(strings.Join(strings.Fields(plate), ""))
		body = fmt.Sprintf("%s%s*%s*%d%s", prefix, strings.TrimSpace(zone), plate, hours, suffix)
	case "extend":
		body = fmt.Sprintf(extend, hours)
	case "stop":
		body = stop
	default:
		return "", ""
	}
	return number, body
}

func EstimateParkingCostKopecks(startedAt, endAt time.Time, hourlyRateKopecks int64) int64 {
	elapsed := endAt.Sub(startedAt)
	if hourlyRateKopecks <= 0 || elapsed <= 0 {
		return 0
	}
	high, low := bits.Mul64(uint64(elapsed), uint64(hourlyRateKopecks))
	const nanosPerRubleDivisor = uint64(time.Hour) * 100
	if high >= nanosPerRubleDivisor {
		return math.MaxInt64 / 100 * 100
	}
	rubles, remainder := bits.Div64(high, low, nanosPerRubleDivisor)
	if rubles >= math.MaxInt64/100 {
		return math.MaxInt64 / 100 * 100
	}
	if remainder != 0 {
		rubles++
	}
	return int64(rubles) * 100
}

func ParkingAppURL(base *url.URL, carID CarID) string {
	if base == nil {
		return ""
	}
	link := *base
	if link.Path == "" {
		link.Path = "/"
	}
	query := link.Query()
	query.Set("car", strconv.FormatInt(int64(carID), 10))
	query.Set("action", "parking")
	link.RawQuery = query.Encode()
	return link.String()
}
