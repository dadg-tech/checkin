package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestLedgerCurrencyAndExchange(t *testing.T) {
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	const car = "/api/v1/cars/1"
	const expenses = car + "/expenses"
	requireStatus(t, request(api, "PUT", car+"/onboarding", `{"name":"Demo","currency":"USD"}`, cookie), 204)
	const foreign = `{"category":"other","amountKopecks":125,"ledgerCurrency":"USD","exchange":{"currency":"EUR","amountMinor":100,"rateMicros":1250000}}`
	requireStatus(t, request(api, "POST", expenses, `{"category":"other","amountKopecks":125}`, cookie), 400)
	created := response[domain.Expense](t, request(api, "POST", expenses, foreign, cookie, "Idempotency-Key", "fx-test"), 201)
	requireStatus(t, request(api, "POST", expenses, strings.Replace(foreign, "EUR", "GBP", 1), cookie, "Idempotency-Key", "fx-test"), 400)
	path := fmt.Sprintf("%s/%d", expenses, created.ID)
	requireStatus(t, request(api, "PATCH", path, `{"ledgerCurrency":"USD","comment":"updated"}`, cookie), 200)
	requireStatus(t, request(api, "PATCH", path, `{"ledgerCurrency":"USD","amountKopecks":126}`, cookie), 400)
	requireStatus(t, request(api, "PATCH", path, `{"ledgerCurrency":"EUR","exchange":null}`, cookie), 400)
	saved := response[domain.Expense](t, request(api, "GET", path, "", cookie), 200)
	want := domain.ExpenseExchange{Currency: "EUR", AmountMinor: 100, RateMicros: 1250000}
	if saved.Comment != "updated" || saved.LedgerCurrency != "USD" || saved.Amount != 125 || saved.Exchange == nil || *saved.Exchange != want {
		t.Fatalf("unexpected saved expense: %+v", saved)
	}
	requireStatus(t, request(api, "PATCH", path, `{"ledgerCurrency":"USD","amountKopecks":126,"exchange":null}`, cookie), 200)
	saved = response[domain.Expense](t, request(api, "GET", path, "", cookie), 200)
	if saved.Exchange != nil || saved.Amount != 126 || saved.LedgerCurrency != "USD" {
		t.Fatal("failed to replace foreign expense with base amount")
	}
}

func TestLedgerCannotRelabelLegacyExpenses(t *testing.T) {
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	cookie := devLogin(t, api)
	created := response[domain.Expense](t, request(api, "POST", "/api/v1/cars/1/expenses", `{"category":"other","amountKopecks":199}`, cookie), 201)
	if created.LedgerCurrency != "RUB" {
		t.Fatal("missing legacy RUB currency")
	}
	requireStatus(t, request(api, "PUT", "/api/v1/cars/1/onboarding", `{"name":"Demo","currency":"USD"}`, cookie), 400)
	requireStatus(t, request(api, "POST", "/api/v1/cars", `{"name":"Demo","currency":"BAD"}`, cookie), 400)
}

func TestAutomationFuelLedgerCurrency(t *testing.T) {
	garage := openGarage(t, t.TempDir(), devConfig(), "")
	api := garage.handler
	owner := devLogin(t, api)
	if err := garage.db.GrantWhitelist(t.Context(), ownerID); err != nil {
		t.Fatal(err)
	}
	car := response[struct{ Car domain.CarOption }](t, request(api, "POST", carsPath, `{"name":"New","currency":"EUR"}`, owner), 201).Car
	if car.Currency != "EUR" {
		t.Fatal("lost ledger on creation")
	}
	path := fmt.Sprintf("%s/%d", carsPath, car.ID)
	saved := response[domain.Car](t, request(api, "GET", path, "", owner), 200)
	if saved.Currency != "EUR" {
		t.Fatal("lost ledger on fetch")
	}
	token := response[issuedAutomationToken](t, request(api, "POST", path+"/automation-tokens", `{"scope":"fuel","name":"Automation"}`, owner), 201).Token
	for _, tc := range []struct {
		amount string
		status int
	}{
		{`"amountRub":"37.99"`, 400},
		{`"amountMinor":"3799"`, 400},
		{`"ledgerCurrency":"USD","amountMinor":"3799"`, 400},
		{`"ledgerCurrency":"EUR","amountMinor":"37.99"`, 400},
		{`"ledgerCurrency":"EUR","amountMinor":"3799","amountRub":"37.99"`, 400},
		{`"ledgerCurrency":"EUR","amountMinor":"3799"`, 201},
		{`"ledgerCurrency":"EUR","amountMinor":"3799"`, 200},
	} {
		body := `{` + tc.amount + `,"liters":"20","odometerKm":"45000","tank":"full"}`
		requireStatus(t, hookRequest(api, "POST", "/api/v1/hooks/fuel", body, token, "Idempotency-Key", "automation-foreign"), tc.status)
	}
}
