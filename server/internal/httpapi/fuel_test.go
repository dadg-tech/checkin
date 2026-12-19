package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestFuelHistoryFullTankIntervals(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	const carPath = "/api/v1/cars/1"
	const historyPath = "/api/v1/cars/1/analytics/fuel?month=2026-02"
	requireStatus(t, request(api, "GET", historyPath, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", "/api/v1/cars/1/analytics/fuel?month=2026-13", "", cookie), http.StatusBadRequest)

	fill := func(date, fields string) testExpense {
		t.Helper()
		body := fmt.Sprintf(`{"category":"fuel","date":%q,"amountKopecks":300000,%s}`, date, fields)
		return response[testExpense](t, request(api, "POST", "/api/v1/cars/1/expenses", body, cookie), http.StatusCreated)
	}
	checkLatest := func(want *float64) {
		t.Helper()
		car := response[testCar](t, request(api, "GET", carPath, "", cookie), http.StatusOK)
		got := car.FuelStats.AvgLitersPer100Km
		if want == nil && got != nil || want != nil && (got == nil || *got != *want) {
			t.Fatalf("unexpected current fuel consumption: %+v", car.FuelStats)
		}
	}

	anchor := fill("2025-02-20", `"liters":48,"odometerKm":10000`)
	if !anchor.IsFullTank || anchor.MissedPrevious {
		t.Fatalf("legacy request produced wrong flags: %+v", anchor)
	}
	fill("2025-02-25", `"liters":10,"isFullTank":false`)
	partial := fill("2025-03-01", `"liters":5,"isFullTank":false`)
	checkLatest(nil)
	closed := fill("2025-03-01", `"liters":35,"odometerKm":10500`)
	checkLatest(new(10.0))
	fill("2025-04-01", `"liters":4,"isFullTank":false`)
	checkLatest(new(10.0))

	missed := fill("2025-05-01", `"liters":12,"isFullTank":false,"missedPrevious":true`)
	checkLatest(nil)
	fill("2025-06-01", `"liters":45,"odometerKm":11000`)
	checkLatest(nil)
	resumed := fill("2025-07-01", `"liters":48,"odometerKm":11400`)
	checkLatest(new(12.0))
	fill("2025-08-01", `"liters":45,"odometerKm":11400`)
	checkLatest(nil)
	fill("2025-09-01", `"liters":35`)
	fill("2025-10-01", `"liters":32,"odometerKm":11800`)
	checkLatest(nil)
	fill("2025-11-01", `"isFullTank":false`)
	fill("2025-12-01", `"liters":38,"odometerKm":12200`)
	checkLatest(nil)
	fill("2026-03-01", `"liters":10,"odometerKm":12400,"missedPrevious":true`)
	checkLatest(nil)

	history := response[domain.FuelHistory](t, request(api, "GET", historyPath, "", cookie), http.StatusOK)
	if len(history.Prices) != 10 || history.Prices[0].ExpenseID != partial.ID ||
		history.Prices[3].ExpenseID != missed.ID || history.Prices[3].PricePerLiterKopecks.Int64() != 25000 {
		t.Fatalf("unexpected price history: %+v", history.Prices)
	}
	var measured []int64
	for _, point := range history.Consumption {
		if point.LitersPer100Km != nil {
			measured = append(measured, point.ExpenseID)
		}
	}
	if len(measured) != 2 || measured[0] != closed.ID || measured[1] != resumed.ID ||
		history.Consumption[0].LitersPer100Km == nil || *history.Consumption[0].LitersPer100Km != 10 ||
		history.Consumption[1].ExpenseID != missed.ID || history.Consumption[1].LitersPer100Km != nil {
		t.Fatalf("unexpected consumption history: %+v", history.Consumption)
	}

	path := fmt.Sprintf("/api/v1/cars/1/expenses/%d", missed.ID)
	patched := response[testExpense](t, request(api, "PATCH", path, `{"missedPrevious":false}`, cookie), http.StatusOK)
	if patched.IsFullTank || patched.MissedPrevious {
		t.Fatalf("patch did not preserve partial fill: %+v", patched)
	}
	history = response[domain.FuelHistory](t, request(api, "GET", "/api/v1/cars/1/analytics/fuel?month=2025-06", "", cookie), http.StatusOK)
	point := history.Consumption[len(history.Consumption)-1]
	if point.LitersPer100Km == nil || *point.LitersPer100Km != 12.2 {
		t.Fatalf("expected 61 liters over 500 km after undoing gap, got %+v", point)
	}
}

func TestFuelFlagsCSV(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	const importPath = "/api/v1/cars/1/expenses/csv/import"
	const exportPath = "/api/v1/cars/1/expenses/csv/export"
	body := "date,category,amount_rub,liters,is_full_tank,missed_previous\n2026-10-02,fuel,1000,10,false,true\n2026-10-03,fuel,2000,20,,\n"
	requireStatus(t, request(api, "POST", importPath, body, cookie), http.StatusOK)
	exported := request(api, "GET", exportPath, "", cookie)
	requireStatus(t, exported, http.StatusOK)
	second := openGarage(t, t.TempDir(), devConfig(), "").handler
	secondCookie := devLogin(t, second)
	requireStatus(t, request(second, "POST", importPath, exported.Body.String(), secondCookie), http.StatusOK)
	list := response[expensesList](t, request(second, "GET", "/api/v1/cars/1/expenses", "", secondCookie), http.StatusOK)
	if len(list.Items) != 2 || !list.Items[0].IsFullTank || list.Items[0].MissedPrevious ||
		list.Items[1].IsFullTank || !list.Items[1].MissedPrevious {
		t.Fatalf("fuel flags did not round trip through CSV: %+v", list.Items)
	}
}

func TestDistinctFuelFlagsAreNotCSVDuplicates(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	body := "date,category,amount_rub,liters,odometer_km,comment,is_full_tank,missed_previous\n" +
		"2026-10-02,fuel,1000,10,12000,same,true,false\n" +
		"2026-10-02,fuel,1000,10,12000,same,false,true\n"
	const importPath = "/api/v1/cars/1/expenses/csv/import"
	first := response[domain.CSVImportResult](t, request(api, "POST", importPath, body, cookie), http.StatusOK)
	if first.Imported != 2 || first.Skipped != 0 {
		t.Fatalf("distinct fuel flags were treated as duplicates: %+v", first)
	}
	list := response[expensesList](t, request(api, "GET", "/api/v1/cars/1/expenses", "", cookie), http.StatusOK)
	var fullTank, missedFill bool
	for _, item := range list.Items {
		if item.IsFullTank && !item.MissedPrevious {
			fullTank = true
		}
		if !item.IsFullTank && item.MissedPrevious {
			missedFill = true
		}
	}
	if len(list.Items) != 2 || !fullTank || !missedFill {
		t.Fatalf("both fuel fills should remain after import: %+v", list.Items)
	}
	again := response[domain.CSVImportResult](t, request(api, "POST", importPath, body, cookie), http.StatusOK)
	if again.Imported != 0 || again.Skipped != 2 {
		t.Fatalf("identical fuel rows were imported twice: %+v", again)
	}
}

func TestFuelStatsTankAndBaseline(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := devLogin(t, api)
	const carPath = "/api/v1/cars/1"
	response[domain.CarCheatSheet](t, request(api, "PUT", carPath+"/cheat-sheet",
		`{"fluids":{"fuelTankLiters":" 60,5 л "}}`, cookie), http.StatusOK)

	fill := func(date string, liters, km int) {
		t.Helper()
		body := fmt.Sprintf(`{"category":"fuel","date":%q,"amountKopecks":300000,"liters":%d,"odometerKm":%d}`, date, liters, km)
		requireStatus(t, request(api, "POST", carPath+"/expenses", body, cookie), http.StatusCreated)
	}
	fill("2026-08-31", 40, 10000)
	fill("2026-09-21", 40, 10500)
	first := response[testCar](t, request(api, "GET", carPath, "", cookie), http.StatusOK).FuelStats
	if first.Baseline90dLitersPer100Km == nil || *first.Baseline90dLitersPer100Km != 8 || first.ConsumptionAnomalyPercent != nil {
		t.Fatalf("one consumption interval: %+v", first)
	}

	// September 21 falls exactly 90 days before this fill.
	fill("2026-12-20", 50, 11000)
	stats := response[testCar](t, request(api, "GET", carPath, "", cookie), http.StatusOK).FuelStats
	if stats.TankVolumeLiters == nil || *stats.TankVolumeLiters != 60.5 ||
		stats.Baseline90dLitersPer100Km == nil || *stats.Baseline90dLitersPer100Km != 8 ||
		stats.EstimatedRangeKm == nil || *stats.EstimatedRangeKm != 605 ||
		stats.ConsumptionAnomalyPercent == nil || *stats.ConsumptionAnomalyPercent != 25 {
		t.Fatalf("enriched fuel stats: %+v", stats)
	}

	requireStatus(t, request(api, "POST", carPath+"/expenses",
		`{"category":"fuel","date":"2026-12-20","amountKopecks":310000,"liters":40,"odometerKm":11500,"missedPrevious":true}`,
		cookie), http.StatusCreated)
	broken := response[testCar](t, request(api, "GET", carPath, "", cookie), http.StatusOK).FuelStats
	if broken.AvgLitersPer100Km != nil || broken.Baseline90dLitersPer100Km == nil || *broken.Baseline90dLitersPer100Km != 9 {
		t.Fatalf("broken interval should retain both historical measurements: %+v", broken)
	}
}
