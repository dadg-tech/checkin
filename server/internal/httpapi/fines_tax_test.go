package httpapi_test

import (
	"context"
	"fmt"
	"net/http"
	"testing"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/fines"
	"checkin/server/internal/httpapi"
)

type fineListResponse struct {
	Items []domain.Fine `json:"items"`
}

type payFineResponse struct {
	Fine    domain.Fine     `json:"fine"`
	Expense *domain.Expense `json:"expense"`
}

type taxProfileResponse struct {
	Profile *domain.TaxProfile `json:"profile"`
}

type finesSyncResponse struct {
	Provider string `json:"provider"`
	Enabled  bool   `json:"enabled"`
	Imported int    `json:"imported"`
}

type fakeFinesProvider struct {
	records []fines.ExternalFine
}

func (f fakeFinesProvider) Name() string  { return "test" }
func (f fakeFinesProvider) Enabled() bool { return true }
func (f fakeFinesProvider) Fetch(context.Context, fines.Query) ([]fines.ExternalFine, error) {
	return f.records, nil
}

func TestFinesHTTPCRUDPayAndIsolation(t *testing.T) {
	t.Parallel()
	fixture := openGarage(t, t.TempDir(), devConfig(), "")
	api := fixture.handler
	alice, bob := loginAs(t, api, 9301), loginAs(t, api, 9302)
	aliceCar := carPath(listCars(t, api, alice)[0].ID)
	bobCar := carPath(listCars(t, api, bob)[0].ID)
	requireStatus(t, request(api, "GET", aliceCar+"/fines", "", nil), http.StatusUnauthorized)
	now := time.Now()
	today := now.Format(time.DateOnly)
	until := now.AddDate(0, 0, 10).Format(time.DateOnly)
	issued := now.AddDate(0, 0, -5).Format(time.DateOnly)

	body := fmt.Sprintf(`{"kind":"fine","uin":" 77ABC ","amountKopecks":500000,"discountAmountKopecks":250000,"discountUntil":"%s","issuedOn":"%s","notes":"camera"}`, until, issued)
	fine := response[domain.Fine](t, request(api, "POST", aliceCar+"/fines", body, alice), http.StatusCreated)
	if fine.Status != domain.FineUnpaid || fine.UIN != "77ABC" || !fine.DiscountEligible ||
		fine.DiscountDaysLeft == nil || *fine.DiscountDaysLeft != 10 || fine.PayableKopecks != 250000 {
		t.Fatalf("created fine = %+v", fine)
	}
	listed := response[fineListResponse](t, request(api, "GET", aliceCar+"/fines", "", alice), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].ID != fine.ID {
		t.Fatalf("list = %+v", listed.Items)
	}
	bobList := response[fineListResponse](t, request(api, "GET", bobCar+"/fines", "", bob), http.StatusOK)
	if len(bobList.Items) != 0 {
		t.Fatalf("foreign list leaked fines: %+v", bobList.Items)
	}
	requireStatus(t, request(api, "GET", aliceCar+"/fines", "", bob), http.StatusNotFound)
	finePath := fmt.Sprintf("%s/fines/%d", aliceCar, fine.ID)
	requireErrorCode(t, request(api, "PATCH", fmt.Sprintf("%s/fines/%d", bobCar, fine.ID), `{"notes":"stolen"}`, bob), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "DELETE", fmt.Sprintf("%s/fines/%d", bobCar, fine.ID), "", bob), http.StatusNotFound, "not_found", "")
	requireErrorCode(t, request(api, "POST", fmt.Sprintf("%s/fines/%d/pay", bobCar, fine.ID), "", bob), http.StatusNotFound, "not_found", "")

	patched := response[domain.Fine](t, request(api, "PATCH", finePath, `{"notes":"updated"}`, alice), http.StatusOK)
	if patched.Notes != "updated" || patched.Status != domain.FineUnpaid || patched.AmountKopecks != 500000 {
		t.Fatalf("patched = %+v", patched)
	}
	requireErrorCode(t, request(api, "PATCH", finePath, `{"status":"paid"}`, alice), http.StatusBadRequest, "validation_error", "status")

	firstPay := response[payFineResponse](t, request(api, "POST", finePath+"/pay", "", alice), http.StatusOK)
	if firstPay.Expense == nil || firstPay.Fine.Status != domain.FinePaid || firstPay.Fine.PaidExpenseID == nil ||
		*firstPay.Fine.PaidExpenseID != firstPay.Expense.ID || firstPay.Expense.Amount != 250000 ||
		firstPay.Expense.Category != domain.Other || firstPay.Expense.Comment != "Штраф № 77ABC со скидкой" {
		t.Fatalf("first pay = %+v", firstPay)
	}
	secondPay := response[payFineResponse](t, request(api, "POST", finePath+"/pay", "", alice), http.StatusOK)
	if secondPay.Expense == nil || secondPay.Expense.ID != firstPay.Expense.ID || secondPay.Fine.PaidExpenseID == nil ||
		*secondPay.Fine.PaidExpenseID != firstPay.Expense.ID {
		t.Fatalf("second pay = %+v", secondPay)
	}
	carID := listCars(t, api, alice)[0].ID
	var expenseCount int
	if err := fixture.db.Database().QueryRowContext(t.Context(), "SELECT COUNT(*) FROM expenses WHERE car_id = ? AND category = 'other'", carID).Scan(&expenseCount); err != nil || expenseCount != 1 {
		t.Fatalf("linked expense count = %d, %v", expenseCount, err)
	}
	if _, err := fixture.db.Database().ExecContext(t.Context(), "DELETE FROM expenses WHERE id = ?", firstPay.Expense.ID); err != nil {
		t.Fatal(err)
	}
	afterDelete := response[payFineResponse](t, request(api, "POST", finePath+"/pay", "", alice), http.StatusOK)
	if afterDelete.Expense != nil || afterDelete.Fine.Status != domain.FinePaid || afterDelete.Fine.PaidExpenseID != nil {
		t.Fatalf("pay after expense deletion = %+v", afterDelete)
	}
	if err := fixture.db.Database().QueryRowContext(t.Context(), "SELECT COUNT(*) FROM expenses WHERE car_id = ? AND category = 'other'", carID).Scan(&expenseCount); err != nil || expenseCount != 0 {
		t.Fatalf("deleted expense recreated: count = %d, %v", expenseCount, err)
	}

	dismissedBody := fmt.Sprintf(`{"kind":"toll","amountKopecks":70000,"issuedOn":"%s"}`, today)
	dismissed := response[domain.Fine](t, request(api, "POST", aliceCar+"/fines", dismissedBody, alice), http.StatusCreated)
	dismissedPath := fmt.Sprintf("%s/fines/%d", aliceCar, dismissed.ID)
	requireStatus(t, request(api, "PATCH", dismissedPath, `{"status":"dismissed"}`, alice), http.StatusOK)
	requireErrorCode(t, request(api, "POST", dismissedPath+"/pay", "", alice), http.StatusBadRequest, "validation_error", "status")
	requireStatus(t, request(api, "DELETE", dismissedPath, "", alice), http.StatusNoContent)
	requireErrorCode(t, request(api, "DELETE", dismissedPath, "", alice), http.StatusNotFound, "not_found", "")
	for _, invalid := range []struct {
		body  string
		field string
	}{
		{`{"kind":"other","amountKopecks":100,"issuedOn":"2026-01-01"}`, "kind"},
		{`{"kind":"fine","amountKopecks":100,"discountAmountKopecks":50,"issuedOn":"2026-01-01"}`, "discountUntil"},
		{`{"kind":"fine","amountKopecks":0,"issuedOn":"2026-01-01"}`, "amountKopecks"},
	} {
		requireErrorCode(t, request(api, "POST", aliceCar+"/fines", invalid.body, alice), http.StatusBadRequest, "validation_error", invalid.field)
	}
}

func TestTaxProfileHTTPAndRegionIsolation(t *testing.T) {
	t.Parallel()
	api := openGarage(t, t.TempDir(), devConfig(), "").handler
	alice, bob := loginAs(t, api, 9311), loginAs(t, api, 9312)
	aliceCar := carPath(listCars(t, api, alice)[0].ID)
	bobCar := carPath(listCars(t, api, bob)[0].ID)
	absent := response[taxProfileResponse](t, request(api, "GET", aliceCar+"/tax-profile", "", alice), http.StatusOK)
	if absent.Profile != nil {
		t.Fatalf("initial profile = %+v", absent.Profile)
	}
	requireErrorCode(t, request(api, "PUT", aliceCar+"/tax-profile",
		`{"regionCode":"moscow","horsepower":29,"luxuryCoeff":1,"ownershipMonths":12,"kbmClass":3}`, alice),
		http.StatusBadRequest, "validation_error", "horsepower")
	requireErrorCode(t, request(api, "PUT", aliceCar+"/tax-profile",
		`{"regionCode":"moscow","horsepower":184,"luxuryCoeff":0.5,"ownershipMonths":12,"kbmClass":3}`, alice),
		http.StatusBadRequest, "validation_error", "luxuryCoeff")
	saved := response[taxProfileResponse](t, request(api, "PUT", aliceCar+"/tax-profile",
		`{"regionCode":"msk","horsepower":184,"luxuryCoeff":3,"ownershipMonths":6,"kbmClass":13}`, alice), http.StatusOK)
	if saved.Profile == nil || saved.Profile.RegionCode != "moscow" || saved.Profile.RegionLabel != "Москва" ||
		saved.Profile.EstimatedTaxKopecks != 1380000 || saved.Profile.MonthlyTaxKopecks != 115000 ||
		saved.Profile.KBMMultiplier != 0.46 || saved.Profile.UpdatedAt == "" {
		t.Fatalf("saved profile = %+v", saved.Profile)
	}
	loaded := response[taxProfileResponse](t, request(api, "GET", aliceCar+"/tax-profile", "", alice), http.StatusOK)
	if loaded.Profile == nil || loaded.Profile.EstimatedTaxKopecks != 1380000 || loaded.Profile.KBMClass != 13 {
		t.Fatalf("loaded profile = %+v", loaded.Profile)
	}
	bobAbsent := response[taxProfileResponse](t, request(api, "GET", bobCar+"/tax-profile", "", bob), http.StatusOK)
	if bobAbsent.Profile != nil {
		t.Fatalf("bob saw alice profile: %+v", bobAbsent.Profile)
	}
	defaults := response[taxProfileResponse](t, request(api, "PUT", bobCar+"/tax-profile",
		`{"regionCode":"kazan","horsepower":249,"ownershipMonths":12}`, bob), http.StatusOK)
	if defaults.Profile == nil || defaults.Profile.LuxuryCoeff != 1 || defaults.Profile.KBMClass != 3 ||
		defaults.Profile.KBMMultiplier != 1.17 || defaults.Profile.EstimatedTaxKopecks != 1867500 {
		t.Fatalf("defaulted profile = %+v", defaults.Profile)
	}
	aliceAgain := response[taxProfileResponse](t, request(api, "GET", aliceCar+"/tax-profile", "", alice), http.StatusOK)
	if aliceAgain.Profile == nil || aliceAgain.Profile.RegionCode != "moscow" {
		t.Fatalf("alice profile changed by bob: %+v", aliceAgain.Profile)
	}
	requireStatus(t, request(api, "GET", aliceCar+"/tax-profile", "", bob), http.StatusNotFound)
}

func TestFinesProviderOptInAndManualDefault(t *testing.T) {
	t.Parallel()
	now := time.Now()
	today := now.Format(time.DateOnly)
	fixture := openGarageWithConfig(t, devConfig(), httpapi.Config{
		DataDir: t.TempDir(),
		FineProvider: fakeFinesProvider{records: []fines.ExternalFine{{
			Kind: domain.FineKindToll, UIN: "EXT-1", AmountKopecks: 10000, IssuedOn: today,
		}}},
	})
	api := fixture.handler
	cookie := loginAs(t, api, 9321)
	car := carPath(listCars(t, api, cookie)[0].ID)
	first := response[finesSyncResponse](t, request(api, "POST", car+"/fines-import", "", cookie), http.StatusOK)
	if first.Provider != "test" || !first.Enabled || first.Imported != 1 {
		t.Fatalf("first sync = %+v", first)
	}
	second := response[finesSyncResponse](t, request(api, "POST", car+"/fines-import", "", cookie), http.StatusOK)
	if second.Imported != 0 {
		t.Fatalf("duplicate sync = %+v", second)
	}
	listed := response[fineListResponse](t, request(api, "GET", car+"/fines", "", cookie), http.StatusOK)
	if len(listed.Items) != 1 || listed.Items[0].UIN != "EXT-1" || listed.Items[0].Kind != domain.FineKindToll {
		t.Fatalf("imported fines = %+v", listed.Items)
	}

	manual := openGarage(t, t.TempDir(), devConfig(), "").handler
	manualCookie := loginAs(t, manual, 9322)
	manualCar := carPath(listCars(t, manual, manualCookie)[0].ID)
	sync := response[finesSyncResponse](t, request(manual, "POST", manualCar+"/fines-import", "", manualCookie), http.StatusOK)
	if sync.Provider != "manual" || sync.Enabled || sync.Imported != 0 {
		t.Fatalf("manual sync = %+v", sync)
	}
}
