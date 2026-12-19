package httpapi_test

import (
	"encoding/json"
	"math/big"
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestExpenseSummaryPeriods(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/summary?month=2024-02"

	empty := response[map[string]json.RawMessage](t, request(api, http.MethodGet, path+"&period=all", "", cookie), http.StatusOK)
	if string(empty["costPerDayKopecks"]) != "null" || string(empty["trackingStartedOn"]) != "null" {
		t.Fatalf("empty summary did not return null for the daily rate and tracking start: %v", empty)
	}
	for _, body := range []string{
		`{"date":"2023-12-31","category":"other","amountKopecks":199}`,
		`{"date":"2024-02-01","category":"other","amountKopecks":101}`,
		`{"date":"2024-12-31","category":"other","amountKopecks":99}`,
	} {
		requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/expenses", body, cookie), http.StatusCreated)
	}

	for _, tc := range []struct {
		query string
		total int64
	}{
		{"", 101},
		{"&period=month", 101},
		{"&period=year", 200},
		{"&period=all", 399},
	} {
		got := response[domain.Summary](t, request(api, http.MethodGet, path+tc.query, "", cookie), http.StatusOK)
		if got.TotalKopecks.Cmp(big.NewInt(tc.total)) != 0 || got.CostPerDayKopecks == nil ||
			got.TrackingStartedOn == nil || *got.TrackingStartedOn != "2023-12-31" {
			t.Errorf("summary %q = %+v; want total=%d, a daily rate, and tracking from 2023-12-31", tc.query, got, tc.total)
		}
	}

	for _, period := range []string{"quarter", ""} {
		got := response[struct {
			Error struct {
				Code  string `json:"code"`
				Field string `json:"field"`
			} `json:"error"`
		}](t, request(api, http.MethodGet, path+"&period="+period, "", cookie), http.StatusBadRequest)
		if got.Error.Code != "validation_error" || got.Error.Field != "period" {
			t.Errorf("summary with period %q: unexpected error: %+v", period, got.Error)
		}
	}
}
