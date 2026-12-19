package httpapi_test

import (
	"fmt"
	"net/http"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestCarPassportStructuredREST(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	path := "/api/v1/cars/1/passport"

	empty := response[domain.CarPassport](t, request(api, "GET", path, "", cookie), http.StatusOK)
	if empty.VIN != "" || empty.Plate != "" || empty.Engine != "" || empty.InsurancePolicies == nil ||
		len(empty.InsurancePolicies) != 0 || empty.Items == nil || len(empty.Items) != 0 {
		t.Fatalf("empty passport = %+v", empty)
	}
	body := `{
		"vin":" wba3b11000a123456 ",
		"items":[{"key":"Масло","value":"5W-30"}],
		"profile":{"name":"BMW 320Li","spec":"G28 · 2022"},
		"plate":" А123ВС77 ",
		"engine":" B48B20 ",
		"engineNumber":" 12345679 ",
		"trim":" M Sport ",
		"color":" Синий ",
		"productionDate":"2020-02-29",
		"country":" Германия ",
		"ownership":{
			"purchaseDate":"2024-03-01",
			"purchasePriceKopecks":250000000,
			"initialOdometerKm":12345,
			"receivedDate":"2024-03-02"
		}
	}`
	saved := response[domain.CarPassport](t, request(api, "PUT", path, body, cookie), http.StatusOK)
	if saved.VIN != "WBA3B11000A123456" || saved.Plate != "А123ВС77" || saved.Engine != "B48B20" ||
		saved.EngineNumber != "12345679" || saved.Trim != "M Sport" || saved.Color != "Синий" ||
		saved.ProductionDate != "2020-02-29" || saved.Country != "Германия" ||
		saved.Ownership.PurchaseDate != "2024-03-01" || saved.Ownership.PurchasePriceKopecks == nil ||
		*saved.Ownership.PurchasePriceKopecks != 250000000 || saved.Ownership.InitialOdometerKm == nil ||
		*saved.Ownership.InitialOdometerKm != 12345 || saved.Ownership.ReceivedDate != "2024-03-02" ||
		len(saved.Items) != 1 || saved.Items[0].Value != "5W-30" {
		t.Fatalf("saved passport = %+v", saved)
	}
	carJSON := request(api, "GET", "/api/v1/cars/1", "", cookie).Body.String()
	for _, secret := range []string{"WBA3B11000A123456", "B48B20", "12345679", "Синий", "Германия", "250000000"} {
		if strings.Contains(carJSON, secret) {
			t.Fatalf("car response leaked %q: %s", secret, carJSON)
		}
	}
	legacy := response[domain.CarPassport](t, request(api, "PUT", path,
		`{"vin":"WBA3B11000A123456","items":[{"key":"Фильтр","value":"A-42"}]}`, cookie), http.StatusOK)
	if legacy.Engine != "B48B20" || legacy.Color != "Синий" || legacy.Ownership.PurchaseDate != "2024-03-01" ||
		legacy.Ownership.PurchasePriceKopecks == nil || *legacy.Ownership.PurchasePriceKopecks != 250000000 ||
		len(legacy.Items) != 1 || legacy.Items[0].Key != "Фильтр" {
		t.Fatalf("legacy PUT wiped structured data: %+v", legacy)
	}
	ownership := response[domain.CarOwnership](t, request(api, "PUT", path+"/ownership",
		`{"purchaseDate":"2024-04-01","purchasePriceKopecks":null,"initialOdometerKm":0,"receivedDate":"2024-04-02"}`, cookie), http.StatusOK)
	if ownership.PurchaseDate != "2024-04-01" || ownership.PurchasePriceKopecks != nil ||
		ownership.InitialOdometerKm == nil || *ownership.InitialOdometerKm != 0 || ownership.ReceivedDate != "2024-04-02" {
		t.Fatalf("ownership = %+v", ownership)
	}
	for _, tc := range []struct{ body, field string }{
		{`{"purchaseDate":"2999-01-01"}`, "purchaseDate"},
		{`{"purchaseDate":"2024-03-02","receivedDate":"2024-03-01"}`, "receivedDate"},
		{`{"purchasePriceKopecks":0}`, "purchasePriceKopecks"},
		{`{"initialOdometerKm":10000000}`, "initialOdometerKm"},
	} {
		got := response[errorEnvelope](t, request(api, "PUT", path+"/ownership", tc.body, cookie), http.StatusBadRequest).Error
		if got.Code != "validation_error" || got.Field != tc.field {
			t.Fatalf("ownership error for %s = %+v", tc.body, got)
		}
	}
	for _, tc := range []struct{ body, field string }{
		{`{"vin":"short","items":[]}`, ""},
		{`{"vin":"WBA3B11000A123456","items":[],"plate":"` + strings.Repeat("1", 25) + `"}`, "plate"},
		{`{"vin":"WBA3B11000A123456","items":[],"engine":"a\nb"}`, "engine"},
		{`{"vin":"WBA3B11000A123456","items":[],"engineNumber":"` + strings.Repeat("x", 81) + `"}`, "engineNumber"},
		{`{"vin":"WBA3B11000A123456","items":[],"productionDate":"2999-01-01"}`, "productionDate"},
		{`{"vin":"WBA3B11000A123456","items":[],"ownership":{"purchaseDate":"2999-01-01"}}`, "ownership.purchaseDate"},
		{`{"vin":"WBA3B11000A123456","items":[],"ownership":{"purchasePriceKopecks":0}}`, "ownership.purchasePriceKopecks"},
	} {
		if tc.field == "" {
			requireStatus(t, request(api, "PUT", path, tc.body, cookie), http.StatusBadRequest)
			continue
		}
		got := response[errorEnvelope](t, request(api, "PUT", path, tc.body, cookie), http.StatusBadRequest).Error
		if got.Field != tc.field {
			t.Fatalf("passport error for %s = %+v, want field %s", tc.body, got, tc.field)
		}
	}
	cleared := response[domain.CarPassport](t, request(api, "PUT", path,
		`{"vin":"WBA3B11000A123456","items":[],"engine":"","color":"","ownership":{"purchaseDate":"","receivedDate":""}}`, cookie), http.StatusOK)
	if cleared.Engine != "" || cleared.Color != "" || cleared.Plate != "А123ВС77" ||
		cleared.Ownership.PurchaseDate != "" || cleared.Ownership.InitialOdometerKm != nil || cleared.Ownership.ReceivedDate != "" {
		t.Fatalf("cleared passport = %+v", cleared)
	}
}

func TestInsurancePoliciesREST(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	path := "/api/v1/cars/1/insurance-policies"
	empty := response[struct {
		Items []domain.InsurancePolicy `json:"items"`
	}](t, request(api, "GET", path, "", cookie), http.StatusOK)
	if empty.Items == nil || len(empty.Items) != 0 {
		t.Fatalf("empty policies = %+v", empty)
	}
	created := response[domain.InsurancePolicy](t, request(api, "POST", path,
		`{"company":" АльфаСтрахование ","policyNumber":" ААА 001 ","kind":"osago","startDate":"2025-01-01","endDate":"2026-01-01","premiumKopecks":1200000,"notes":" Основной "}`, cookie), http.StatusCreated)
	if created.ID <= 0 || created.Company != "АльфаСтрахование" || created.PolicyNumber != "ААА 001" ||
		created.Kind != domain.InsuranceOSAGO || created.PremiumKopecks == nil || *created.PremiumKopecks != 1200000 ||
		created.Notes != "Основной" || created.CreatedAt == "" || created.UpdatedAt == "" {
		t.Fatalf("created policy = %+v", created)
	}
	second := response[domain.InsurancePolicy](t, request(api, "POST", path,
		`{"company":"Компания","policyNumber":"002","kind":"kasko","startDate":"2024-01-01","endDate":"2025-01-01","premiumKopecks":null}`, cookie), http.StatusCreated)
	if second.PremiumKopecks != nil {
		t.Fatalf("null premium = %+v", second)
	}
	listed := response[struct {
		Items []domain.InsurancePolicy `json:"items"`
	}](t, request(api, "GET", path, "", cookie), http.StatusOK)
	if len(listed.Items) != 2 || listed.Items[0].ID != created.ID || listed.Items[1].ID != second.ID {
		t.Fatalf("listed policies = %+v", listed)
	}
	updated := response[domain.InsurancePolicy](t, request(api, "PUT", fmt.Sprintf("%s/%d", path, created.ID),
		`{"company":"Новая","policyNumber":"001-Б","kind":"other","startDate":"2025-02-01","endDate":"2026-02-01","premiumKopecks":null,"notes":""}`, cookie), http.StatusOK)
	if updated.ID != created.ID || updated.Company != "Новая" || updated.Kind != domain.InsuranceOther ||
		updated.PremiumKopecks != nil || updated.CreatedAt != created.CreatedAt || updated.UpdatedAt == "" {
		t.Fatalf("updated policy = %+v", updated)
	}
	passport := response[domain.CarPassport](t, request(api, "GET", "/api/v1/cars/1/passport", "", cookie), http.StatusOK)
	if len(passport.InsurancePolicies) != 2 || passport.InsurancePolicies[0].Company != "Новая" {
		t.Fatalf("passport policies = %+v", passport.InsurancePolicies)
	}
	if w := request(api, "PUT", fmt.Sprintf("%s/%d", path, 9999),
		`{"company":"X","policyNumber":"1","kind":"osago","startDate":"2025-01-01","endDate":"2026-01-01"}`, cookie); w.Code != http.StatusNotFound {
		t.Fatalf("missing policy status = %d body=%s", w.Code, w.Body.String())
	}
	for _, tc := range []struct{ body, field string }{
		{`{"company":"","policyNumber":"1","kind":"osago","startDate":"2025-01-01","endDate":"2026-01-01"}`, "company"},
		{`{"company":"X","policyNumber":"1","kind":"bad","startDate":"2025-01-01","endDate":"2026-01-01"}`, "kind"},
		{`{"company":"X","policyNumber":"1","kind":"osago","startDate":"2025-01-01","endDate":"2024-12-31"}`, "endDate"},
		{`{"company":"X","policyNumber":"1","kind":"osago","startDate":"2025-01-01","endDate":"2026-01-01","premiumKopecks":0}`, "premiumKopecks"},
	} {
		got := response[errorEnvelope](t, request(api, "POST", path, tc.body, cookie), http.StatusBadRequest).Error
		if got.Code != "validation_error" || got.Field != tc.field {
			t.Fatalf("policy error for %s = %+v", tc.body, got)
		}
	}
	other := loginAs(t, api, 202)
	requireStatus(t, request(api, "GET", path, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "PUT", fmt.Sprintf("%s/%d", path, created.ID), `{"company":"X"}`, other), http.StatusNotFound)
	noSession := openGarage(t, t.TempDir(), devConfig(), "").handler
	requireStatus(t, request(noSession, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(noSession, "POST", path, `{}`, nil), http.StatusUnauthorized)
}
