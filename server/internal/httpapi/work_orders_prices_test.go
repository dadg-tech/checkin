package httpapi_test

import (
	"fmt"
	"net/http"
	"reflect"
	"strings"
	"testing"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestLastOrderImportChecksMatchingPaymentsAtCommit(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 450)
	car := carPath(listCars(t, api, owner)[0].ID)
	const header = "Idempotency-Key"
	const body = `{"category":"service","amountKopecks":350000,"expectedServicePayments":0}`
	for _, invalid := range []string{strings.Replace(body, ":0}", ":-1}", 1), strings.Replace(body, "service", "fuel", 1)} {
		requireErrorCode(t, request(api, "POST", car+"/expenses", invalid, owner, header, "invalid"), 400, "validation_error", "expectedServicePayments")
	}
	first := response[domain.Expense](t, request(api, "POST", car+"/expenses", body, owner, header, "first"), 201)
	requireErrorCode(t, request(api, "POST", car+"/expenses", body, owner, header, "second"), 409, "service_payments_changed", "expectedServicePayments")
	replay := response[domain.Expense](t, request(api, "POST", car+"/expenses", body, owner, header, "first"), 200)
	if replay.ID != first.ID {
		t.Fatal("retry registered another expense")
	}
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 350000, 1, 0, 0)
	confirmed := strings.Replace(body, ":0}", ":1}", 1)
	requireStatus(t, request(api, "POST", car+"/expenses", confirmed, owner, header, "second"), 201)
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 700000, 2, 0, 0)
}

func TestWorkOrderPriceConsentAndScope(t *testing.T) {
	t.Parallel()
	g := openGarage(t, t.TempDir(), devConfig(), "")
	api := g.handler
	owner, other := loginAs(t, api, 421), loginAs(t, api, 422)
	car := carPath(listCars(t, api, owner)[0].ID)
	second := carPath(listCars(t, api, other)[0].ID)
	item := response[domain.Expense](t, request(api, "POST", car+"/expenses",
		`{"category":"service","amountKopecks":512300}`, owner), http.StatusCreated)
	body := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":512300,"works":[{"title":"Замена масла",
		"amountKopecks":512300,"priceBreakdown":{"operation":"engine_oil","laborKopecks":212300,"materialsKopecks":300000,"share":true}}]}`, item.ID, item.Date)
	const header, key = "Idempotency-Key", "order-price"
	path := fmt.Sprintf("/work-orders/%d", item.ID)
	requireStatus(t, request(api, "POST", car+"/work-orders", body, other, header, key), http.StatusNotFound)
	requireErrorCode(t, request(api, "POST", car+"/work-orders", body, owner, header, key), 400, "validation_error", "priceBreakdown")
	requireStatus(t, request(api, "PUT", car+"/bmw-club", `{"consent":true,"variant":"G28/320LI/B48","city":"Казань"}`, owner), 204)
	invalid := strings.Replace(body, "212300", "212299", 1)
	requireErrorCode(t, request(api, "POST", car+"/work-orders", invalid, owner, header, key), 400, "validation_error", "priceBreakdown")
	saved := response[store.WorkOrderResult](t, request(api, "POST", car+"/work-orders", body, owner, header, key), 201)
	price := store.PriceBreakdown{Operation: "engine_oil", LaborKopecks: 212300, MaterialsKopecks: 300000, Share: true}
	if len(saved.LogIDs) != 1 || saved.PriceBreakdowns[saved.LogIDs[0]] != price {
		t.Fatalf("price missing from commit: %+v", saved)
	}
	again := response[store.WorkOrderResult](t, request(api, "POST", car+"/work-orders", body, owner, header, key), 200)
	if !reflect.DeepEqual(saved, again) {
		t.Fatalf("replay changed prices: %+v", again)
	}
	requireStatus(t, request(api, "GET", second+path, "", other), 404)
	record := response[store.WorkOrderRecord](t, request(api, "GET", car+path, "", owner), 200)
	if !reflect.DeepEqual(record.WorkOrderResult, saved) {
		t.Fatalf("price missing from record: %+v", record)
	}
	requireStatus(t, request(api, "DELETE", car+"/bmw-club", "", owner), 204)
	price.Share = false
	record = response[store.WorkOrderRecord](t, request(api, "GET", car+path, "", owner), 200)
	if record.PriceBreakdowns[saved.LogIDs[0]] != price {
		t.Fatalf("price still shared: %+v", record)
	}
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 512300, 1, 0, 0)
}
