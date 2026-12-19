package httpapi

import (
	"net/http"
	"time"

	"checkin/server/internal/store"
)

func (a adminRoutes) analytics(w http.ResponseWriter, r *http.Request) {
	now := time.Now().UTC()
	query := r.URL.Query()
	filter := store.ProductAnalyticsFilters{
		From: query.Get("from"), To: query.Get("to"),
		Source: query.Get("source"), Segment: query.Get("segment"),
	}
	invalid := func(field, message string) {
		sendError(w, http.StatusBadRequest, "validation_error", message, field)
	}
	for _, key := range []string{"from", "to", "source", "segment"} {
		if len(query[key]) > 1 {
			invalid(key, "Укажите только одно значение фильтра.")
			return
		}
	}
	if filter.To == "" {
		filter.To = now.Format(time.DateOnly)
	}
	to, err := time.Parse(time.DateOnly, filter.To)
	if err != nil || to.Year() < 2000 || to.After(now) {
		invalid("to", "Укажите конечную дату от 2000 года до сегодняшнего дня в формате ГГГГ-ММ-ДД.")
		return
	}
	if filter.From == "" {
		filter.From = to.AddDate(0, 0, -29).Format(time.DateOnly)
	}
	from, err := time.Parse(time.DateOnly, filter.From)
	if err != nil || from.Year() < 2000 || from.After(to) {
		invalid("from", "Укажите начальную дату от 2000 года не позже конечной в формате ГГГГ-ММ-ДД.")
		return
	}
	if to.Sub(from) >= 90*24*time.Hour {
		invalid("from", "Выберите не больше 90 календарных дней.")
		return
	}
	if filter.Source == "" {
		filter.Source = "all"
	}
	if !store.ValidAnalyticsSource(filter.Source) {
		invalid("source", "Неизвестный канал активности.")
		return
	}
	if filter.Segment == "" {
		filter.Segment = "all"
	}
	if filter.Segment != "all" && filter.Segment != "new" && filter.Segment != "returning" {
		invalid("segment", "Неизвестная группа пользователей.")
		return
	}
	report, err := a.store.ProductAnalytics(r.Context(), filter, now)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, report)
}
