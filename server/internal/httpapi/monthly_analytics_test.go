package httpapi_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
	"testing"
)

const monthlyAnalyticsPath = "/api/v1/cars/1/analytics/monthly"

func TestMonthlyAnalyticsRequiresSession(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	requireStatus(t, request(api, http.MethodGet, monthlyAnalyticsPath+"?month=2026-02", "", nil), http.StatusUnauthorized)
}

func TestMonthlyAnalyticsRejectsInvalidMonth(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	for _, tc := range []struct{ name, query string }{
		{"missing", ""},
		{"empty", "?month="},
		{"unpadded", "?month=2026-2"},
		{"invalid_calendar_month", "?month=2026-13"},
		{"year_zero", "?month=0000-12"},
		{"window_before_year_one", "?month=0001-11"},
		{"five_digit_year", "?month=10000-01"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := response[struct {
				Error struct {
					Code  string `json:"code"`
					Field string `json:"field"`
				} `json:"error"`
			}](t, request(api, http.MethodGet, monthlyAnalyticsPath+tc.query, "", cookie), http.StatusBadRequest)
			if got.Error.Code != "validation_error" || got.Error.Field != "month" {
				t.Fatalf("unexpected error: %+v", got.Error)
			}
		})
	}
}

func TestMonthlyAnalyticsReturnsExactBoundedHistory(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	for _, expense := range []struct {
		date, category, source string
		kopecks                int64
	}{
		{"2026-02-17", "fuel", "photo", 11},
		{"2025-02-28", "fuel", "manual", 9901},
		{"2025-12-15", "wash", "voice", 377},
		{"2026-02-28", "insurance", "manual", 9223372036854775807},
		{"2025-03-01", "service", "qr", 502},
		{"2026-03-01", "parking", "manual", 9902},
		{"2025-12-01", "parking", "manual", 125},
		{"2026-02-01", "other", "qr", 1},
	} {
		body := fmt.Sprintf(`{"date":%q,"category":%q,"source":%q,"amountKopecks":%d}`,
			expense.date, expense.category, expense.source, expense.kopecks)
		requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/expenses", body, cookie), http.StatusCreated)
	}

	got := getMonthlyAnalytics(t, api, cookie, "2026-02")
	for i, want := range []struct {
		month, kopecks string
		count          int
	}{
		{"2025-03", "502", 1},
		{"2025-04", "0", 0},
		{"2025-05", "0", 0},
		{"2025-06", "0", 0},
		{"2025-07", "0", 0},
		{"2025-08", "0", 0},
		{"2025-09", "0", 0},
		{"2025-10", "0", 0},
		{"2025-11", "0", 0},
		{"2025-12", "502", 2},
		{"2026-01", "0", 0},
		{"2026-02", "9223372036854775819", 3},
	} {
		requireMonthlyPoint(t, got[i], want.month, want.kopecks, want.count)
	}
}

func TestMonthlyAnalyticsDateDomainBounds(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	for _, date := range []string{"0001-01-01", "0001-12-31", "9999-01-01", "9999-12-31"} {
		body := fmt.Sprintf(`{"date":%q,"category":"other","amountKopecks":123}`, date)
		requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/expenses", body, cookie), http.StatusCreated)
	}

	for _, year := range []string{"0001", "9999"} {
		got := getMonthlyAnalytics(t, api, cookie, year+"-12")
		requireMonthlyPoint(t, got[0], year+"-01", "123", 1)
		requireMonthlyPoint(t, got[len(got)-1], year+"-12", "123", 1)
	}
}

type monthlyExpensePoint struct {
	Month        string          `json:"month"`
	TotalKopecks json.RawMessage `json:"totalKopecks"`
	EntryCount   json.RawMessage `json:"entryCount"`
}

func getMonthlyAnalytics(t *testing.T, api http.Handler, cookie *http.Cookie, month string) []monthlyExpensePoint {
	t.Helper()
	got := response[struct {
		Months []monthlyExpensePoint `json:"months"`
	}](t, request(api, http.MethodGet, monthlyAnalyticsPath+"?month="+month, "", cookie), http.StatusOK)
	if len(got.Months) != 12 {
		t.Fatalf("got %d monthly points, want 12", len(got.Months))
	}
	return got.Months
}

func requireMonthlyPoint(t *testing.T, got monthlyExpensePoint, month, kopecks string, count int) {
	t.Helper()
	if got.Month != month || string(got.TotalKopecks) != kopecks || string(got.EntryCount) != strconv.Itoa(count) {
		t.Fatalf("got month %s with %s kopecks and %s entries, want %s with %s kopecks and %d entries",
			got.Month, got.TotalKopecks, got.EntryCount, month, kopecks, count)
	}
}
