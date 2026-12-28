package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestFamilyBudgetSettlementAndFuelOnlyRoleHTTP(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	base := openGarage(t, t.TempDir(), devConfig(), "")
	api := base.handler
	ownerCookie := loginAs(t, api, 6010)
	editorCookie := loginAs(t, api, 6011)
	fuelCookie := loginAs(t, api, 6012)
	ownerCars := listCars(t, api, ownerCookie)
	if len(ownerCars) != 1 {
		t.Fatalf("owner cars = %+v", ownerCars)
	}
	carID := ownerCars[0].ID
	car := carPath(carID)
	ownerUser := memberID(t, base.db, 6010)
	editorUser := memberID(t, base.db, 6011)
	fuelUser := memberID(t, base.db, 6012)

	grant := func(telegramID int64, key, role string) {
		t.Helper()
		invite, _, err := base.db.CreateFamilyInviteRole(ctx, ownerUser, carID, key, role)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := base.db.AdmitGarageMember(ctx, telegramID, "", inviteCode(t, invite)); err != nil {
			t.Fatal(err)
		}
	}
	grant(6011, "family:editor", "editor")
	grant(6012, "family:fuel", "fuel_only")

	var fuelCarInfo domain.CarOption
	for _, item := range listCars(t, api, fuelCookie) {
		if item.ID == carID {
			fuelCarInfo = item
		}
	}
	if fuelCarInfo.AccessRole != domain.RoleFuelOnly || !fuelCarInfo.WritesAllowed {
		t.Fatalf("fuel_only car = %+v", fuelCarInfo)
	}

	defaultBudget := response[domain.FamilyBudget](t, request(api, "GET", car+"/family/budget", "", fuelCookie), http.StatusOK)
	if defaultBudget.SplitMode != domain.FamilySplitEqual || defaultBudget.MonthlyLimitMinor != 0 || defaultBudget.Currency == "" {
		t.Fatalf("default budget = %+v", defaultBudget)
	}
	requireErrorCode(t, request(api, "PUT", car+"/family/budget", `{"monthlyLimitMinor":100000,"splitMode":"equal"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PUT", car+"/family/budget", `{"monthlyLimitMinor":100000,"splitMode":"equal"}`, editorCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PUT", car+"/family/budget", `{"monthlyLimitMinor":100000,"splitMode":"custom","customShares":{"1":5000}}`, ownerCookie), http.StatusBadRequest, "validation_error", "customShares")

	shares := fmt.Sprintf(`{"%d":6000,"%d":4000,"%d":0}`, ownerUser, editorUser, fuelUser)
	budgetBody := fmt.Sprintf(`{"monthlyLimitMinor":100000,"splitMode":"custom","customShares":%s}`, shares)
	budget := response[domain.FamilyBudget](t, request(api, "PUT", car+"/family/budget", budgetBody, ownerCookie), http.StatusOK)
	if budget.CustomShares[ownerUser] != 6000 || budget.CustomShares[editorUser] != 4000 || budget.UpdatedAt == "" {
		t.Fatalf("saved budget = %+v", budget)
	}
	fetched := response[domain.FamilyBudget](t, request(api, "GET", car+"/family/budget", "", editorCookie), http.StatusOK)
	if fetched.MonthlyLimitMinor != 100000 || fetched.SplitMode != domain.FamilySplitCustom || fetched.CustomShares[ownerUser] != 6000 {
		t.Fatalf("fetched budget = %+v", fetched)
	}

	ownerWash := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":10000,"date":"2026-12-01"}`, ownerCookie, "Idempotency-Key", "owner-wash"), http.StatusCreated)
	ownerFuel := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"fuel","amountKopecks":12000,"date":"2026-12-01"}`, ownerCookie, "Idempotency-Key", "owner-fuel"), http.StatusCreated)
	fuelExpense := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"fuel","amountKopecks":6000,"date":"2026-12-02","odometerKm":15000}`, fuelCookie, "Idempotency-Key", "fuel-expense"), http.StatusCreated)
	if fuelExpense.CreatedBy == nil || fuelExpense.CreatedBy.ID != fuelUser {
		t.Fatalf("fuel expense author = %+v", fuelExpense.CreatedBy)
	}
	requireErrorCode(t, request(api, "POST", car+"/expenses", `{"category":"wash","amountKopecks":1000,"date":"2026-12-02"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "POST", car+"/odometer", `{"odometerKm":16000,"recordedDate":"2026-12-03"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "POST", car+"/maintenance", `{"kind":"service","title":"Масло"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "PATCH", car, `{"name":"Нельзя"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireStatus(t, request(api, "PATCH", car+"/expenses/"+fmt.Sprint(fuelExpense.ID), `{"comment":"своя"}`, fuelCookie), http.StatusOK)
	requireErrorCode(t, request(api, "PATCH", car+"/expenses/"+fmt.Sprint(ownerFuel.ID), `{"comment":"чужая"}`, fuelCookie), http.StatusForbidden, "forbidden", "")
	requireErrorCode(t, request(api, "DELETE", car+"/expenses/"+fmt.Sprint(ownerWash.ID), "", fuelCookie), http.StatusForbidden, "forbidden", "")
	requireStatus(t, request(api, "PATCH", car+"/expenses/"+fmt.Sprint(ownerWash.ID), `{"comment":"чужой"}`, fuelCookie), http.StatusForbidden)
	requireStatus(t, request(api, "GET", car, "", fuelCookie), http.StatusOK)

	// Editor can still write non-fuel records.
	requireStatus(t, request(api, "POST", car+"/expenses", `{"category":"service","amountKopecks":4000,"date":"2026-12-03"}`, editorCookie, "Idempotency-Key", "editor-service"), http.StatusCreated)
	// A fuel-only member can delete their own fuel expense; keep another for settlement.
	extraFuel := response[domain.Expense](t, request(api, "POST", car+"/expenses", `{"category":"fuel","amountKopecks":500,"date":"2026-12-04"}`, fuelCookie, "Idempotency-Key", "fuel-extra"), http.StatusCreated)
	requireStatus(t, request(api, "DELETE", car+"/expenses/"+fmt.Sprint(extraFuel.ID), "", fuelCookie), http.StatusNoContent)

	settlement := response[domain.FamilySettlement](t, request(api, "GET", car+"/family/settlement?from=2026-12-01&to=2026-12-31", "", fuelCookie), http.StatusOK)
	if settlement.TotalKopecks != 32000 || settlement.SplitMode != domain.FamilySplitCustom || len(settlement.Drivers) != 3 {
		t.Fatalf("settlement = %+v", settlement)
	}
	byActor := map[domain.UserID]domain.DriverSettlement{}
	for _, driver := range settlement.Drivers {
		byActor[driver.ActorID] = driver
	}
	if byActor[ownerUser].PaidKopecks != 22000 || byActor[ownerUser].ShareKopecks != 19200 || byActor[ownerUser].NetKopecks != 2800 {
		t.Fatalf("owner settlement = %+v", byActor[ownerUser])
	}
	if byActor[editorUser].PaidKopecks != 4000 || byActor[editorUser].ShareKopecks != 12800 || byActor[editorUser].NetKopecks != -8800 {
		t.Fatalf("editor settlement = %+v", byActor[editorUser])
	}
	if byActor[fuelUser].PaidKopecks != 6000 || byActor[fuelUser].ShareKopecks != 0 || byActor[fuelUser].NetKopecks != 6000 {
		t.Fatalf("fuel settlement = %+v", byActor[fuelUser])
	}
	if len(settlement.Transfers) != 2 ||
		settlement.Transfers[0] != (domain.SettlementTransfer{FromActorID: editorUser, ToActorID: ownerUser, AmountKopecks: 2800}) ||
		settlement.Transfers[1] != (domain.SettlementTransfer{FromActorID: editorUser, ToActorID: fuelUser, AmountKopecks: 6000}) {
		t.Fatalf("transfers = %+v", settlement.Transfers)
	}
	requireErrorCode(t, request(api, "GET", car+"/family/settlement?from=2026-12-31&to=2026-12-01", "", ownerCookie), http.StatusBadRequest, "validation_error", "from")
	requireStatus(t, request(api, "GET", car+"/family/settlement?from=2026-12-01&to=2026-12-31", "", editorCookie), http.StatusOK)
}
