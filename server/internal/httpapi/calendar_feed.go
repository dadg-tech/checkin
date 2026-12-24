package httpapi

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/calendar"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const calendarFeedLimitPerMin = 60

type calendarFeedFiltersPatch struct {
	IncludeMaintenance *bool `json:"includeMaintenance"`
	IncludeInsurance   *bool `json:"includeInsurance"`
	IncludeWarranties  *bool `json:"includeWarranties"`
	IncludeTires       *bool `json:"includeTires"`
	IncludeTax         *bool `json:"includeTax"`
}

type calendarFeedInput struct {
	CarID              nullableField[int64]      `json:"carId"`
	Filters            *calendarFeedFiltersPatch `json:"filters"`
	IncludeMaintenance *bool                     `json:"includeMaintenance"`
	IncludeInsurance   *bool                     `json:"includeInsurance"`
	IncludeWarranties  *bool                     `json:"includeWarranties"`
	IncludeTires       *bool                     `json:"includeTires"`
	IncludeTax         *bool                     `json:"includeTax"`
}

type calendarFeedResponse struct {
	store.CalendarFeedState
	Path string `json:"path"`
}

func (in calendarFeedInput) toPatch() store.CalendarFeedPatch {
	patch := store.CalendarFeedPatch{
		CarIDSet: in.CarID.Set,
	}
	if in.CarID.Set && in.CarID.Value != nil {
		id := domain.CarID(*in.CarID.Value)
		patch.CarID = &id
	}
	if in.Filters != nil {
		patch.IncludeMaintenance = in.Filters.IncludeMaintenance
		patch.IncludeInsurance = in.Filters.IncludeInsurance
		patch.IncludeWarranties = in.Filters.IncludeWarranties
		patch.IncludeTires = in.Filters.IncludeTires
		patch.IncludeTax = in.Filters.IncludeTax
	}
	if in.IncludeMaintenance != nil {
		patch.IncludeMaintenance = in.IncludeMaintenance
	}
	if in.IncludeInsurance != nil {
		patch.IncludeInsurance = in.IncludeInsurance
	}
	if in.IncludeWarranties != nil {
		patch.IncludeWarranties = in.IncludeWarranties
	}
	if in.IncludeTires != nil {
		patch.IncludeTires = in.IncludeTires
	}
	if in.IncludeTax != nil {
		patch.IncludeTax = in.IncludeTax
	}
	return patch
}

func decodeCalendarFeedInput(w http.ResponseWriter, r *http.Request) (calendarFeedInput, bool) {
	var input calendarFeedInput
	if r.Body == nil || r.Body == http.NoBody || r.ContentLength == 0 {
		return input, true
	}
	if !decodeJSON(w, r, &input, "carId") {
		return input, false
	}
	return input, true
}

func (a *integrationsAPI) calendarFeed(w http.ResponseWriter, r *http.Request) {
	state, err := a.store.CalendarFeed(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, state)
}

func (a *integrationsAPI) createCalendarFeed(w http.ResponseWriter, r *http.Request) {
	input, ok := decodeCalendarFeedInput(w, r)
	if !ok {
		return
	}
	created, err := a.store.UpsertCalendarFeed(r.Context(), a.auth.UserID(r.Context()), input.toPatch())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, calendarFeedResponse{
		CalendarFeedState: created.State,
		Path:              "/cal/" + created.Token + ".ics",
	})
}

func (a *integrationsAPI) updateCalendarFeed(w http.ResponseWriter, r *http.Request) {
	input, ok := decodeCalendarFeedInput(w, r)
	if !ok {
		return
	}
	updated, err := a.store.UpdateCalendarFeedFilters(r.Context(), a.auth.UserID(r.Context()), input.toPatch())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, updated)
}

func (a *integrationsAPI) revokeCalendarFeed(w http.ResponseWriter, r *http.Request) {
	if err := a.store.RevokeCalendarFeed(r.Context(), a.auth.UserID(r.Context())); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func validCalendarFeedToken(token string) bool {
	if len(token) < 32 || len(token) > 64 {
		return false
	}
	for i := 0; i < len(token); i++ {
		c := token[i]
		isUpper := c >= 'A' && c <= 'Z'
		isLower := c >= 'a' && c <= 'z'
		isDigit := c >= '0' && c <= '9'
		if !isUpper && !isLower && !isDigit && c != '-' && c != '_' {
			return false
		}
	}
	return true
}

func etagMatches(headers []string, etag string) bool {
	for _, header := range headers {
		for _, candidate := range strings.Split(header, ",") {
			candidate = strings.TrimSpace(candidate)
			if candidate == "" {
				continue
			}
			if candidate == "*" {
				return true
			}
			candidate = strings.TrimPrefix(candidate, "W/")
			if candidate == etag {
				return true
			}
		}
	}
	return false
}

func (a *integrationsAPI) publicCalendarFeed(w http.ResponseWriter, r *http.Request) {
	if !a.calendarLimit.allow(clientIP(r), time.Now(), calendarFeedLimitPerMin) {
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "rate_limited", "Слишком много запросов. Попробуйте позже.", "")
		return
	}
	file := r.PathValue("file")
	if !strings.HasSuffix(file, ".ics") {
		http.Error(w, "Календарь недоступен.", http.StatusNotFound)
		return
	}
	token := strings.TrimSuffix(file, ".ics")
	if !validCalendarFeedToken(token) {
		http.Error(w, "Календарь недоступен.", http.StatusNotFound)
		return
	}
	feed, err := a.store.CalendarFeedByTokenLanguage(r.Context(), token, time.Now().UTC(), r.URL.Query().Get("lang"))
	if errors.Is(err, store.ErrNotFound) {
		http.Error(w, "Календарь недоступен.", http.StatusNotFound)
		return
	}
	if err != nil {
		internalError(w, r, err)
		return
	}
	body := calendar.Render(feed)
	sum := sha256.Sum256(body)
	etag := `"` + hex.EncodeToString(sum[:])[:32] + `"`

	w.Header().Set("Content-Type", "text/calendar; charset=utf-8")
	w.Header().Set("Content-Disposition", `inline; filename="checkin-garage.ics"`)
	w.Header().Set("Cache-Control", "private, no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow, noarchive")
	w.Header().Set("ETag", etag)
	if etagMatches(r.Header.Values("If-None-Match"), etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.WriteHeader(http.StatusOK)
	if r.Method != http.MethodHead {
		_, _ = w.Write(body)
	}
}
