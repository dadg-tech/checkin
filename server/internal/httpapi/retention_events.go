package httpapi

import (
	"net/http"
	"regexp"
	"strconv"
	"time"

	"checkin/server/internal/store"
)

var (
	retentionDraftID = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
	retentionRef     = regexp.MustCompile(`^[A-Z2-7]{26,64}$`)
)

func (a *opsAPI) retentionEvent(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	now := time.Now()
	if !a.retentionLimit.allow(strconv.FormatInt(int64(scope.ActorID), 10), now, 60) {
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "rate_limited", "Слишком много событий.", "")
		return
	}

	var input struct {
		Event        string `json:"event"`
		DraftID      string `json:"draftId"`
		Month        string `json:"month"`
		Notification string `json:"notification"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 1024), &input) {
		return
	}
	valid := false
	switch input.Event {
	case store.RetentionExpenseStarted, store.RetentionExpenseDraftShown, store.RetentionExpenseDismissed,
		store.RetentionExpenseCancelled, store.RetentionExpenseSaveFailed,
		store.RetentionEstimateStarted, store.RetentionEstimateReviewed,
		store.RetentionEstimateReportShown, store.RetentionEstimateSaveConfirmed,
		store.RetentionEstimateCheckoutStarted, store.RetentionEstimatePurchaseConfirmed, store.RetentionEstimatePaidReportShown:
		// Estimate events reuse the draft id as one review session. The route
		// is read-scoped, so a read-only viewer can record a check without editing the car.
		valid = retentionDraftID.MatchString(input.DraftID) && input.Month == "" && input.Notification == ""
	case store.RetentionMaintenanceViewed, "login_goal_estimate", "login_goal_forecast", "login_goal_passport":
		valid = input.DraftID == "" && input.Month == "" && input.Notification == ""
	case store.RetentionMonthlySummary:
		_, err := time.Parse("2006-01", input.Month)
		valid = err == nil && input.DraftID == "" && input.Notification == ""
	case "notification_opened":
		valid = retentionRef.MatchString(input.Notification) && input.DraftID == "" && input.Month == ""
	}
	if !valid {
		sendError(w, http.StatusBadRequest, "validation_error", "Некорректное событие.", "event")
		return
	}

	if input.Event == "notification_opened" {
		a.store.RecordRetentionNotificationOpened(r.Context(), scope.ActorID, scope.CarID, input.Notification, 0, now)
	} else {
		a.store.RecordRetentionInteraction(r.Context(), scope.ActorID, scope.CarID, input.Event, input.DraftID, input.Month, now)
	}
	w.WriteHeader(http.StatusNoContent)
}
