package httpapi_test

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func TestPartsScopeValidationAndHistory(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 101), loginAs(t, api, 202)
	car := carPath(listCars(t, api, owner)[0].ID)
	second := carPath(listCars(t, api, other)[0].ID)
	add := func(body string) int64 {
		t.Helper()
		return response[stage3Result](t, request(api, "POST", car+"/service-logs", body, owner), 201).Log.ID
	}
	work := add(`{"kind":"repair","title":"Замена колодок","doneDate":"2024-01-17","odometerKm":48100,"amountKopecks":500000}`)
	doc := add(`{"kind":"document","title":"ОСАГО"}`)
	const key = "/parts/12345678-1234-4321-8123-123456789abc"
	const otherKey = "/parts/22345678-1234-4321-8123-123456789abc"
	body := func(logID int64) string {
		return fmt.Sprintf(`{"serviceLogId":%d,"zone":"brakes","name":" Колодки  спереди ","sku":" ATE 100 ","amountKopecks":123456,"purchaseUrl":"https://shop.example/100"}`, logID)
	}
	for method, path := range map[string]string{"GET": "/parts", "PUT": key, "DELETE": key} {
		requireStatus(t, request(api, method, car+path, body(work), nil), 401)
		requireStatus(t, request(api, method, car+path, body(work), other), 404)
	}
	requireStatus(t, request(api, "PUT", second+key, body(work), other), 404)
	requireStatus(t, request(api, "PUT", car+key, body(doc), owner), 404)
	for _, change := range [][2]string{
		{"brakes", "other"}, {" Колодки  спереди ", " "}, {"ATE 100", " "}, {"123456", "0"}, {"123456", "1.5"},
		{"https://shop.example/100", "javascript:alert(1)"}, {"https://", "https://a:b@"},
	} {
		requireStatus(t, request(api, "PUT", car+key, strings.Replace(body(work), change[0], change[1], 1), owner), 400)
	}
	requireStatus(t, request(api, "PUT", car+"/parts/bad-id", body(work), owner), 400)
	load := func() []store.InstalledPart {
		t.Helper()
		return response[itemsResponse[store.InstalledPart]](t, request(api, "GET", car+"/parts", "", owner), 200).Items
	}
	for range 2 {
		requireStatus(t, request(api, "PUT", car+key, body(work), owner), 204)
	}
	requireStatus(t, request(api, "PUT", car+otherKey, strings.Replace(body(work), "Колодки", "КОЛОДКИ", 1), owner), 400)
	requireStatus(t, request(api, "DELETE", second+key, "", other), 204)
	items := load()
	if len(items) != 1 || items[0].Name != "Колодки спереди" || items[0].SKU != "ATE 100" || items[0].Amount == nil || *items[0].Amount != 123456 ||
		items[0].DoneDate != "2024-01-17" || items[0].OdometerKm == nil || *items[0].OdometerKm != 48100 || items[0].ExpenseID == nil {
		t.Fatalf("parts: %+v", items)
	}
	later := add(`{"kind":"service","title":"Колодки","doneDate":"2025-03-16","odometerKm":61200}`)
	requireStatus(t, request(api, "PUT", car+otherKey, strings.Replace(body(later), "123456", "null", 1), owner), 204)
	requireStatus(t, request(api, "PUT", car+key, strings.Replace(body(work), "ATE 100", "ATE 101", 1), owner), 204)
	if items := load(); len(items) != 2 || items[0].ServiceLogID != later || items[0].Amount != nil || items[1].SKU != "ATE 101" {
		t.Fatalf("history: %+v", items)
	}
	requireStatus(t, request(api, "DELETE", car+otherKey, "", owner), 204)
	if items := load(); len(items) != 1 || items[0].ServiceLogID != work {
		t.Fatalf("delete: %+v", items)
	}
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/service-logs/%d", car, work), "", owner), 204)
	if items := load(); items == nil || len(items) != 0 {
		t.Fatalf("cascade: %+v", items)
	}
}

func TestPartsWriteRequiresOwnerAndActiveCar(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor := loginAs(t, api, 301), loginAs(t, api, 302)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	grantCarEditor(t, f, carID, 301, 302)
	work := response[stage3Result](t, request(api, "POST", car+"/service-logs", `{"kind":"repair","title":"Масляный фильтр"}`, owner), 201)
	path := car + "/parts/12345678-1234-4321-8123-123456789abc"
	body := fmt.Sprintf(`{"serviceLogId":%d,"zone":"engine","name":"Фильтр","sku":"A1"}`, work.Log.ID)
	requireStatus(t, request(api, "PUT", path, body, owner), 204)
	requireStatus(t, request(api, "GET", car+"/parts", "", editor), 200)
	requireStatus(t, request(api, "PUT", path, body, editor), 403)
	requireStatus(t, request(api, "DELETE", path, "", editor), 403)
	payment := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":10000}`, editor), 201)
	visit := fmt.Sprintf(`{"expenseId":%d,"paidDate":"%s","paidKopecks":10000,"works":[{"title":"Замена датчика","parts":[%s]}]}`, payment.ID, payment.Date, candidateBody)
	requireStatus(t, request(api, "POST", car+"/work-orders", visit, editor, "Idempotency-Key", "editor"), 403)
	if _, err := f.db.DB.ExecContext(t.Context(), "UPDATE cars SET archived_at = '2026-01-06' WHERE id = ?", carID); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "PUT", path, body, owner), 404)
	requireStatus(t, request(api, "DELETE", path, "", owner), 404)
	if got := response[itemsResponse[store.InstalledPart]](t, request(api, "GET", car+"/parts", "", owner), 200); len(got.Items) != 1 {
		t.Fatalf("archived parts: %+v", got)
	}
}

const candidateBody = `{"zone":"brakes","name":" Датчик  износа ","side":"left","axle":"front","manufacturer":"AcMe","sku":"00-aB 01","purchaseUrl":"https://shop.example/001"}`

func TestPartsPositionsWithinOneWork(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	work := response[stage3Result](t, request(api, "POST", car+"/service-logs", `{"kind":"repair","title":"Замена датчиков"}`, owner), 201)
	body := fmt.Sprintf(`{"serviceLogId":%d,%s`, work.Log.ID, candidateBody[1:])
	for i, entry := range []struct {
		from, to string
		status   int
	}{
		{"left", "left", 204}, {"left", "right", 204}, {"front", "rear", 204},
		{"AcMe", "Other", 400}, {"left", "rear", 400}, {"front", "left", 400},
		{"AcMe", strings.Repeat("Б", 81), 400}, {"brakes", "rear", 400},
	} {
		path := fmt.Sprintf("%s/parts/%08d-1234-4321-8123-123456789abc", car, i)
		requireStatus(t, request(api, "PUT", path, strings.Replace(body, entry.from, entry.to, 1), owner), entry.status)
	}
	items := response[itemsResponse[store.InstalledPart]](t, request(api, "GET", car+"/parts", "", owner), 200).Items
	positions := map[string]bool{"front/left": true, "front/right": true, "rear/left": true}
	for _, p := range items {
		key := p.Axle + "/" + p.Side
		if !positions[key] || p.SKU != "00-aB 01" || p.Manufacturer != "AcMe" || p.ServiceLogID != work.Log.ID || p.OdometerKm != nil {
			t.Fatalf("unexpected installation: %+v", p)
		}
		delete(positions, key)
	}
	if len(positions) != 0 {
		t.Fatalf("missing positions: %v", positions)
	}
}

func TestPartsPlanIdentityAndNoSideEffects(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	path := car + "/parts-plan"
	list := func() []store.PartCandidate {
		t.Helper()
		return response[itemsResponse[store.PartCandidate]](t, request(api, "GET", path, "", owner), 200).Items
	}
	const id = "12345678-1234-4321-8123-123456789abc"
	first := path + "/" + id
	requireStatus(t, request(api, "PUT", path+"/bad-id", candidateBody, owner), 400)
	requireStatus(t, request(api, "DELETE", path+"/bad-id", "", owner), 400)
	for _, change := range [][2]string{
		{"brakes", "other"}, {"Датчик  износа", " "}, {"00-aB 01", " "}, {"AcMe", `A\nB`},
		{"left", "up"}, {"front", "left"}, {"brakes", "rear"}, {"https://", "http://"},
		{"{", `{"confirmed":true,`}, {"{", `{"serviceLogId":1,`}, {"{", `{"amountKopecks":0,`}, {"{", `{"amountKopecks":10000000001,`}, {"{", `{"tier":"unknown",`},
	} {
		requireStatus(t, request(api, "PUT", first, strings.Replace(candidateBody, change[0], change[1], 1), owner), 400)
	}
	requireStatus(t, request(api, "PUT", first, candidateBody, owner), 204)
	items := list()
	if len(items) != 1 || items[0].ID != id || items[0].SKU != "00-aB 01" || items[0].Manufacturer != "AcMe" ||
		items[0].Zone != "brakes" || items[0].Name != "Датчик износа" || items[0].Side != "left" || items[0].Axle != "front" ||
		items[0].PurchaseURL != "https://shop.example/001" {
		t.Fatalf("plan: %+v", items)
	}
	if _, err := time.Parse(time.RFC3339Nano, items[0].SavedAt); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "PUT", first, candidateBody, owner), 204)
	requireStatus(t, request(api, "PUT", first, strings.Replace(candidateBody, "AcMe", "Other", 1), owner), 400)
	requireStatus(t, request(api, "PUT", path+"/22345678-1234-4321-8123-123456789abc", strings.Replace(candidateBody, "Датчик  износа", "ДАТЧИК износа", 1), owner), 204)
	if again := list(); len(again) != 1 || again[0] != items[0] {
		t.Fatalf("changed after retry: %+v", again)
	}
	alternatePath := path + "/22345678-1234-4321-8123-123456789abc"
	updatedBody := strings.Replace(candidateBody, "{", `{"amountKopecks":125000,"tier":"brand",`, 1)
	updatedBody = strings.Replace(updatedBody, "shop.example/001", "shop.example/002", 1)
	requireStatus(t, request(api, "PUT", alternatePath, updatedBody, owner), 204)
	if got := list(); len(got) != 1 || got[0].ID != id || got[0].SavedAt != items[0].SavedAt ||
		got[0].Amount == nil || *got[0].Amount != 125000 || got[0].Tier != "brand" || got[0].PurchaseURL != "https://shop.example/002" {
		t.Fatalf("updated candidate: %+v", got)
	}
	const identity = `{"zone":"brakes","name":"Датчик износа","side":"left","axle":"front","manufacturer":"AcMe","sku":"00-aB 01"`
	requireStatus(t, request(api, "PUT", first, identity+`,"tier":"oem"}`, owner), 204)
	if got := list()[0]; got.Amount == nil || *got.Amount != 125000 || got.Tier != "oem" || got.PurchaseURL != "https://shop.example/002" {
		t.Fatalf("partially updated candidate: %+v", got)
	}
	requireStatus(t, request(api, "PUT", first, identity+`,"amountKopecks":null,"tier":"","purchaseUrl":""}`, owner), 204)
	if got := list()[0]; got.Amount != nil || got.Tier != "" || got.PurchaseURL != "" {
		t.Fatalf("cleared candidate fields: %+v", got)
	}
	for i, change := range [][2]string{{"AcMe", "Other"}, {"left", "right"}, {"front", "rear"}, {"00-aB 01", "00AB01"}} {
		url := fmt.Sprintf("%s/%08d-1234-4321-8123-123456789abc", path, i)
		requireStatus(t, request(api, "PUT", url, strings.Replace(candidateBody, change[0], change[1], 1), owner), 204)
	}
	if got := list(); len(got) != 5 {
		t.Fatalf("merged distinct candidates: %+v", got)
	}
	requireStatus(t, request(api, "DELETE", first, "", owner), 204)
	if got := list(); len(got) != 4 {
		t.Fatalf("plan after removal: %+v", got)
	}
	requireSummary(t, request(api, "GET", car+"/summary", "", owner), 0, 0, 0, 0)
	for _, endpoint := range []string{"/parts", "/service-logs", "/warranties", "/maintenance", "/expenses"} {
		if got := response[itemsResponse[any]](t, request(api, "GET", car+endpoint, "", owner), 200); len(got.Items) != 0 {
			t.Errorf("planning changed %s: %+v", endpoint, got.Items)
		}
	}
}

func TestPartsPlanPrivateToOwnerAndCar(t *testing.T) {
	t.Parallel()
	f := openGarage(t, t.TempDir(), devConfig(), "")
	api := f.handler
	owner, editor, other := loginAs(t, api, 301), loginAs(t, api, 302), loginAs(t, api, 303)
	carID := listCars(t, api, owner)[0].ID
	car := carPath(carID)
	grantCarEditor(t, f, carID, 301, 302)
	path := car + "/parts-plan"
	const suffix = "/12345678-1234-4321-8123-123456789abc"
	requireStatus(t, request(api, "PUT", path+suffix, candidateBody, owner), 204)
	for method, endpoint := range map[string]string{"GET": path, "PUT": path + suffix, "DELETE": path + suffix} {
		requireStatus(t, request(api, method, endpoint, candidateBody, nil), 401)
		requireStatus(t, request(api, method, endpoint, candidateBody, other), 404)
		requireStatus(t, request(api, method, endpoint, candidateBody, editor), 403)
	}
	requireStatus(t, request(api, "POST", car+"/archive", "", owner), 204)
	requireStatus(t, request(api, "PUT", path+suffix, candidateBody, owner), 404)
	requireStatus(t, request(api, "DELETE", path+suffix, "", owner), 404)
	next := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"Новая машина"}`, owner), 201)
	second := carPath(next.Car.ID) + "/parts-plan"
	if got := response[itemsResponse[store.PartCandidate]](t, request(api, "GET", second, "", owner), 200); got.Items == nil || len(got.Items) != 0 {
		t.Fatalf("new car plan: %+v", got)
	}
	requireStatus(t, request(api, "PUT", second+suffix, candidateBody, owner), 204)
	requireStatus(t, request(api, "DELETE", second+suffix, "", owner), 204)
	if got := response[itemsResponse[store.PartCandidate]](t, request(api, "GET", path, "", owner), 200); len(got.Items) != 1 {
		t.Fatalf("archived car plan changed: %+v", got)
	}
	if _, err := f.db.DB.ExecContext(t.Context(), `DELETE FROM beta_invites WHERE redeemed_by=(SELECT id FROM users WHERE telegram_id=301)`); err != nil {
		t.Fatal(err)
	}
	requireStatus(t, request(api, "GET", path, "", owner), 200)
	requireErrorCode(t, request(api, "PUT", second+suffix, candidateBody, owner), 403, "READ_ONLY", "")
	requireErrorCode(t, request(api, "DELETE", second+suffix, "", owner), 403, "READ_ONLY", "")
}
