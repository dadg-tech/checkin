package httpapi_test

import (
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestGarageOverviewEndpoint(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler

	// Unauthenticated request returns 401.
	requireStatus(t, request(api, http.MethodGet, "/api/v1/garage/overview", "", nil), http.StatusUnauthorized)

	cookie := devLogin(t, api)
	// Add an expense so we have tracking data.
	requireStatus(t, request(api, http.MethodPost, "/api/v1/cars/1/expenses",
		`{"category":"fuel","amountKopecks":500000,"date":"2026-12-01","odometerKm":50000}`,
		cookie, "Idempotency-Key", "overview-fuel-1"), http.StatusCreated)

	overview := response[domain.GarageOverview](t, request(api, http.MethodGet, "/api/v1/garage/overview?month=2026-12&role=owner&cohort=all", "", cookie), http.StatusOK)
	if overview.Month != "2026-12" || overview.RoleFilter != domain.GarageRoleOwner {
		t.Fatalf("unexpected overview header: %+v", overview)
	}
	if overview.Portfolio.Coverage.ActiveCars != 1 || overview.Portfolio.CashTotalKopecks.Int64() != 500_000 {
		t.Fatalf("unexpected portfolio rollup: %+v", overview.Portfolio)
	}
	if len(overview.Comparison.Cars) != 1 || !overview.Comparison.Cars[0].RightCensored {
		t.Fatalf("unexpected comparison cars: %+v", overview.Comparison.Cars)
	}

	// Validation errors on bad query params.
	requireErrorCode(t, request(api, http.MethodGet, "/api/v1/garage/overview?role=invalid", "", cookie), http.StatusBadRequest, "validation_error", "role")
	requireErrorCode(t, request(api, http.MethodGet, "/api/v1/garage/overview?cohort=invalid", "", cookie), http.StatusBadRequest, "validation_error", "cohort")
	requireErrorCode(t, request(api, http.MethodGet, "/api/v1/garage/overview?month=bad", "", cookie), http.StatusBadRequest, "validation_error", "month")
}
