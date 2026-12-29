package httpapi

import (
	"encoding/json"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/weather"
)

func (a *maintenanceAPI) updateNotifications(w http.ResponseWriter, r *http.Request) {
	var fields map[string]json.RawMessage
	if !decodeJSON(w, r, &fields) {
		return
	}
	if len(fields) == 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите хотя бы одну настройку уведомлений.", "")
		return
	}
	var patch domain.NotificationSettingsPatch
	options := map[string]**bool{
		"dueSoon": &patch.DueSoon, "overdue": &patch.Overdue,
		"monthlyReport": &patch.MonthlyReport, "missedFuel": &patch.MissedFuel,
		"weatherAlerts": &patch.WeatherAlerts, "weeklyDigest": &patch.WeeklyDigest, "aiInsights": &patch.AIInsights,
		"recommendations": &patch.Recommendations,
	}
	for field, value := range fields {
		var err error
		if field == "cityCode" {
			err = json.Unmarshal(value, &patch.CityCode)
		} else if option, ok := options[field]; ok {
			err = json.Unmarshal(value, option)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_json", "Неизвестная настройка уведомлений.", field)
			return
		}
		if err != nil {
			sendError(w, http.StatusBadRequest, "validation_error", "Значение поля указано неверно.", field)
			return
		}
	}
	if patch.CityCode != nil && *patch.CityCode != "" {
		if _, ok := weather.Lookup(*patch.CityCode); !ok {
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите город из списка.", "cityCode")
			return
		}
	}
	ctx := r.Context()
	settings, err := a.store.UpdateNotifications(ctx, a.auth.UserID(ctx), patch)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, settings)
}

func (a *maintenanceAPI) reminderStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var status domain.RemindersStatus
	var err error
	if a.reminders == nil {
		status.RecentDeliveries, err = carRequest(r).templatesReminders.ReminderDeliveries(ctx)
	} else {
		status, err = a.reminders.Status(ctx, carRequest(r).CarScope)
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, status)
}

func (a *maintenanceAPI) checkReminders(w http.ResponseWriter, r *http.Request) {
	result, err := a.reminders.CheckAndSend(r.Context(), carRequest(r).CarScope)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, result)
}
