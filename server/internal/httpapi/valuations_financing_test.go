package httpapi_test

import (
	"fmt"
	"net/http"
	"testing"

	"checkin/server/internal/domain"
)

func TestValuationsHTTPCrudSummaryAndIsolation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 111), loginAs(t, api, 222)
	carID := listCars(t, api, owner)[0].ID
	otherCarID := listCars(t, api, other)[0].ID
	path := carPath(carID) + "/valuations"
	otherPath := carPath(otherCarID) + "/valuations"

	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "POST", path, `{"valuedOn":"2026-01-01","amountKopecks":1000}`, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", path, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "GET", carPath(999999)+"/valuations", "", owner), http.StatusNotFound)

	requireStatus(t, request(api, "PUT", carPath(carID)+"/passport/ownership",
		`{"purchaseDate":"2024-01-01","purchasePriceKopecks":300000000,"initialOdometerKm":50000,"receivedDate":""}`, owner), http.StatusOK)
	requireStatus(t, request(api, "POST", carPath(carID)+"/odometer", `{"odometerKm":90000,"recordedDate":"2026-01-05"}`, owner), http.StatusCreated)
	requireStatus(t, request(api, "POST", carPath(carID)+"/expenses", `{"category":"service","amountKopecks":150000,"date":"2025-06-01"}`, owner), http.StatusCreated)

	initial := response[domain.ValuationsResponse](t, request(api, "GET", path, "", owner), http.StatusOK)
	if initial.Items == nil || len(initial.Items) != 0 || initial.Summary.OperatingCostsKopecks != 150_000 ||
		initial.Summary.TcoWithoutDepreciationKopecks != 150_000 || initial.Summary.DepreciationKopecks != nil ||
		initial.Summary.OwnedDistanceKm != 40_000 {
		t.Fatalf("initial valuations = %+v", initial)
	}

	for _, body := range []string{
		`{"valuedOn":"2026-01-01","amountKopecks":0}`,
		`{"valuedOn":"2026-02-30","amountKopecks":1000}`,
		`{"valuedOn":"2999-01-01","amountKopecks":1000}`,
		`{"valuedOn":"2026-01-01","amountKopecks":1000,"source":"dealer"}`,
		`{"valuedOn":"2026-01-01","amountKopecks":1000,"note":"a\nb"}`,
		`{"valuedOn":"2026-01-01","amountKopecks":1000,"unknown":true}`,
	} {
		requireStatus(t, request(api, "POST", path, body, owner), http.StatusBadRequest)
	}
	requireErrorCode(t, request(api, "POST", path, `{"valuedOn":"2999-01-01","amountKopecks":1000}`, owner),
		http.StatusBadRequest, "validation_error", "valuedOn")

	older := response[domain.CarValuation](t, request(api, "POST", path,
		`{"valuedOn":"2025-01-01","amountKopecks":260000000,"source":"market"}`, owner), http.StatusCreated)
	newer := response[domain.CarValuation](t, request(api, "POST", path,
		`{"valuedOn":"2026-01-01","amountKopecks":240000000,"note":"  оценка  "}`, owner), http.StatusCreated)
	if older.ID == 0 || newer.ID == 0 || newer.Source != domain.ValuationManual || newer.Note != "оценка" || newer.CreatedAt == "" {
		t.Fatalf("created valuations = %+v, %+v", older, newer)
	}

	foreignValuation := response[domain.CarValuation](t, request(api, "POST", otherPath,
		`{"valuedOn":"2026-02-01","amountKopecks":999000}`, other), http.StatusCreated)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, foreignValuation.ID), "", owner), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", otherPath, newer.ID), "", other), http.StatusNotFound)
	requireErrorCode(t, request(api, "DELETE", path+"/not-a-number", "", owner), http.StatusNotFound, "not_found", "")

	list := response[domain.ValuationsResponse](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(list.Items) != 2 || list.Items[0].ID != newer.ID || list.Items[1].ID != older.ID {
		t.Fatalf("valuation list = %+v", list.Items)
	}
	summary := list.Summary
	if summary.PurchasePriceKopecks == nil || *summary.PurchasePriceKopecks != 300_000_000 ||
		summary.LatestValuationKopecks == nil || *summary.LatestValuationKopecks != 240_000_000 ||
		summary.LatestValuedOn == nil || *summary.LatestValuedOn != "2026-01-01" ||
		summary.DepreciationKopecks == nil || *summary.DepreciationKopecks != 60_000_000 ||
		summary.AnnualizedDepreciationKopecks == nil || *summary.AnnualizedDepreciationKopecks != 29_958_960 ||
		summary.DepreciationPerKmKopecks == nil || *summary.DepreciationPerKmKopecks != 1500 ||
		summary.TcoWithDepreciationKopecks == nil || *summary.TcoWithDepreciationKopecks != 60_150_000 ||
		summary.TcoPerKmWithoutDepreciationKopecks == nil || *summary.TcoPerKmWithoutDepreciationKopecks != 4 ||
		summary.TcoPerKmWithDepreciationKopecks == nil || *summary.TcoPerKmWithDepreciationKopecks != 1504 {
		t.Fatalf("valuation summary = %+v", summary)
	}
	if got := request(api, "GET", path, "", owner).Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}
	otherState := response[domain.ValuationsResponse](t, request(api, "GET", otherPath, "", other), http.StatusOK)
	if len(otherState.Items) != 1 || otherState.Items[0].ID != foreignValuation.ID || otherState.Summary.OperatingCostsKopecks != 0 {
		t.Fatalf("other car valuations = %+v", otherState)
	}

	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, newer.ID), "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, newer.ID), "", owner), http.StatusNotFound)
	afterDelete := response[domain.ValuationsResponse](t, request(api, "GET", path, "", owner), http.StatusOK)
	if len(afterDelete.Items) != 1 || afterDelete.Items[0].ID != older.ID ||
		afterDelete.Summary.LatestValuedOn == nil || *afterDelete.Summary.LatestValuedOn != "2025-01-01" {
		t.Fatalf("after delete = %+v", afterDelete)
	}
	requireStatus(t, request(api, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "POST", path, `{"valuedOn":"2026-01-02","amountKopecks":1000}`, owner), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", fmt.Sprintf("%s/%d", path, older.ID), "", owner), http.StatusNotFound)
}

func TestFinancingHTTPScheduleAndEarlyPayoffSimulation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	owner, other := loginAs(t, api, 111), loginAs(t, api, 222)
	carID := listCars(t, api, owner)[0].ID
	otherCarID := listCars(t, api, other)[0].ID
	path := carPath(carID) + "/financing"
	otherPath := carPath(otherCarID) + "/financing"

	requireStatus(t, request(api, "GET", path, "", nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "PUT", path, `{}`, nil), http.StatusUnauthorized)
	requireStatus(t, request(api, "GET", path, "", other), http.StatusNotFound)
	requireStatus(t, request(api, "POST", path+"/simulate", `{}`, other), http.StatusNotFound)

	empty := response[domain.FinancingResponse](t, request(api, "GET", path, "", owner), http.StatusOK)
	if empty.Financing != nil || empty.Schedule != nil {
		t.Fatalf("initial financing = %+v", empty)
	}
	requireErrorCode(t, request(api, "POST", path+"/simulate", `{"lumpSumKopecks":1000}`, owner),
		http.StatusNotFound, "not_found", "")

	body := `{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity"}`
	saved := response[domain.FinancingResponse](t, request(api, "PUT", path, body, owner), http.StatusOK)
	if saved.Financing == nil || saved.Schedule == nil || saved.Financing.ExtraPayments == nil ||
		saved.Schedule.MonthlyPaymentKopecks != 88849 || saved.Schedule.TotalInterestKopecks != 66186 ||
		saved.Schedule.TotalPaidKopecks != 1066186 || saved.Schedule.PayoffMonths != 12 ||
		len(saved.Schedule.Entries) != 12 || saved.Schedule.PayoffDate != "2026-12-01" {
		t.Fatalf("saved annuity = %+v", saved)
	}
	if got := request(api, "GET", path, "", owner).Header().Get("Cache-Control"); got != "private, no-store" {
		t.Fatalf("Cache-Control = %q", got)
	}

	for _, bad := range []string{
		`{"kind":"credit","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity"}`,
		`{"kind":"loan","principalKopecks":0,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity"}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":10001,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity"}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":0,"startDate":"2026-01-01","scheduleType":"annuity"}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2999-01-01","scheduleType":"annuity"}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"balloon"}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity","extraPayments":[{"month":13,"amountKopecks":1000,"recurring":false}]}`,
		`{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity","extraPayments":[{"month":1,"amountKopecks":0,"recurring":false}]}`,
	} {
		requireStatus(t, request(api, "PUT", path, bad, owner), http.StatusBadRequest)
	}

	lump := response[domain.EarlyPayoffSimulation](t, request(api, "POST", path+"/simulate",
		`{"lumpSumKopecks":300000,"lumpSumMonth":1}`, owner), http.StatusOK)
	if lump.Baseline.TotalInterestKopecks != 66186 || lump.Simulated.TotalInterestKopecks != 36086 ||
		lump.InterestSavedKopecks != 30100 || lump.TotalPaidSavedKopecks != 30100 ||
		lump.MonthsReduced != 3 || lump.Simulated.PayoffMonths != 9 ||
		lump.Simulated.Entries[0].ExtraKopecks != 300000 {
		t.Fatalf("lump sum simulation = %+v", lump)
	}
	recurring := response[domain.EarlyPayoffSimulation](t, request(api, "POST", path+"/simulate",
		`{"recurringExtraKopecks":20000}`, owner), http.StatusOK)
	if recurring.Simulated.TotalInterestKopecks != 54312 || recurring.InterestSavedKopecks != 11874 ||
		recurring.MonthsReduced != 2 || recurring.Simulated.PayoffMonths != 10 {
		t.Fatalf("recurring simulation = %+v", recurring)
	}
	for _, bad := range []string{
		`{"lumpSumKopecks":-1}`,
		`{"lumpSumKopecks":1000,"lumpSumMonth":13}`,
		`{"recurringExtraKopecks":1000,"recurringStartMonth":0}`,
		`{"recurringExtraKopecks":1000,"recurringStartMonth":13}`,
		`{"lumpSumKopecks":1000,"unknown":true}`,
	} {
		expectStatus := http.StatusBadRequest
		if bad == `{"recurringExtraKopecks":1000,"recurringStartMonth":0}` {
			expectStatus = http.StatusOK
		}
		requireStatus(t, request(api, "POST", path+"/simulate", bad, owner), expectStatus)
	}

	withExtras := `{"kind":"loan","principalKopecks":1000000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"annuity","extraPayments":[{"month":2,"amountKopecks":50000,"recurring":true}]}`
	updated := response[domain.FinancingResponse](t, request(api, "PUT", path, withExtras, owner), http.StatusOK)
	if updated.Financing == nil || len(updated.Financing.ExtraPayments) != 1 ||
		updated.Schedule == nil || updated.Schedule.PayoffMonths >= 12 ||
		updated.Schedule.TotalInterestKopecks >= 66186 || updated.Schedule.Entries[0].ExtraKopecks != 0 ||
		updated.Schedule.Entries[1].ExtraKopecks != 50000 {
		t.Fatalf("schedule with extras = %+v", updated)
	}

	otherBody := `{"kind":"lease","principalKopecks":1200000,"annualRateBps":1200,"termMonths":12,"startDate":"2026-01-01","scheduleType":"differentiated"}`
	otherSaved := response[domain.FinancingResponse](t, request(api, "PUT", otherPath, otherBody, other), http.StatusOK)
	if otherSaved.Schedule == nil || otherSaved.Schedule.TotalInterestKopecks != 78000 ||
		otherSaved.Schedule.FirstPaymentKopecks != 112000 || otherSaved.Schedule.LastPaymentKopecks != 101000 {
		t.Fatalf("differentiated financing = %+v", otherSaved)
	}

	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNoContent)
	if after := response[domain.FinancingResponse](t, request(api, "GET", path, "", owner), http.StatusOK); after.Financing != nil || after.Schedule != nil {
		t.Fatalf("financing after delete = %+v", after)
	}
	stillOther := response[domain.FinancingResponse](t, request(api, "GET", otherPath, "", other), http.StatusOK)
	if stillOther.Financing == nil || stillOther.Schedule == nil || stillOther.Financing.Kind != domain.FinancingLease {
		t.Fatalf("other car financing after delete = %+v", stillOther)
	}
	requireStatus(t, request(api, "POST", carPath(carID)+"/archive", "", owner), http.StatusNoContent)
	requireStatus(t, request(api, "PUT", path, body, owner), http.StatusNotFound)
	requireStatus(t, request(api, "DELETE", path, "", owner), http.StatusNotFound)
}
