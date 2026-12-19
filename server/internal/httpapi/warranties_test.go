package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestWarrantyIsolationAndLifecycle(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	first, other := loginAs(t, api, 111), loginAs(t, api, 222)
	car := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, first)[0].ID)
	secondCar := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, other)[0].ID)
	expense := response[testExpense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":12300,"date":"2024-01-31"}`, first), http.StatusCreated)
	const key = "/12345678-1234-4321-8123-123456789abc"
	list := car + "/warranties"
	path := list + key
	body := fmt.Sprintf(`{"expenseId":%d,"title":" АКБ ","startDate":"2024-01-31","months":1,"startKm":42000,"distanceKm":10000}`, expense.ID)
	for method, url := range map[string]string{"GET": list, "PUT": path, "DELETE": path} {
		requireStatus(t, request(api, method, url, body, nil), http.StatusUnauthorized)
		requireStatus(t, request(api, method, url, body, other), http.StatusNotFound)
	}
	requireStatus(t, request(api, "PUT", secondCar+"/warranties"+key, body, other), http.StatusNotFound)
	for _, bad := range []string{
		strings.Replace(body, " АКБ ", " ", 1),
		strings.Replace(body, "2024-01-31", "2024-02-30", 1),
		strings.Replace(body, "2024-01-31", "2999-01-31", 1),
		strings.Replace(body, `"months":1`, `"months":0`, 1),
		strings.Replace(body, "42000", "null", 1),
		strings.Replace(body, "10000", "-1", 1),
		strings.Replace(body, "{", `{"serviceLogId":1,`, 1),
	} {
		requireStatus(t, request(api, "PUT", path, bad, first), http.StatusBadRequest)
	}
	requireStatus(t, request(api, "PUT", list+"/invalid", body, first), http.StatusBadRequest)
	get := func() []domain.Warranty {
		return response[struct{ Items []domain.Warranty }](t, request(api, "GET", list, "", first), http.StatusOK).Items
	}
	for range 2 {
		requireStatus(t, request(api, "PUT", path, body, first), http.StatusNoContent)
	}
	if items := get(); len(items) != 1 || items[0].Title != "АКБ" || items[0].EndDate != "2024-02-29" || items[0].EndKm == nil || *items[0].EndKm != 52000 || !items[0].Expired || items[0].DueSoon {
		t.Fatalf("warranties = %+v", items)
	}
	requireStatus(t, request(api, "DELETE", secondCar+"/warranties"+key, "", other), http.StatusNoContent)
	if len(get()) != 1 {
		t.Fatal("other car removed warranty")
	}
	requireStatus(t, request(api, "DELETE", car+fmt.Sprintf("/expenses/%d", expense.ID), "", first), http.StatusNoContent)
	if items := get(); items == nil || len(items) != 0 {
		t.Fatalf("after cascade = %+v", items)
	}
}
