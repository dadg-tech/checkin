package httpapi_test

import (
	"crypto/sha256"
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestCarCreationWithVIN(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 101)
	first := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, owner)[0].ID)
	requireStatus(t, request(api, "POST", first+"/archive", "", owner), 204)

	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"BMW","vin":"WBA3B11000A12345ſ"}`, owner), 400, "validation_error", "vin")
	requireErrorCode(t, request(api, "POST", carsPath, `{"name":"BMW","spec":"`+strings.Repeat("Я", 81)+`"}`, owner), 400, "validation_error", "spec")
	const body = `{"name":" BMW 320i ","spec":" F30 ","vin":" wba3b11000a123456 "}`
	created := request(api, "POST", carsPath, body, owner)
	car := response[struct{ Car domain.CarOption }](t, created, 201).Car
	path := fmt.Sprintf("%s/%d", carsPath, car.ID)
	info := request(api, "GET", path, "", owner)
	profile := response[domain.Car](t, info, 200)
	if car.Name != "BMW 320i" || profile.Spec != "F30" || created.Header().Get("Location") != path {
		t.Fatalf("wrong new car: %+v", profile)
	}
	for _, w := range []string{created.Body.String(), request(api, "GET", carsPath, "", owner).Body.String(), info.Body.String()} {
		if strings.Contains(w, `"vin"`) || strings.Contains(w, "WBA3B11000A123456") {
			t.Fatalf("VIN outside passport: %s", w)
		}
	}
	for url, want := range map[string]string{first: "", path: "WBA3B11000A123456"} {
		passport := response[domain.CarPassport](t, request(api, "GET", url+"/passport", "", owner), 200)
		if passport.VIN != want || len(passport.Items) != 0 {
			t.Fatalf("unexpected passport for %s: %+v", url, passport)
		}
	}
}

func TestOnboardingWithVIN(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner := loginAs(t, api, 101)
	path := fmt.Sprintf("%s/%d", carsPath, listCars(t, api, owner)[0].ID)
	put := func(body string, status int) {
		t.Helper()
		requireStatus(t, request(api, "PUT", path+"/onboarding", body, owner), status)
	}
	put(`{"skip":true,"vin":""}`, 400)
	put(`{"skip":true,"spec":""}`, 400)
	put(`{"name":"BMW","vin":"short"}`, 400)
	put(`{"name":"BMW","spec":"`+strings.Repeat("x", 81)+`"}`, 400)
	put(`{"name":"BMW","vin":"WBA3B11000A123456","spec":"F30","calendar":{"intervalMonths":0}}`, 400)
	if got := response[domain.CarPassport](t, request(api, "GET", path+"/passport", "", owner), 200); got.VIN != "" {
		t.Fatalf("failed setup saved VIN: %+v", got)
	}
	put(`{"name":"BMW","vin":" wba3b11000a123456 ","spec":" F30 "}`, 204)
	put(`{"name":"BMW","vin":"WBA3B11000A123456","spec":"F30"}`, 204)
	put(`{"name":"BMW","vin":"WBA3B11000A123457","spec":"F30"}`, 409)
	put(`{"name":"BMW","vin":"WBA3B11000A123456","spec":"F31"}`, 409)
	car := response[domain.Car](t, request(api, "GET", path, "", owner), 200)
	passport := response[domain.CarPassport](t, request(api, "GET", path+"/passport", "", owner), 200)
	if car.Spec != "F30" || passport.VIN != "WBA3B11000A123456" {
		t.Fatalf("setup details: %+v %+v", car, passport)
	}
}

func TestPassportProfileAndLegacyOnboarding(t *testing.T) {
	t.Parallel()
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := loginAs(t, api, 101)
	id := listCars(t, api, owner)[0].ID
	path := fmt.Sprintf("%s/%d", carsPath, id)
	requireStatus(t, request(api, "PATCH", path, `{"plate":"А001АА"}`, owner), 200)
	save := func(body string, status int) {
		t.Helper()
		w := request(api, "PUT", path+"/passport", body, owner)
		requireStatus(t, w, status)
		if status == 200 && strings.Contains(w.Body.String(), `"profile"`) {
			t.Fatalf("profile in passport: %s", w.Body.String())
		}
	}
	save(`{"vin":"WBA3B11000A123456","items":[],"profile":{"name":" BMW 320i ","spec":" F30 "}}`, 200)
	save(`{"vin":"","items":[],"profile":{"name":"Other"}}`, 400)
	save(`{"vin":"","items":[],"profile":{"name":"Other","spec":null}}`, 400)
	save(`{"vin":"","items":[],"profile":{"name":" ","spec":"F10"}}`, 400)
	save(`{"vin":"","items":[],"profile":{"name":"Other","spec":"`+strings.Repeat("x", 81)+`"}}`, 400)
	save(`{"vin":"WBA3B11000A123456","items":[{"key":"Масло","value":"5W-30"}]}`, 200)
	if _, err := garage.db.DB.Exec(`CREATE TRIGGER reject_item BEFORE INSERT ON car_passport_items
		BEGIN SELECT RAISE(ABORT, 'write failed'); END`); err != nil {
		t.Fatal(err)
	}
	save(`{"vin":"","items":[{"key":"New","value":"1"}],"profile":{"name":"Other","spec":"F10"}}`, 500)
	check := func(name string) {
		t.Helper()
		car := response[domain.Car](t, request(api, "GET", path, "", owner), 200)
		passport := response[domain.CarPassport](t, request(api, "GET", path+"/passport", "", owner), 200)
		if car.Name != name || car.Spec != "F30" || car.Plate != "А001АА" ||
			passport.VIN != "WBA3B11000A123456" || len(passport.Items) != 1 || passport.Items[0].Value != "5W-30" {
			t.Fatalf("unexpected car or passport: %+v %+v", car, passport)
		}
	}
	check("BMW 320i")
	requireStatus(t, request(api, "PUT", path+"/onboarding", `{"name":"My car"}`, owner), 204)
	check("My car")
	var fingerprint string
	if err := garage.db.DB.QueryRow("SELECT onboarding_state FROM cars WHERE id = ?", id).Scan(&fingerprint); err != nil {
		t.Fatal(err)
	}
	const legacy = `{"skip":false,"name":"My car","odometerKm":null,"lastService":null,"calendar":null}`
	if fingerprint != fmt.Sprintf("%x", sha256.Sum256([]byte(legacy))) {
		t.Fatal("setup no longer recognizes retries from previous clients")
	}
}
