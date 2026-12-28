package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type evTrip struct {
	ID              int64   `json:"id"`
	Name            string  `json:"name"`
	Purpose         string  `json:"purpose"`
	Source          string  `json:"source"`
	StartDate       string  `json:"startDate"`
	EndDate         *string `json:"endDate"`
	StartOdometerKm int64   `json:"startOdometerKm"`
	EndOdometerKm   *int64  `json:"endOdometerKm"`
	DistanceKm      int64   `json:"distanceKm"`
}

type tripReportResponse struct {
	TripCount         int     `json:"tripCount"`
	TotalKm           int64   `json:"totalKm"`
	EnergyKwh         float64 `json:"energyKwh"`
	FuelCostKopecks   int64   `json:"fuelCostKopecks"`
	EnergyCostKopecks int64   `json:"energyCostKopecks"`
	TotalCostKopecks  int64   `json:"totalCostKopecks"`
}

type evTariffResponse struct {
	ChargingType      string  `json:"chargingType"`
	EnergyKwh         float64 `json:"energyKwh"`
	CostKopecks       int64   `json:"costKopecks"`
	CostPerKwhKopecks *int64  `json:"costPerKwhKopecks"`
}

type evSummaryResponse struct {
	Powertrain               string             `json:"powertrain"`
	BatteryCapacityKwh       *float64           `json:"batteryCapacityKwh"`
	ChargingCount            int                `json:"chargingCount"`
	TotalEnergyWh            int64              `json:"totalEnergyWh"`
	TotalKwh                 float64            `json:"totalKwh"`
	DistanceKm               int64              `json:"distanceKm"`
	AverageKwhPer100Km       *float64           `json:"averageKwhPer100Km"`
	TotalChargingKopecks     int64              `json:"totalChargingKopecks"`
	TotalFuelKopecks         int64              `json:"totalFuelKopecks"`
	CostPerKwhKopecks        *int64             `json:"costPerKwhKopecks"`
	Tariffs                  []evTariffResponse `json:"tariffs"`
	ElectricCostPerKmKopecks *int64             `json:"electricCostPerKmKopecks"`
	FuelCostPerKmKopecks     *int64             `json:"fuelCostPerKmKopecks"`
	LatestBatterySohPct      *float64           `json:"latestBatterySohPct"`
}

type carEVResponse struct {
	Powertrain         string   `json:"powertrain"`
	BatteryCapacityKwh *float64 `json:"batteryCapacityKwh"`
}

func TestTripPurposeAutoEndpointsReportAndEVSummaryHTTP(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	today := domain.Today()
	yesterday := time.Now().AddDate(0, 0, -1).Format(time.DateOnly)

	requireStatus(t, request(api, "POST", car+"/trips/auto-start", `{}`, nil), http.StatusUnauthorized)
	start := response[evTrip](t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1000}`, owner), http.StatusCreated)
	if start.ID == 0 || start.Purpose != "personal" || start.Source != "auto" || start.Name != "Автопоездка" || start.StartOdometerKm != 1000 {
		t.Fatalf("auto start = %+v", start)
	}
	again := response[evTrip](t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1300}`, owner), http.StatusOK)
	if again.ID != start.ID || again.StartOdometerKm != 1000 {
		t.Fatalf("auto start retry = %+v", again)
	}

	charges := response[domain.Expense](t, request(api, "POST", car+"/expenses",
		fmt.Sprintf(`{"category":"fuel","amountKopecks":25000,"date":"%s","odometerKm":1000,"energyWh":10000,"chargingType":"home_night","batterySohPct":88,"tripId":%d}`, yesterday, start.ID), owner), http.StatusCreated)
	if charges.EnergyWh == nil || *charges.EnergyWh != 10000 || charges.ChargingType == nil ||
		*charges.ChargingType != domain.ChargingHomeNight || charges.BatterySoHPct == nil || *charges.BatterySoHPct != 88 {
		t.Fatalf("charging expense = %+v", charges)
	}
	response[domain.Expense](t, request(api, "POST", car+"/expenses",
		fmt.Sprintf(`{"category":"fuel","amountKopecks":30000,"date":"%s","odometerKm":1050,"energyWh":5000,"chargingType":"dc_fast","tripId":%d}`, today, start.ID), owner), http.StatusCreated)
	legacyResp := request(api, "POST", car+"/expenses",
		fmt.Sprintf(`{"category":"fuel","amountKopecks":50000,"odometerKm":1100,"tripId":%d}`, start.ID), owner)
	legacy := response[domain.Expense](t, legacyResp, http.StatusCreated)
	if legacy.EnergyWh != nil || legacy.ChargingType != nil || legacy.BatterySoHPct != nil {
		t.Fatalf("legacy expense gained EV fields: %+v", legacy)
	}
	if strings.Contains(legacyResp.Body.String(), `"energyWh"`) || strings.Contains(legacyResp.Body.String(), `"chargingType"`) {
		t.Fatalf("legacy response leaked EV fields: %s", legacyResp.Body.String())
	}

	// Omitted PATCH fields keep EV values; explicit null clears them.
	kept := response[domain.Expense](t, request(api, "PATCH", fmt.Sprintf("%s/expenses/%d", car, charges.ID), `{"comment":"ночная зарядка"}`, owner), http.StatusOK)
	if kept.EnergyWh == nil || *kept.EnergyWh != 10000 || kept.ChargingType == nil || kept.ChargingType != nil && *kept.ChargingType != domain.ChargingHomeNight {
		t.Fatalf("PATCH lost EV fields = %+v", kept)
	}
	updated := response[evTrip](t, request(api, "PATCH", fmt.Sprintf("%s/trips/%d", car, start.ID), `{"purpose":"business"}`, owner), http.StatusOK)
	if updated.Purpose != "business" || updated.Source != "auto" {
		t.Fatalf("trip purpose update = %+v", updated)
	}
	requireErrorCode(t, request(api, "PATCH", fmt.Sprintf("%s/trips/%d", car, start.ID), `{"purpose":"commute"}`, owner), http.StatusBadRequest, "validation_error", "purpose")

	report := response[tripReportResponse](t, request(api, "GET", car+"/trips/report?purpose=business&from="+today+"&to="+today, "", owner), http.StatusOK)
	if report.TripCount != 1 || report.TotalKm != 100 || report.EnergyKwh != 15 ||
		report.FuelCostKopecks != 50000 || report.EnergyCostKopecks != 55000 || report.TotalCostKopecks != 105000 {
		t.Fatalf("business report = %+v", report)
	}
	personal := response[tripReportResponse](t, request(api, "GET", car+"/trips/report?purpose=personal", "", owner), http.StatusOK)
	if personal.TripCount != 0 || personal.TotalKm != 0 || personal.TotalCostKopecks != 0 {
		t.Fatalf("personal report = %+v", personal)
	}
	requireErrorCode(t, request(api, "GET", car+"/trips/report?purpose=other", "", owner), http.StatusBadRequest, "validation_error", "purpose")
	requireErrorCode(t, request(api, "GET", car+"/trips/report?from=2026-02-02&to=2026-02-01", "", owner), http.StatusBadRequest, "validation_error", "from")

	finished := response[evTrip](t, request(api, "POST", car+"/trips/auto-finish", `{"odometerKm":1100}`, owner), http.StatusOK)
	if finished.EndOdometerKm == nil || *finished.EndOdometerKm != 1100 || finished.DistanceKm != 100 || finished.Source != "auto" {
		t.Fatalf("auto finish = %+v", finished)
	}
	retried := response[evTrip](t, request(api, "POST", car+"/trips/auto-finish", `{"odometerKm":1100}`, owner), http.StatusOK)
	if retried.ID != finished.ID || retried.DistanceKm != 100 {
		t.Fatalf("auto finish retry = %+v", retried)
	}

	summary := response[evSummaryResponse](t, request(api, "GET", car+"/ev-summary", "", owner), http.StatusOK)
	if summary.Powertrain != "ice" || summary.ChargingCount != 2 || summary.TotalEnergyWh != 15000 ||
		summary.TotalKwh != 15 || summary.AverageKwhPer100Km == nil || *summary.AverageKwhPer100Km != 5 ||
		summary.TotalChargingKopecks != 55000 || summary.TotalFuelKopecks != 50000 ||
		summary.CostPerKwhKopecks == nil || *summary.CostPerKwhKopecks != 3667 ||
		summary.ElectricCostPerKmKopecks == nil || *summary.ElectricCostPerKmKopecks != 550 ||
		summary.FuelCostPerKmKopecks == nil || *summary.FuelCostPerKmKopecks != 500 ||
		summary.LatestBatterySohPct == nil || *summary.LatestBatterySohPct != 88 || len(summary.Tariffs) != 2 {
		t.Fatalf("ev summary = %+v", summary)
	}

	cleared := response[domain.Expense](t, request(api, "PATCH", fmt.Sprintf("%s/expenses/%d", car, charges.ID),
		`{"energyWh":null,"chargingType":null,"batterySohPct":null}`, owner), http.StatusOK)
	if cleared.EnergyWh != nil || cleared.ChargingType != nil || cleared.BatterySoHPct != nil {
		t.Fatalf("PATCH did not clear EV fields = %+v", cleared)
	}

	carEV := response[carEVResponse](t, request(api, "PATCH", car, `{"powertrain":"ev","batteryCapacityKwh":64.5}`, owner), http.StatusOK)
	if carEV.Powertrain != "ev" || carEV.BatteryCapacityKwh == nil || *carEV.BatteryCapacityKwh != 64.5 {
		t.Fatalf("car EV update = %+v", carEV)
	}
	if after := response[evSummaryResponse](t, request(api, "GET", car+"/ev-summary", "", owner), http.StatusOK); after.Powertrain != "ev" || after.BatteryCapacityKwh == nil || *after.BatteryCapacityKwh != 64.5 {
		t.Fatalf("ev summary after car update = %+v", after)
	}
	clearedCar := response[carEVResponse](t, request(api, "PATCH", car, `{"batteryCapacityKwh":null}`, owner), http.StatusOK)
	if clearedCar.Powertrain != "ev" || clearedCar.BatteryCapacityKwh != nil {
		t.Fatalf("car battery clear = %+v", clearedCar)
	}
	requireErrorCode(t, request(api, "PATCH", car, `{"powertrain":"diesel"}`, owner), http.StatusBadRequest, "validation_error", "powertrain")
	requireErrorCode(t, request(api, "PATCH", car, `{"batteryCapacityKwh":0}`, owner), http.StatusBadRequest, "validation_error", "batteryCapacityKwh")
}

func TestTripIdempotencyBindingsHTTP(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)

	start := response[evTrip](t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1000}`, owner,
		"Idempotency-Key", "auto-start-key"), http.StatusCreated)
	finished := response[evTrip](t, request(api, "POST", car+"/trips/auto-finish", `{"odometerKm":1100}`, owner,
		"Idempotency-Key", "auto-finish-key"), http.StatusOK)
	if finished.ID != start.ID || finished.EndOdometerKm == nil || *finished.EndOdometerKm != 1100 {
		t.Fatalf("auto finish = %+v", finished)
	}
	replayedStart := response[evTrip](t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1000}`, owner,
		"Idempotency-Key", "auto-start-key"), http.StatusOK)
	if replayedStart.ID != start.ID {
		t.Fatalf("auto start replay = %+v", replayedStart)
	}
	second := response[evTrip](t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1200}`, owner,
		"Idempotency-Key", "auto-start-key-2"), http.StatusCreated)
	if second.ID == start.ID {
		t.Fatalf("second auto start reused first trip: %+v", second)
	}
	replayedFinish := response[evTrip](t, request(api, "POST", car+"/trips/auto-finish", `{"odometerKm":1100}`, owner,
		"Idempotency-Key", "auto-finish-key"), http.StatusOK)
	if replayedFinish.ID != start.ID || replayedFinish.EndOdometerKm == nil || *replayedFinish.EndOdometerKm != 1100 {
		t.Fatalf("auto finish replay = %+v", replayedFinish)
	}
	requireErrorCode(t, request(api, "POST", car+"/trips/auto-start", `{"odometerKm":1001}`, owner,
		"Idempotency-Key", "auto-start-key"), http.StatusBadRequest, "validation_error", "Idempotency-Key")
	active := response[struct{ Items []evTrip }](t, request(api, "GET", car+"/trips?active=1", "", owner), http.StatusOK)
	if len(active.Items) != 1 || active.Items[0].ID != second.ID {
		t.Fatalf("active trip disturbed by finish replay = %+v", active.Items)
	}
	response[evTrip](t, request(api, "POST", car+"/trips/auto-finish", `{"odometerKm":1200}`, owner,
		"Idempotency-Key", "auto-finish-second"), http.StatusOK)

	manualBody := `{"name":"Деловая","odometerKm":1300,"purpose":"business"}`
	manual := response[evTrip](t, request(api, "POST", car+"/trips", manualBody, owner,
		"Idempotency-Key", "manual-patch-key"), http.StatusCreated)
	updated := response[evTrip](t, request(api, "PATCH", fmt.Sprintf("%s/trips/%d", car, manual.ID), `{"purpose":"personal"}`, owner), http.StatusOK)
	if updated.Purpose != "personal" {
		t.Fatalf("trip patch = %+v", updated)
	}
	replayedManual := response[evTrip](t, request(api, "POST", car+"/trips", manualBody, owner,
		"Idempotency-Key", "manual-patch-key"), http.StatusOK)
	if replayedManual.ID != manual.ID || replayedManual.Purpose != "personal" {
		t.Fatalf("manual replay after patch = %+v", replayedManual)
	}
}

func TestAutoTripEmptyFinishAndAccessHTTP(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 9101), loginAs(t, api, 9102)
	car := carPath(listCars(t, api, owner)[0].ID)
	foreign := carPath(listCars(t, api, other)[0].ID)
	requireErrorCode(t, request(api, "POST", car+"/trips/auto-finish", `{}`, owner), http.StatusNotFound, "not_found", "")
	requireStatus(t, request(api, "POST", foreign+"/trips/auto-start", `{"odometerKm":500}`, other), http.StatusCreated)
	requireStatus(t, request(api, "GET", foreign+"/ev-summary", "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "GET", car+"/trips/report", "", nil), http.StatusUnauthorized)

	// Manual trips still default to personal/manual and reject invalid enums.
	manual := response[evTrip](t, request(api, "POST", car+"/trips", `{"name":"Деловая","odometerKm":500,"purpose":"business"}`, owner, "Idempotency-Key", "manual"), http.StatusCreated)
	if manual.Purpose != "business" || manual.Source != "manual" {
		t.Fatalf("manual trip = %+v", manual)
	}
	requireErrorCode(t, request(api, "POST", car+"/trips", `{"name":"X","odometerKm":500,"purpose":"other"}`, owner, "Idempotency-Key", "bad-purpose"), http.StatusBadRequest, "validation_error", "purpose")
	requireErrorCode(t, request(api, "POST", car+"/trips", `{"name":"X","odometerKm":500,"source":"gps"}`, owner, "Idempotency-Key", "bad-source"), http.StatusBadRequest, "validation_error", "source")
}
