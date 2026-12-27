package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

type monthlyReportJSON struct {
	Month          string `json:"month"`
	CompletedMonth string `json:"completedMonth"`
	Currency       string `json:"currency"`
	CarName        string `json:"carName"`
	Current        struct {
		TotalKopecks int64 `json:"totalKopecks"`
		EntryCount   int64 `json:"entryCount"`
	} `json:"current"`
	Previous struct {
		TotalKopecks int64 `json:"totalKopecks"`
	} `json:"previous"`
	CategoryChanges []struct {
		Category       string `json:"category"`
		CurrentKopecks int64  `json:"currentKopecks"`
	} `json:"categoryChanges"`
	DistanceKm       *int64 `json:"distanceKm"`
	DistanceCoverage struct {
		FromDate string `json:"fromDate"`
		ToDate   string `json:"toDate"`
		Complete bool   `json:"complete"`
	} `json:"distanceCoverage"`
	Fuel struct {
		FillCount                 int64    `json:"fillCount"`
		MissingVolumeCount        int64    `json:"missingVolumeCount"`
		TotalLiters               float64  `json:"totalLiters"`
		ConsumptionLitersPer100Km *float64 `json:"consumptionLitersPer100Km"`
		ConsumptionIntervals      int      `json:"consumptionIntervals"`
	} `json:"fuel"`
	Forecast struct {
		Entries []struct{} `json:"entries"`
	} `json:"forecast"`
	Largest []struct {
		ExpenseID     int64  `json:"expenseId"`
		Category      string `json:"category"`
		AmountKopecks int64  `json:"amountKopecks"`
		Comment       string `json:"comment"`
	} `json:"largest"`
	Plan struct {
		Items []struct {
			Title      string `json:"title"`
			TargetType string `json:"targetType"`
			TargetID   int64  `json:"targetId"`
		} `json:"items"`
	} `json:"plan"`
	History []struct {
		Month        string `json:"month"`
		TotalKopecks int64  `json:"totalKopecks"`
		EntryCount   int64  `json:"entryCount"`
		Sent         bool   `json:"sent"`
	} `json:"history"`
}

type recommendationsJSON struct {
	CarID    int64  `json:"carId"`
	CarName  string `json:"carName"`
	Currency string `json:"currency"`
	Items    []struct {
		Key           string  `json:"key"`
		Kind          string  `json:"kind"`
		Severity      string  `json:"severity"`
		Title         string  `json:"title"`
		DueDate       *string `json:"dueDate"`
		DaysRemaining *int64  `json:"daysRemaining"`
		TargetType    string  `json:"targetType"`
		TargetID      int64   `json:"targetId"`
	} `json:"items"`
}

func TestMonthlyReportEndpoint(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cars := listCars(t, api, loginAs(t, api, 101))
	carID := cars[0].ID
	path := fmt.Sprintf("/api/v1/cars/%d/monthly-report", carID)
	cookie := loginAs(t, api, 101)
	now := time.Now()
	local := now.In(time.FixedZone("MSK", 3*60*60))
	monthStart := time.Date(local.Year(), local.Month()-1, 1, 0, 0, 0, 0, time.UTC)
	prevStart := monthStart.AddDate(0, -1, 0)
	month, prevMonth := monthStart.Format("2006-01"), prevStart.Format("2006-01")
	requireStatus(t, request(api, http.MethodGet, path+"?month="+month, "", nil), http.StatusUnauthorized)
	for _, query := range []string{"?month=2026-13", "?month=2026-2"} {
		got := response[struct {
			Error struct {
				Code  string `json:"code"`
				Field string `json:"field"`
			} `json:"error"`
		}](t, request(api, http.MethodGet, path+query, "", cookie), http.StatusBadRequest)
		if got.Error.Code != "validation_error" || got.Error.Field != "month" {
			t.Fatalf("invalid month %s = %+v", query, got.Error)
		}
	}
	requireStatus(t, request(api, http.MethodGet, path, "", cookie), http.StatusOK)

	prevFuelDate := prevStart.AddDate(0, 0, 19).Format(time.DateOnly)
	monthFuelDate := monthStart.AddDate(0, 0, 9).Format(time.DateOnly)
	monthServiceDate := monthStart.AddDate(0, 0, 14).Format(time.DateOnly)
	for _, body := range []string{
		fmt.Sprintf(`{"category":"fuel","amountKopecks":500000,"date":%q,"liters":50,"odometerKm":10000,"isFullTank":true}`, prevFuelDate),
		fmt.Sprintf(`{"category":"fuel","amountKopecks":500000,"date":%q,"liters":50,"odometerKm":11000,"isFullTank":true,"comment":"Лукойл"}`, monthFuelDate),
		fmt.Sprintf(`{"category":"service","amountKopecks":200000,"date":%q,"comment":"ТО"}`, monthServiceDate),
	} {
		requireStatus(t, request(api, http.MethodPost, fmt.Sprintf("/api/v1/cars/%d/expenses", carID), body, cookie), http.StatusCreated)
	}
	for _, body := range []string{
		fmt.Sprintf(`{"odometerKm":10000,"recordedDate":%q}`, monthStart.AddDate(0, 0, -1).Format(time.DateOnly)),
		fmt.Sprintf(`{"odometerKm":11000,"recordedDate":%q}`, monthStart.AddDate(0, 1, -1).Format(time.DateOnly)),
	} {
		requireStatus(t, request(api, http.MethodPost, fmt.Sprintf("/api/v1/cars/%d/odometer", carID), body, cookie), http.StatusCreated)
	}
	end := now.AddDate(0, 0, 10).Format(time.DateOnly)
	start := now.AddDate(-1, 0, 0).Format(time.DateOnly)
	if _, err := garage.db.DB.ExecContext(t.Context(), `INSERT INTO insurance_policies
		(car_id, company, policy_number, kind, start_date, end_date, notes, created_at, updated_at)
		VALUES (?, 'Альфа', 'AAA', 'osago', ?, ?, '', ?, ?)`,
		carID, start, end, domain.Timestamp(), domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `INSERT INTO monthly_report_deliveries
		(car_id, report_month, claimed_at, telegram_message_id) VALUES (?, ?, 1, 42)`, carID, month); err != nil {
		t.Fatal(err)
	}

	report := response[monthlyReportJSON](t, request(api, http.MethodGet, path+"?month="+month, "", cookie), http.StatusOK)
	if report.Month != month || report.CompletedMonth != month || report.Currency != "RUB" || report.CarName == "" ||
		report.Current.EntryCount != 2 || report.Current.TotalKopecks != 700000 || report.Previous.TotalKopecks != 500000 {
		t.Fatalf("report = %+v", report)
	}
	if report.DistanceKm == nil || *report.DistanceKm != 1000 || !report.DistanceCoverage.Complete ||
		report.DistanceCoverage.FromDate != monthStart.AddDate(0, 0, -1).Format(time.DateOnly) ||
		report.DistanceCoverage.ToDate != monthStart.AddDate(0, 1, -1).Format(time.DateOnly) {
		t.Fatalf("distance = %v coverage = %+v", report.DistanceKm, report.DistanceCoverage)
	}
	if report.Fuel.FillCount != 1 || report.Fuel.TotalLiters != 50 || report.Fuel.MissingVolumeCount != 0 ||
		report.Fuel.ConsumptionLitersPer100Km == nil || *report.Fuel.ConsumptionLitersPer100Km != 5 || report.Fuel.ConsumptionIntervals != 1 {
		t.Fatalf("fuel = %+v", report.Fuel)
	}
	if len(report.CategoryChanges) != 2 || report.CategoryChanges[0].Category != "fuel" || report.Largest[0].Comment != "Лукойл" {
		t.Fatalf("categories = %+v largest = %+v", report.CategoryChanges, report.Largest)
	}
	if len(report.Plan.Items) == 0 || report.Plan.Items[0].TargetType != "insurance" || report.Plan.Items[0].TargetID == 0 {
		t.Fatalf("plan = %+v", report.Plan)
	}
	var delivered *struct {
		Month        string `json:"month"`
		TotalKopecks int64  `json:"totalKopecks"`
		EntryCount   int64  `json:"entryCount"`
		Sent         bool   `json:"sent"`
	}
	for i := range report.History {
		if report.History[i].Month == month {
			delivered = &report.History[i]
		}
	}
	if delivered == nil || !delivered.Sent || delivered.TotalKopecks != 700000 || delivered.EntryCount != 2 {
		t.Fatalf("history = %+v", report.History)
	}
	// Older months stay reachable and the picker keeps newer months.
	older := monthStart.AddDate(0, -1, 0).Format("2006-01")
	olderReport := response[monthlyReportJSON](t, request(api, http.MethodGet, path+"?month="+older, "", cookie), http.StatusOK)
	if olderReport.Month != older || len(olderReport.Plan.Items) != 0 || len(olderReport.Forecast.Entries) != 0 {
		t.Fatalf("historical report = %+v", olderReport)
	}
	var hasLatest bool
	for _, entry := range olderReport.History {
		if entry.Month == month {
			hasLatest = true
		}
	}
	if !hasLatest || len(olderReport.History) != 12 {
		t.Fatalf("picker dropped newer months: %+v", olderReport.History)
	}
	openMonth := monthStart.AddDate(0, 1, 0).Format("2006-01")
	openReport := response[monthlyReportJSON](t, request(api, http.MethodGet, path+"?month="+openMonth, "", cookie), http.StatusOK)
	if openReport.Month != month || openReport.CompletedMonth != month {
		t.Fatalf("open month request returned month=%s completed=%s, want %s", openReport.Month, openReport.CompletedMonth, month)
	}
	if prevMonth == "" {
		t.Fatal("missing previous month")
	}
	grantCarEditor(t, garage, carID, 101, 202)
	editor := loginAs(t, api, 202)
	requireStatus(t, request(api, http.MethodGet, path+"?month="+month, "", editor), http.StatusOK)
}

func TestRecommendationsEndpointAndActions(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	cookie := loginAs(t, api, 101)
	carID := listCars(t, api, cookie)[0].ID
	path := fmt.Sprintf("/api/v1/cars/%d/recommendations", carID)
	requireStatus(t, request(api, http.MethodGet, path, "", nil), http.StatusUnauthorized)
	if _, err := garage.db.DB.ExecContext(t.Context(), `UPDATE cars SET odometer_km = 1000, odometer_updated_at = '2020-01-01' WHERE id = ?`, carID); err != nil {
		t.Fatal(err)
	}
	if _, err := garage.db.DB.ExecContext(t.Context(), `INSERT INTO maintenance_items
		(car_id, kind, title, notes, due_date, remind_days_before, remind_km_before, created_at, updated_at)
		VALUES (?, 'service', 'Масло', '', '2020-01-02', 14, 1000, ?, ?)`,
		carID, domain.Timestamp(), domain.Timestamp()); err != nil {
		t.Fatal(err)
	}
	list := response[recommendationsJSON](t, request(api, http.MethodGet, path, "", cookie), http.StatusOK)
	if list.CarName == "" || list.Currency != "RUB" || len(list.Items) != 2 {
		t.Fatalf("recommendations = %+v", list)
	}
	var overdueKey string
	for _, item := range list.Items {
		if item.Kind == "overdue" {
			overdueKey = item.Key
			if item.TargetType != "maintenance" || item.TargetID == 0 || item.DueDate == nil || item.DaysRemaining == nil {
				t.Fatalf("overdue item = %+v", item)
			}
		}
	}
	if overdueKey == "" {
		t.Fatalf("missing overdue recommendation in %+v", list.Items)
	}
	requireStatus(t, request(api, http.MethodPost, path+"/action", `{"key":"missing","action":"done"}`, cookie), http.StatusNotFound)
	for _, body := range []string{
		`{"key":"","action":"done"}`,
		`{"key":"` + overdueKey + `","action":"bogus"}`,
	} {
		got := response[struct {
			Error struct {
				Field string `json:"field"`
			} `json:"error"`
		}](t, request(api, http.MethodPost, path+"/action", body, cookie), http.StatusBadRequest)
		if got.Error.Field == "" {
			t.Fatalf("missing validation field for %s", body)
		}
	}
	// Family editors can read recommendations but cannot change car-level actions.
	grantCarEditor(t, garage, carID, 101, 202)
	editor := loginAs(t, api, 202)
	requireStatus(t, request(api, http.MethodGet, path, "", editor), http.StatusOK)
	requireStatus(t, request(api, http.MethodPost, path+"/action", `{"key":"`+overdueKey+`","action":"done"}`, editor), http.StatusForbidden)
	// A second car cannot act on the first car's key.
	if err := garage.db.GrantWhitelist(t.Context(), 101); err != nil {
		t.Fatal(err)
	}
	created := response[struct {
		Car struct {
			ID int64 `json:"id"`
		} `json:"car"`
	}](t, request(api, http.MethodPost, "/api/v1/cars", `{"name":"Вторая"}`, cookie), http.StatusCreated)
	otherPath := fmt.Sprintf("/api/v1/cars/%d/recommendations", created.Car.ID)
	requireStatus(t, request(api, http.MethodPost, otherPath+"/action", `{"key":"`+overdueKey+`","action":"done"}`, cookie), http.StatusNotFound)

	action := response[recommendationsJSON](t, request(api, http.MethodPost, path+"/action", `{"key":"`+overdueKey+`","action":"snooze"}`, cookie), http.StatusOK)
	for _, item := range action.Items {
		if item.Key == overdueKey {
			t.Fatalf("snoozed recommendation stayed visible: %+v", action.Items)
		}
	}
}
