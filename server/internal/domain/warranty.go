package domain

import (
	"regexp"
	"strings"
	"unicode"
)

type WarrantyInput struct {
	ExpenseID    *int64 `json:"expenseId,omitempty"`
	ServiceLogID *int64 `json:"serviceLogId,omitempty"`
	Title        string `json:"title"`
	StartDate    string `json:"startDate"`
	Months       int64  `json:"months"`
	StartKm      *int64 `json:"startKm"`
	DistanceKm   *int64 `json:"distanceKm"`
}

type Warranty struct {
	WarrantyInput
	ID              string  `json:"id"`
	EndDate         string  `json:"endDate"`
	EndKm           *int64  `json:"endKm"`
	EstimatedDate   *string `json:"estimatedDate"`
	Expired         bool    `json:"expired"`
	DueSoon         bool    `json:"dueSoon"`
	AttachmentCount int     `json:"attachmentCount"`
	NotifiedAt      *string `json:"-"`
}

var warrantyID = regexp.MustCompile("^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")

func (w *WarrantyInput) Validate(id, latestDate string) error {
	if !warrantyID.MatchString(id) {
		return &ValidationError{"id", "Некорректный идентификатор гарантии."}
	}
	if (w.ExpenseID == nil) == (w.ServiceLogID == nil) || w.ExpenseID != nil && *w.ExpenseID <= 0 || w.ServiceLogID != nil && *w.ServiceLogID <= 0 {
		return &ValidationError{"target", "Выберите расход или работу."}
	}
	w.Title = strings.TrimSpace(w.Title)
	if w.Title == "" || strings.IndexFunc(w.Title, unicode.IsControl) >= 0 {
		return &ValidationError{"title", "Укажите название запчасти или работы в одну строку."}
	}
	if err := ValidateLength("title", w.Title, 120); err != nil {
		return err
	}
	if err := ValidateDate("startDate", w.StartDate); err != nil {
		return err
	}
	if w.StartDate > latestDate {
		return &ValidationError{"startDate", "Дата начала не может быть в будущем."}
	}
	if w.Months < 1 || w.Months > 120 {
		return &ValidationError{"months", "Укажите срок от 1 до 120 месяцев."}
	}
	if (w.StartKm == nil) != (w.DistanceKm == nil) {
		return &ValidationError{"startKm", "Укажите начальный пробег и лимит вместе."}
	}
	if w.DistanceKm != nil && (*w.DistanceKm < 1 || *w.DistanceKm > 1000000 || *w.StartKm < 0 || *w.StartKm > 9999999) {
		return &ValidationError{"distanceKm", "Проверьте начальный пробег и лимит гарантии."}
	}
	return nil
}

const WarrantyDueSoonDays = 14

func (w *Warranty) Evaluate(car Car, today string, forecast MileageForecast) {
	w.EndKm, w.EstimatedDate = nil, nil
	w.EndDate = AddCalendarMonths(w.StartDate, w.Months)
	w.Expired = w.EndDate < today
	deadline := w.EndDate
	if w.DistanceKm != nil {
		limit := *w.StartKm + *w.DistanceKm
		w.EndKm = &limit
		remaining := limit - car.OdometerKm
		w.Expired = w.Expired || remaining <= 0
		if !w.Expired && car.OdometerKm >= *w.StartKm && car.OdometerUpdatedAt != nil &&
			*car.OdometerUpdatedAt >= w.StartDate && !StaleMileage(car, today) {
			estimated := forecast.Estimate(MaintenanceItem{Kind: MaintenanceService, KmRemaining: &remaining})
			if estimated != nil && *estimated < deadline {
				w.EstimatedDate = estimated
				deadline = *estimated
			}
		}
	}
	w.DueSoon = !w.Expired && deadline <= AddCalendarDays(today, WarrantyDueSoonDays)
}

func (w Warranty) Description() string {
	text := w.Title + " · до " + FormatDateRU(w.EndDate)
	if w.EndKm != nil {
		text += " или " + FormatOdometerRU(*w.EndKm)
	}
	if w.Expired {
		text += " · истекла"
	}
	return text
}
