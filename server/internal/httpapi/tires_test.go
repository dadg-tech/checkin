package httpapi_test

import (
	"fmt"
	"net/http"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/httpapi"
	"checkin/server/internal/reminders"
	"checkin/server/internal/storetest"
	"checkin/server/internal/weather"
)

func TestTirePurchaseLink(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	summer, winter := a+"/tires/sets/summer", a+"/tires/sets/winter"
	const purchase = `{"date":"2025-03-01","category":"service","amountKopecks":2500010}`
	expense := response[domain.Expense](t, request(api, "POST", a+"/expenses", purchase, alice), 201)
	foreign := response[domain.Expense](t, request(api, "POST", b+"/expenses", purchase, bob), 201)
	lot := response[domain.Supply](t, request(api, "POST", a+"/supplies",
		`{"name":"Фильтр","location":"garage","unit":"pcs","quantity":1,"purchaseDate":"2025-03-01","amountKopecks":1000}`,
		alice, "Idempotency-Key", "lot"), 201)
	work := response[stage3Result](t, request(api, "POST", a+"/service-logs",
		`{"title":"Монтаж","doneDate":"2025-03-01","amountKopecks":100000}`, alice, "Idempotency-Key", "work"), 201)
	body := func(id int64) string {
		return fmt.Sprintf(`{"purchaseDate":"2025-03-01","purchaseExpenseId":%d,"lifespanKm":40000}`, id)
	}
	for _, invalid := range []string{
		body(foreign.ID), body(*lot.ExpenseID), body(work.Expense.ID), body(0),
		fmt.Sprintf(`{"purchaseDate":"2025-03-02","purchaseExpenseId":%d,"lifespanKm":40000}`, expense.ID),
		`{"purchaseExpenseId":1,"lifespanKm":40000}`,
		`{"purchaseDate":"2025-03-01","lifespanKm":40000}`,
	} {
		requireErrorCode(t, request(api, "PUT", summer, invalid, alice), 400, "validation_error", "purchaseExpenseId")
	}
	for _, km := range []string{"null", "0", "10000000"} {
		invalid := fmt.Sprintf(`{"purchaseDate":"2025-03-01","purchaseExpenseId":%d,"lifespanKm":%s}`, expense.ID, km)
		requireErrorCode(t, request(api, "PUT", summer, invalid, alice), 400, "validation_error", "lifespanKm")
	}

	check := func(linked bool) {
		t.Helper()
		set := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), 200).Sets[0]
		if linked {
			if set.PurchaseExpenseID == nil || *set.PurchaseExpenseID != expense.ID || set.LifespanKm == nil || *set.LifespanKm != 40000 {
				t.Fatalf("missing purchase link: %+v", set)
			}
		} else if set.PurchaseExpenseID != nil || set.LifespanKm != nil {
			t.Fatalf("stale purchase link: %+v", set)
		}
	}
	check(false)
	for range 2 {
		requireStatus(t, request(api, "PUT", summer, body(expense.ID), alice), 204)
	}
	requireErrorCode(t, request(api, "PUT", winter, body(expense.ID), alice), 400, "validation_error", "purchaseExpenseId")
	path := fmt.Sprintf("%s/expenses/%d", a, expense.ID)
	requireStatus(t, request(api, "PATCH", path, `{"category":"other","amountKopecks":2100000}`, alice), 200)
	check(true)
	requireStatus(t, request(api, "PATCH", path, `{"date":"2025-03-02"}`, alice), 200)
	check(false)
	requireStatus(t, request(api, "PATCH", path, `{"date":"2025-03-01"}`, alice), 200)
	requireStatus(t, request(api, "PUT", summer, body(expense.ID), alice), 204)
	requireStatus(t, request(api, "PUT", summer, `{"purchaseExpenseId":null,"lifespanKm":null}`, alice), 204)
	check(false)
	requireStatus(t, request(api, "PUT", summer, body(expense.ID), alice), 204)
	requireStatus(t, request(api, "DELETE", path, "", alice), 204)
	check(false)
}

func TestTiresChangeovers(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const path = "/api/v1/cars/1/tires"
	const history = path + "/changeovers"
	const winter = path + "/sets/winter"
	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", winter, `{}`, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", history, `{}`, nil), http.StatusUnauthorized)
	initial := response[domain.Tires](t, request(api, "GET", path, "", cookie), http.StatusOK)
	if len(initial.Sets) != 2 || initial.Sets[0].Season != domain.SummerTires || initial.Sets[1].Season != domain.WinterTires || initial.Changeovers == nil || len(initial.Changeovers) != 0 {
		t.Fatalf("initial tires = %+v", initial)
	}
	requireStatus(t, request(api, "PUT", winter,
		`{"model":" Hakkapeliitta 10 ","size":"205/55 R16","purchaseDate":"2023-10-01","storageLocation":"Гараж"}`, cookie), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", winter, `{"purchaseDate":"2023-02-29"}`, cookie), http.StatusBadRequest)
	requireStatus(t, request(api, "PUT", path+"/sets/all", `{}`, cookie), http.StatusNotFound)

	const spring = `{"season":"summer","date":"2024-04-15","odometerKm":45000}`
	const fall = `{"season":"winter","date":"2023-11-05","odometerKm":42000}`
	for _, body := range []string{spring, fall, fall} {
		requireStatus(t, request(api, "POST", history, body, cookie), http.StatusNoContent)
	}
	for _, body := range []string{
		`{"season":"summer","date":"2023-11-05","odometerKm":42000}`,
		`{"season":"summer","date":"2023-11-06","odometerKm":41000}`,
		`{"season":"summer","date":"2023-11-06","odometerKm":46000}`,
		`{"season":"winter","date":"2999-11-06","odometerKm":46000}`,
		`{"season":"winter","date":"2024-02-30","odometerKm":44000}`,
		`{"season":"all","date":"2023-11-06","odometerKm":44000}`,
		`{"season":"winter","date":"2023-11-06","odometerKm":0}`,
	} {
		requireStatus(t, request(api, "POST", history, body, cookie), http.StatusBadRequest)
	}
	loaded := response[domain.Tires](t, request(api, "GET", path, "", cookie), http.StatusOK)
	set := loaded.Sets[1]
	if set.Model != "Hakkapeliitta 10" || set.Size != "205/55 R16" || set.PurchaseDate == nil || *set.PurchaseDate != "2023-10-01" || set.StorageLocation != "Гараж" {
		t.Fatalf("winter set = %+v", set)
	}
	if len(loaded.Changeovers) != 2 || loaded.Changeovers[0].OdometerKm != 45000 || loaded.Changeovers[1].OdometerKm != 42000 {
		t.Fatalf("changeovers = %+v", loaded.Changeovers)
	}

	id := strconv.FormatInt(loaded.Changeovers[1].ID, 10)
	const corrected = `{"season":"winter","date":"2023-11-04","odometerKm":41900}`
	requireStatus(t, request(api, "PUT", history+"/"+id, corrected, cookie), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", history+"/"+id, corrected, cookie), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", history+"/9999", `{"season":"winter","date":"2023-11-03","odometerKm":41800}`, cookie), http.StatusNotFound)
	updated := response[domain.Tires](t, request(api, "GET", path, "", cookie), http.StatusOK)
	if len(updated.Changeovers) != 2 || updated.Changeovers[1].ID != loaded.Changeovers[1].ID || updated.Changeovers[1].OdometerKm != 41900 || updated.Changeovers[1].Date != "2023-11-04" {
		t.Fatalf("corrected changeovers = %+v", updated.Changeovers)
	}
	car := response[testCar](t, request(api, "GET", "/api/v1/cars/1", "", cookie), http.StatusOK)
	if car.OdometerUpdatedAt != nil || car.OdometerKm != 0 {
		t.Fatalf("changeovers changed car odometer: %+v", car)
	}
}

type tireForecast struct {
	dates []string
	min   []*float64
}

func (f tireForecast) Forecast(code string, now time.Time) weather.Daily {
	return weather.Daily{Dates: f.dates, Min: f.min}
}

func TestTiresTrackingTreadRotationAndWeather(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	db := storetest.Open(t, filepath.Join(dir, "checkin.sqlite"))
	now := time.Now()
	city, _ := weather.Lookup("kazan")
	local := city.LocalTime(now)
	dates := make([]string, 6)
	for i := range dates {
		dates[i] = local.AddDate(0, 0, i).Format(time.DateOnly)
	}
	f := func(value float64) *float64 { return &value }
	globals := func(v float64) []*float64 {
		out := make([]*float64, len(dates))
		for i := range out {
			out[i] = f(v)
		}
		return out
	}
	svc, err := reminders.New(db, nil, "", func() time.Time { return now })
	if err != nil {
		t.Fatal(err)
	}
	svc.SetWeatherForecast(tireForecast{dates: dates, min: globals(3.0)})
	api := openGarageWithDB(t, db, devConfig(), httpapi.Config{DataDir: dir, Reminders: svc}).handler
	alice, bob := loginAs(t, api, 101), loginAs(t, api, 202)
	var aliceUserID domain.UserID
	if err := db.DB.QueryRowContext(t.Context(), "SELECT id FROM users WHERE telegram_id = 101").Scan(&aliceUserID); err != nil {
		t.Fatal(err)
	}
	if _, err := db.UpdateNotifications(t.Context(), aliceUserID, domain.NotificationSettingsPatch{CityCode: new("kazan")}); err != nil {
		t.Fatal(err)
	}
	a := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, alice)[0].ID)
	b := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, bob)[0].ID)
	requireStatus(t, request(api, "GET", a+"/tires/tread-logs", "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", a+"/tires/rotate", "{}", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", a+"/tires/changeovers",
		"{\"season\":\"summer\",\"date\":\"2026-01-01\",\"odometerKm\":20000}", alice), http.StatusNoContent)
	initial := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	summer := initial.Sets[0]
	if summer.Season != domain.SummerTires || summer.AccruedKm != 0 || summer.LastOdometerKm == nil || *summer.LastOdometerKm != 20000 {
		t.Fatalf("initial summer = %+v", summer)
	}
	if !initial.WeatherChangeover.ChangeRecommended || initial.WeatherChangeover.TargetSeason != domain.WinterTires || initial.WeatherChangeover.ConsecutiveDays < 5 {
		t.Fatalf("cold weather = %+v", initial.WeatherChangeover)
	}
	requireStatus(t, request(api, "POST", a+"/odometer", "{\"odometerKm\":25000,\"recordedDate\":\"2026-01-02\"}", alice), http.StatusCreated)
	accrued := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	if got := accrued.Sets[0]; got.AccruedKm != 5000 || got.LastOdometerKm == nil || *got.LastOdometerKm != 25000 {
		t.Fatalf("accrued summer = %+v", got)
	}
	for _, body := range []string{
		"{\"season\":\"all\",\"measuredOn\":\"2026-01-03\",\"flMmTenths\":30,\"frMmTenths\":30,\"rlMmTenths\":30,\"rrMmTenths\":30,\"odometerKm\":25000}",
		"{\"season\":\"summer\",\"measuredOn\":\"2999-01-03\",\"flMmTenths\":30,\"frMmTenths\":30,\"rlMmTenths\":30,\"rrMmTenths\":30,\"odometerKm\":25000}",
		"{\"season\":\"summer\",\"measuredOn\":\"2026-01-03\",\"flMmTenths\":301,\"frMmTenths\":30,\"rlMmTenths\":30,\"rrMmTenths\":30,\"odometerKm\":25000}",
		"{\"season\":\"summer\",\"measuredOn\":\"2026-01-03\",\"flMmTenths\":30,\"frMmTenths\":30,\"rlMmTenths\":30,\"rrMmTenths\":30,\"odometerKm\":0}",
		"{\"season\":\"summer\",\"measuredOn\":\"2026-01-03\",\"flMmTenths\":30,\"frMmTenths\":30,\"rlMmTenths\":30,\"odometerKm\":25000}",
	} {
		requireStatus(t, request(api, "POST", a+"/tires/tread-logs", body, alice), http.StatusBadRequest)
	}
	created := response[domain.TireTreadLog](t, request(api, "POST", a+"/tires/tread-logs",
		"{\"season\":\"summer\",\"measuredOn\":\"2026-01-03\",\"flMmTenths\":29,\"frMmTenths\":45,\"rlMmTenths\":46,\"rrMmTenths\":44,\"odometerKm\":25000,\"note\":\" check \"}", alice), http.StatusCreated)
	if created.ID == 0 || created.Season != domain.SummerTires || created.Note != "check" || created.CreatedAt == "" {
		t.Fatalf("created tread log = %+v", created)
	}
	logs := response[domain.TireTreadLogs](t, request(api, "GET", a+"/tires/tread-logs", "", alice), http.StatusOK)
	if len(logs.Logs) != 1 || logs.Logs[0].ID != created.ID || logs.Logs[0].FLMmTenths != 29 {
		t.Fatalf("logs = %+v", logs)
	}
	withTread := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	if got := withTread.Sets[0]; got.MinTreadTenths == nil || *got.MinTreadTenths != 29 || !got.TreadWarning || len(withTread.TreadLogs) != 1 {
		t.Fatalf("tread status = %+v", got)
	}
	otherLogs := response[domain.TireTreadLogs](t, request(api, "GET", b+"/tires/tread-logs", "", bob), http.StatusOK)
	if len(otherLogs.Logs) != 0 {
		t.Fatalf("cross-car logs leaked: %+v", otherLogs)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/tires/tread-logs/%d", b, created.ID), "", bob), http.StatusNotFound)
	requireStatus(t, request(api, "POST", a+"/tires/rotate", "{}", alice), http.StatusNoContent)
	rotated := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	if got := rotated.Sets[0]; got.RotationDue || got.LastRotationKm == nil || *got.LastRotationKm != 25000 {
		t.Fatalf("rotated summer = %+v", got)
	}
	requireStatus(t, request(api, "POST", a+"/odometer", "{\"odometerKm\":36000,\"recordedDate\":\"2026-01-04\"}", alice), http.StatusCreated)
	due := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	if got := due.Sets[0]; !got.RotationDue || got.AccruedKm != 16000 {
		t.Fatalf("rotation due summer = %+v", got)
	}
	svc.SetWeatherForecast(tireForecast{dates: dates, min: globals(12.0)})
	requireStatus(t, request(api, "POST", a+"/tires/changeovers",
		"{\"season\":\"winter\",\"date\":\"2026-01-05\",\"odometerKm\":36000}", alice), http.StatusNoContent)
	winter := response[domain.Tires](t, request(api, "GET", a+"/tires", "", alice), http.StatusOK)
	if winter.WeatherChangeover.CurrentSeason != domain.WinterTires || !winter.WeatherChangeover.ChangeRecommended ||
		winter.WeatherChangeover.TargetSeason != domain.SummerTires {
		t.Fatalf("warm weather = %+v", winter.WeatherChangeover)
	}
	if got := winter.Sets[1]; got.Season != domain.WinterTires || got.LastOdometerKm == nil || *got.LastOdometerKm != 36000 {
		t.Fatalf("winter baseline = %+v", got)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/tires/tread-logs/%d", a, created.ID), "", alice), http.StatusNoContent)
	empty := response[domain.TireTreadLogs](t, request(api, "GET", a+"/tires/tread-logs", "", alice), http.StatusOK)
	if len(empty.Logs) != 0 {
		t.Fatalf("logs after delete = %+v", empty)
	}
	zero := response[domain.TireTreadLog](t, request(api, "POST", a+"/tires/tread-logs",
		"{\"season\":\"summer\",\"measuredOn\":\"2026-01-04\",\"flMmTenths\":0,\"frMmTenths\":50,\"rlMmTenths\":50,\"rrMmTenths\":50,\"odometerKm\":36000,\"note\":\"worn\"}", alice), http.StatusCreated)
	if zero.FLMmTenths != 0 {
		t.Fatalf("explicit zero tread = %+v", zero)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/tires/tread-logs/%d", a, zero.ID), "", alice), http.StatusNoContent)
}
