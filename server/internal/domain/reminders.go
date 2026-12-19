package domain

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"time"
)

// MaintenanceVersion fits in Telegram callback data alongside the car and item IDs.
// Recalculating mileage and urgency leaves this version unchanged.
func MaintenanceVersion(item MaintenanceItem) string {
	sum := sha256.Sum256([]byte(item.UpdatedAt))
	return hex.EncodeToString(sum[:8])
}

func TaskCallback(action string, item MaintenanceItem) string {
	return "task:" + action + ":" + strconv.FormatInt(item.ID, 36) + ":" + MaintenanceVersion(item)
}

func StaleMileage(car Car, today string) bool {
	return car.OdometerUpdatedAt != nil && *car.OdometerUpdatedAt <= AddCalendarDays(today, -30)
}

func FormatDateRU(date string) string {
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return date
	}
	months := [...]string{"января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"}
	return fmt.Sprintf("%d %s %d", day.Day(), months[day.Month()-1], day.Year())
}

func FormatOdometerRU(km int64) string {
	digits := strconv.FormatInt(km, 10)
	var label strings.Builder
	for i, digit := range digits {
		if i > 0 && (len(digits)-i)%3 == 0 {
			label.WriteRune('\u202f')
		}
		label.WriteRune(digit)
	}
	return label.String() + " км"
}
