package httpapi_test

import (
	"bytes"
	"fmt"
	"image"
	"image/png"
	"net/http/httptest"
	"testing"

	"checkin/server/internal/domain"
)

func TestParkingTripPaymentAndFinishAreAtomic(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trip := response[testTrip](t, request(api, "POST", car+"/trips", `{"name":"Drive","odometerKm":10}`, owner, "Idempotency-Key", "trip"), 201)
	path := car + "/parking"
	p := response[domain.ParkingSession](t, request(api, "POST", path, `{"spotNote":"P2"}`, owner), 201)
	pay := func(id int64) *httptest.ResponseRecorder {
		return request(api, "POST", fmt.Sprintf("%s/%d/expense", path, p.ID), fmt.Sprintf(`{"amountKopecks":800,"date":"2020-01-01","finish":true,"tripId":%d}`, id), owner, "Idempotency-Key", "park")
	}
	requireErrorCode(t, pay(trip.ID+1), 400, "validation_error", "tripId")
	state := response[struct {
		Active *domain.ParkingSession
	}](t, request(api, "GET", path, "", owner), 200)
	if state.Active == nil || state.Active.ID != p.ID || state.Active.ExpenseID != nil {
		t.Fatalf("invalid trip paid for or closed the session: %+v", state.Active)
	}
	type payment struct {
		Session domain.ParkingSession
		Expense domain.Expense
	}
	saved := response[payment](t, pay(trip.ID), 201)
	if saved.Session.EndedAt == nil || saved.Session.ExpenseID == nil || *saved.Session.ExpenseID != saved.Expense.ID ||
		saved.Expense.TripID == nil || *saved.Expense.TripID != trip.ID {
		t.Fatalf("parking payment = %+v", saved)
	}
	done := response[testTrip](t, request(api, "POST", fmt.Sprintf("%s/trips/%d/finish", car, trip.ID), `{"odometerKm":20}`, owner), 200)
	if done.TotalKopecks != 800 || done.EntryCount != 1 {
		t.Fatalf("parking trip = %+v", done)
	}
	again := response[payment](t, pay(trip.ID), 200)
	if again.Expense.ID != saved.Expense.ID {
		t.Fatalf("parking payment replay = %+v", again)
	}
}

func TestParkingConflictingReplayKeepsSessionActive(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := devLogin(t, api)
	car := carPath(listCars(t, api, owner)[0].ID)
	trip := response[testTrip](t, request(api, "POST", car+"/trips", `{"name":"Drive","odometerKm":10}`, owner, "Idempotency-Key", "trip"), 201)
	path := car + "/parking"
	p := response[domain.ParkingSession](t, request(api, "POST", path, `{"spotNote":"P2"}`, owner), 201)
	pay := func(body string) *httptest.ResponseRecorder {
		return request(api, "POST", fmt.Sprintf("%s/%d/expense", path, p.ID), body, owner, "Idempotency-Key", "payment")
	}
	body := fmt.Sprintf(`{"amountKopecks":800,"tripId":%d}`, trip.ID)
	requireStatus(t, pay(body), 201)
	for _, changed := range []string{
		`{"amountKopecks":800,"tripId":0,"finish":true}`,
		`{"amountKopecks":800}`,
		fmt.Sprintf(`{"amountKopecks":800,"tripId":%d,"finish":true}`, trip.ID),
	} {
		requireErrorCode(t, pay(changed), 400, "validation_error", "Idempotency-Key")
	}
	requireStatus(t, pay(body), 200)
	unkeyed := request(api, "POST", fmt.Sprintf("%s/%d/expense", path, p.ID), `{"amountKopecks":800,"tripId":0,"finish":true}`, owner)
	requireErrorCode(t, unkeyed, 400, "validation_error", "tripId")
	state := response[struct{ Active *domain.ParkingSession }](t, request(api, "GET", path, "", owner), 200)
	if state.Active == nil || state.Active.ID != p.ID || state.Active.ExpenseID == nil {
		t.Fatalf("conflicting replay changed the active session: %+v", state.Active)
	}
}

func TestParkingHTTPPhotoAndExpense(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, outsider := loginAs(t, api, 101), loginAs(t, api, 202)
	path := fmt.Sprintf("%s/%d/parking", carsPath, listCars(t, api, owner)[0].ID)
	var photo bytes.Buffer
	if err := png.Encode(&photo, image.NewRGBA(image.Rect(0, 0, 2, 2))); err != nil {
		t.Fatal(err)
	}
	p := response[domain.ParkingSession](t, multipartRequest(t, api, path, owner, "file", "spot.txt", photo.Bytes(),
		map[string]string{"payload": `{"spotNote":"P2","latitude":55,"longitude":37,"hourlyRateKopecks":9000}`}), 201)
	if !p.HasPhoto || p.PhotoURL == "" || p.CreatedBy == nil {
		t.Fatalf("created session: %+v", p)
	}
	requireStatus(t, request(api, "GET", p.PhotoURL, "", outsider), 404)
	for _, suffix := range []string{"", "?download=1"} {
		file := request(api, "GET", p.PhotoURL+suffix, "", owner)
		requireStatus(t, file, 200)
		if file.Header().Get("ETag") == "" || file.Header().Get("Cache-Control") != "private, no-store" {
			t.Fatalf("photo headers: %v", file.Header())
		}
	}
	item := fmt.Sprintf("%s/%d", path, p.ID)
	p = response[domain.ParkingSession](t, request(api, "PATCH", item,
		`{"latitude":null,"longitude":null,"hourlyRateKopecks":null,"durationMinutes":30}`, owner), 200)
	if p.Latitude != nil || p.Longitude != nil || p.HourlyRateKopecks != nil || p.ExpiresAt == nil {
		t.Fatalf("updated session: %+v", p)
	}
	requireStatus(t, request(api, "POST", item+"/expense", `{"amountKopecks":12000,"finish":true}`, owner), 201)
	requireStatus(t, request(api, "POST", item+"/expense", `{"amountKopecks":15000}`, owner), 200)
	state := response[struct {
		Active *domain.ParkingSession
	}](t, request(api, "GET", path, "", owner), 200)
	if state.Active != nil {
		t.Fatalf("active after expense and finish: %+v", state.Active)
	}
}
