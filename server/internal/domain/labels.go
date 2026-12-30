package domain

import (
	"fmt"
	"math/big"
	"strings"
	"time"
)

func CategoryLabelRU(c Category) string {
	switch c {
	case Fuel:
		return "Топливо"
	case Service:
		return "Сервис"
	case Wash:
		return "Мойка"
	case Parking:
		return "Парковка"
	case Insurance:
		return "Страховка"
	case TireExpense:
		return "Шины"
	case Other:
		return "Другое"
	default:
		return string(c)
	}
}

func ServiceLogKindLabelRU(k ServiceLogKind) string {
	switch k {
	case LogService:
		return "ТО"
	case LogRepair:
		return "Ремонт"
	case LogDocument:
		return "Документы"
	default:
		return string(k)
	}
}

func FormatMonthRU(month time.Time) string {
	names := [...]string{"Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
		"Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь"}
	return fmt.Sprintf("%s %d", names[month.Month()-1], month.Year())
}

// FormatRublesRU formats integer kopecks for Russian human-readable messages (e.g. "3 200 ₽" or "3 200,50 ₽").
func FormatRublesRU(k Kopecks) string {
	return FormatRublesTotalRU(big.NewInt(int64(k)))
}

func FormatRublesTotalRU(k *big.Int) string {
	digits := fmt.Sprintf("%03d", new(big.Int).Abs(k))
	whole, rem := digits[:len(digits)-2], digits[len(digits)-2:]
	sign := ""
	if k.Sign() < 0 {
		sign = "−"
	}
	var spaced strings.Builder
	for i, ch := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			spaced.WriteByte(' ')
		}
		spaced.WriteRune(ch)
	}
	if rem == "00" {
		return fmt.Sprintf("%s%s ₽", sign, spaced.String())
	}
	return fmt.Sprintf("%s%s,%s ₽", sign, spaced.String(), rem)
}
