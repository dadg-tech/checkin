package store

import (
	"errors"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestPassportStructuredLifecycle(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)

	const vin = "WBA3B11000A123456"
	if err := car.SaveCarPassport(ctx, domain.CarPassport{
		VIN: vin, Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}},
	}); err != nil {
		t.Fatal(err)
	}
	price := domain.Kopecks(2_500_000_00)
	initial := int64(12_345)
	patch := domain.CarPassportDetailsChanges{
		VIN: new(" wba3b11000a123456 "), Plate: new(" А123ВС77 "),
		Engine: new(" B48B20 "), EngineNumber: new(" 12345679 "),
		Trim: new(" M Sport "), Color: new(" Синий "),
		ProductionDate: new(" 2020-02-29 "), Country: new(" Германия "),
	}
	ownership := domain.CarOwnership{
		PurchaseDate: "2024-03-01", PurchasePriceKopecks: &price,
		InitialOdometerKm: &initial, ReceivedDate: "2024-03-02",
	}
	profileSpec := "G28 · 2022"
	if err := car.SaveCarPassportDocument(ctx, domain.CarPassport{
		VIN: vin, Items: []domain.CarPassportItem{{Key: "Масло", Value: "5W-30"}},
	}, patch, &ownership, &domain.CarProfileInput{Name: "BMW 320Li", Spec: &profileSpec}); err != nil {
		t.Fatal(err)
	}
	saved, err := car.CarPassport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if saved.VIN != vin || saved.Plate != "А123ВС77" || saved.Engine != "B48B20" || saved.EngineNumber != "12345679" ||
		saved.Trim != "M Sport" || saved.Color != "Синий" || saved.ProductionDate != "2020-02-29" || saved.Country != "Германия" ||
		saved.Ownership.PurchaseDate != "2024-03-01" || saved.Ownership.PurchasePriceKopecks == nil || *saved.Ownership.PurchasePriceKopecks != price ||
		saved.Ownership.InitialOdometerKm == nil || *saved.Ownership.InitialOdometerKm != initial ||
		saved.Ownership.ReceivedDate != "2024-03-02" || saved.InsurancePolicies == nil || len(saved.InsurancePolicies) != 0 ||
		len(saved.Items) != 1 || saved.Items[0].Value != "5W-30" {
		t.Fatalf("saved passport = %+v", saved)
	}
	info, err := car.Car(ctx)
	if err != nil || info.Name != "BMW 320Li" || info.Spec != profileSpec || info.Plate != "А123ВС77" {
		t.Fatalf("car profile = %+v, err = %v", info, err)
	}
	if err := car.SaveCarPassport(ctx, domain.CarPassport{
		VIN: vin, Items: []domain.CarPassportItem{{Key: "Фильтр", Value: "A-42"}},
	}); err != nil {
		t.Fatal(err)
	}
	kept, err := car.CarPassport(ctx)
	if err != nil || kept.Engine != "B48B20" || kept.Ownership.PurchaseDate != "2024-03-01" ||
		len(kept.Items) != 1 || kept.Items[0].Key != "Фильтр" {
		t.Fatalf("legacy save wiped structured fields: %+v, %v", kept, err)
	}
	otherPassport, err := other.CarPassport(ctx)
	if err != nil || otherPassport.VIN != "" || otherPassport.Engine != "" || len(otherPassport.InsurancePolicies) != 0 {
		t.Fatalf("other car leaked passport data: %+v, %v", otherPassport, err)
	}
	if err := car.SaveOwnershipDetails(ctx, domain.CarOwnership{PurchaseDate: "2024-04-01", ReceivedDate: "2024-04-02"}); err != nil {
		t.Fatal(err)
	}
	cleared, err := car.CarPassport(ctx)
	if err != nil || cleared.Ownership.PurchaseDate != "2024-04-01" || cleared.Ownership.PurchasePriceKopecks != nil ||
		cleared.Ownership.InitialOdometerKm != nil || cleared.Engine != "B48B20" {
		t.Fatalf("ownership replace = %+v, %v", cleared, err)
	}
	if err := car.SaveCarPassportDocument(ctx, domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{{Key: "Новое", Value: "1"}}},
		domain.CarPassportDetailsChanges{}, nil, nil); err != nil {
		t.Fatal(err)
	}
	if err := car.SaveCarPassportDocument(ctx, domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{}}, domain.CarPassportDetailsChanges{
		Plate: new(""), Engine: new(""), EngineNumber: new(""), Trim: new(""), Color: new(""), ProductionDate: new(""), Country: new(""),
	}, nil, nil); err != nil {
		t.Fatal(err)
	}
	empty, err := car.CarPassport(ctx)
	if err != nil || empty.Plate != "" || empty.Engine != "" || empty.Color != "" || empty.ProductionDate != "" {
		t.Fatalf("clear structured fields = %+v, %v", empty, err)
	}
	before, _ := car.CarPassport(ctx)
	if err := car.SaveCarPassportDocument(ctx, domain.CarPassport{VIN: vin, Items: []domain.CarPassportItem{{Key: "New", Value: "2"}}},
		domain.CarPassportDetailsChanges{Engine: new(" B58 ")}, &domain.CarOwnership{PurchaseDate: "2999-01-01"}, nil); err == nil {
		t.Fatal("accepted future ownership date")
	}
	if err := car.SaveOwnershipDetails(ctx, domain.CarOwnership{ReceivedDate: "2024-03-01", PurchaseDate: "2024-03-02"}); err == nil {
		t.Fatal("accepted received date before purchase")
	}
	after, _ := car.CarPassport(ctx)
	if len(after.Items) != len(before.Items) || after.Engine != before.Engine ||
		after.Ownership.PurchaseDate != before.Ownership.PurchaseDate || after.Color != before.Color {
		t.Fatalf("failed write changed passport: before=%+v after=%+v", before, after)
	}
	editor := db.ForCar(domain.CarScope{UserID: car.scope.UserID, CarID: car.scope.CarID, ActorID: other.scope.UserID, Role: string(domain.RoleEditor)})
	if _, _, err := editor.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{Engine: new("B58")}, "editor"); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor passport edit error = %v", err)
	}
	if _, _, err := editor.MCPAddInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Страховая", PolicyNumber: "001", Kind: domain.InsuranceOSAGO, StartDate: "2025-01-01", EndDate: "2026-01-01",
	}, "editor-policy"); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor insurance create error = %v", err)
	}
	if err := db.ArchiveCar(ctx, car.scope.UserID, car.scope.CarID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := car.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{Engine: new("B58")}, "archived"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("archived passport edit error = %v", err)
	}
}

func TestMCPPassportReceipts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)

	patch := domain.CarPassportDetailsChanges{Engine: new(" B48B20 "), Color: new(" Синий "), ProductionDate: new("2020-02-29")}
	id, created, err := car.MCPUpdateCarPassport(ctx, patch, "mcp:update_car_passport:1")
	if err != nil || !created || id != int64(car.scope.CarID) {
		t.Fatalf("update passport = %d, %v, %v", id, created, err)
	}
	id, created, err = car.MCPUpdateCarPassport(ctx, patch, "mcp:update_car_passport:1")
	if err != nil || created || id != int64(car.scope.CarID) {
		t.Fatalf("replay passport = %d, %v, %v", id, created, err)
	}
	if _, _, err := car.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{Engine: new("B58")}, "mcp:update_car_passport:1"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("conflicting passport replay error = %v", err)
	}
	if _, _, err := car.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{}, "mcp:update_car_passport:empty"); err == nil {
		t.Fatal("accepted empty passport patch")
	}
	if _, _, err := car.MCPUpdateCarPassport(ctx, domain.CarPassportDetailsChanges{Engine: new("B58")}, "mcp:update_car_passport:other"); err != nil {
		t.Fatal("owner update failed")
	}
	otherID, created, err := other.MCPUpdateCarPassport(ctx, patch, "mcp:update_car_passport:other-car")
	if err != nil || !created || otherID != int64(other.scope.CarID) {
		t.Fatalf("other car update = %d, %v, %v", otherID, created, err)
	}
	first, _ := car.CarPassport(ctx)
	second, _ := other.CarPassport(ctx)
	if first.Engine != "B58" || second.Engine != "B48B20" {
		t.Fatalf("scope leak: first=%+v second=%+v", first, second)
	}
	price := domain.Kopecks(1234500)
	km := int64(0)
	ownership := domain.CarOwnership{PurchaseDate: "2024-01-01", PurchasePriceKopecks: &price, InitialOdometerKm: &km, ReceivedDate: "2024-01-02"}
	ownID, created, err := car.MCPSetOwnershipDetails(ctx, ownership, "mcp:set_ownership_details:1")
	if err != nil || !created || ownID != int64(car.scope.CarID) {
		t.Fatalf("set ownership = %d, %v, %v", ownID, created, err)
	}
	ownID, created, err = car.MCPSetOwnershipDetails(ctx, ownership, "mcp:set_ownership_details:1")
	if err != nil || created || ownID != int64(car.scope.CarID) {
		t.Fatalf("replay ownership = %d, %v, %v", ownID, created, err)
	}
	changed := domain.CarOwnership{PurchaseDate: "2024-02-01"}
	if _, _, err := car.MCPSetOwnershipDetails(ctx, changed, "mcp:set_ownership_details:1"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("conflicting ownership replay error = %v", err)
	}
	if _, _, err := car.MCPSetOwnershipDetails(ctx, changed, "mcp:set_ownership_details:2"); err != nil {
		t.Fatal(err)
	}
	got, _ := car.CarPassport(ctx)
	if got.Ownership.PurchaseDate != "2024-02-01" || got.Ownership.PurchasePriceKopecks != nil || got.Engine != "B58" {
		t.Fatalf("ownership after replace = %+v", got)
	}
	if _, _, err := car.MCPSetOwnershipDetails(ctx, domain.CarOwnership{PurchaseDate: "2999-01-01"}, "mcp:set_ownership_details:bad"); err == nil {
		t.Fatal("accepted future ownership date")
	}
	if _, _, err := car.MCPSetOwnershipDetails(ctx, domain.CarOwnership{PurchaseDate: "2999-01-01"}, "mcp:set_ownership_details:bad"); err == nil {
		t.Fatal("failed ownership replay succeeded")
	}
}

func TestInsurancePolicyLifecycleAndMCPReceipts(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	car := provisionTestCar(t, db, 101)
	other := provisionTestCar(t, db, 202)
	premium := domain.Kopecks(1_200_000)

	policy, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: " АльфаСтрахование ", PolicyNumber: " ААА 001 ", Kind: domain.InsuranceOSAGO,
		StartDate: "2025-01-01", EndDate: "2026-01-01", PremiumKopecks: &premium, Notes: " Основной полис ",
	})
	if err != nil || policy.ID <= 0 || policy.Company != "АльфаСтрахование" || policy.PolicyNumber != "ААА 001" ||
		policy.PremiumKopecks == nil || *policy.PremiumKopecks != premium || policy.CreatedAt == "" || policy.UpdatedAt == "" {
		t.Fatalf("created policy = %+v, err = %v", policy, err)
	}
	listed, err := car.InsurancePolicies(ctx)
	if err != nil || len(listed) != 1 || listed[0].ID != policy.ID {
		t.Fatalf("listed policies = %+v, err = %v", listed, err)
	}
	second, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Компания", PolicyNumber: "002", Kind: domain.InsuranceKASKO,
		StartDate: "2024-01-01", EndDate: "2025-01-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	otherPolicy, err := other.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "Чужая", PolicyNumber: "999", Kind: domain.InsuranceOther,
		StartDate: "2024-01-01", EndDate: "2025-01-01",
	})
	if err != nil {
		t.Fatal(err)
	}
	listed, err = car.InsurancePolicies(ctx)
	if err != nil || len(listed) != 2 || listed[0].ID != policy.ID || listed[1].ID != second.ID {
		t.Fatalf("policy order = %+v, err = %v", listed, err)
	}
	otherList, err := other.InsurancePolicies(ctx)
	if err != nil || len(otherList) != 1 || otherList[0].ID != otherPolicy.ID {
		t.Fatalf("other car policies = %+v, err = %v", otherList, err)
	}
	updated, err := car.UpdateInsurancePolicy(ctx, second.ID, domain.InsurancePolicyInput{
		Company: "Новая", PolicyNumber: "002-Б", Kind: domain.InsuranceOther,
		StartDate: "2024-02-01", EndDate: "2025-02-01",
	})
	if err != nil || updated.ID != second.ID || updated.Company != "Новая" || updated.CreatedAt != second.CreatedAt {
		t.Fatalf("updated policy = %+v, err = %v", updated, err)
	}
	if _, err := other.UpdateInsurancePolicy(ctx, second.ID, updated.InsurancePolicyInput); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign update error = %v", err)
	}
	if _, err := car.UpdateInsurancePolicy(ctx, 9999, updated.InsurancePolicyInput); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing update error = %v", err)
	}
	if _, err := car.CreateInsurancePolicy(ctx, domain.InsurancePolicyInput{
		Company: "X", PolicyNumber: "1", Kind: "bad", StartDate: "2024-01-01", EndDate: "2024-02-01",
	}); err == nil {
		t.Fatal("accepted invalid policy kind")
	}

	addInput := domain.InsurancePolicyInput{
		Company: "Ингосстрах", PolicyNumber: "XXX 777", Kind: domain.InsuranceOSAGO,
		StartDate: "2026-02-01", EndDate: "2027-02-01", PremiumKopecks: &premium,
	}
	policyID, created, err := car.MCPAddInsurancePolicy(ctx, addInput, "mcp:add_insurance_policy:1")
	if err != nil || !created || policyID <= 0 {
		t.Fatalf("add policy = %d, %v, %v", policyID, created, err)
	}
	replayID, created, err := car.MCPAddInsurancePolicy(ctx, addInput, "mcp:add_insurance_policy:1")
	if err != nil || created || replayID != policyID {
		t.Fatalf("add policy replay = %d, %v, %v", replayID, created, err)
	}
	conflict := addInput
	conflict.Company = "Другая"
	if _, _, err := car.MCPAddInsurancePolicy(ctx, conflict, "mcp:add_insurance_policy:1"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("add policy conflict error = %v", err)
	}
	otherID, created, err := other.MCPAddInsurancePolicy(ctx, addInput, "mcp:add_insurance_policy:1")
	if err != nil || !created || otherID == policyID {
		t.Fatalf("other car add policy = %d, %v, %v", otherID, created, err)
	}
	kind := domain.InsuranceKASKO
	end := "2027-06-01"
	notes := ""
	patch := domain.InsurancePolicyChanges{Kind: &kind, EndDate: &end, ClearPremium: true, Notes: &notes}
	updID, created, err := car.MCPUpdateInsurancePolicy(ctx, policyID, patch, "mcp:update_insurance_policy:1")
	if err != nil || !created || updID != policyID {
		t.Fatalf("update policy = %d, %v, %v", updID, created, err)
	}
	updID, created, err = car.MCPUpdateInsurancePolicy(ctx, policyID, patch, "mcp:update_insurance_policy:1")
	if err != nil || created || updID != policyID {
		t.Fatalf("update policy replay = %d, %v, %v", updID, created, err)
	}
	if _, _, err := car.MCPUpdateInsurancePolicy(ctx, policyID, domain.InsurancePolicyChanges{Company: new("Другая")}, "mcp:update_insurance_policy:1"); !errors.Is(err, ErrIdempotencyConflict) {
		t.Fatalf("update policy conflict error = %v", err)
	}
	all, err := car.CarPassport(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var found *domain.InsurancePolicy
	for i := range all.InsurancePolicies {
		if all.InsurancePolicies[i].ID == policyID {
			found = &all.InsurancePolicies[i]
		}
	}
	if found == nil || found.Company != "Ингосстрах" || found.Kind != domain.InsuranceKASKO ||
		found.EndDate != "2027-06-01" || found.PremiumKopecks != nil || found.Notes != "" || found.StartDate != "2026-02-01" {
		t.Fatalf("patched policy = %+v", found)
	}
	if _, _, err := other.MCPUpdateInsurancePolicy(ctx, policyID, patch, "mcp:update_insurance_policy:foreign"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign policy update error = %v", err)
	}
	if _, _, err := car.MCPUpdateInsurancePolicy(ctx, 9999, patch, "mcp:update_insurance_policy:missing"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("missing policy update error = %v", err)
	}
	if _, _, err := car.MCPUpdateInsurancePolicy(ctx, policyID, domain.InsurancePolicyChanges{}, "mcp:update_insurance_policy:empty"); err == nil {
		t.Fatal("accepted empty insurance patch")
	}
	if _, _, err := car.MCPUpdateInsurancePolicy(ctx, policyID, domain.InsurancePolicyChanges{EndDate: new("2020-01-01")}, "mcp:update_insurance_policy:invalid"); err == nil {
		t.Fatal("accepted end date before start date")
	}
	if _, _, err := car.MCPAddInsurancePolicy(ctx, addInput, "mcp:add_insurance_policy:bad"); err != nil {
		t.Fatal(err)
	}
	bad := addInput
	bad.Company = ""
	if _, _, err := car.MCPAddInsurancePolicy(ctx, bad, "mcp:add_insurance_policy:bad-company"); err == nil {
		t.Fatal("accepted empty company")
	}
	still, _ := car.CarPassport(ctx)
	found = nil
	for i := range still.InsurancePolicies {
		if still.InsurancePolicies[i].ID == policyID {
			found = &still.InsurancePolicies[i]
		}
	}
	if found == nil || found.EndDate != "2027-06-01" || found.Company != "Ингосстрах" {
		t.Fatalf("failed patch changed policy: %+v", found)
	}
	long := strings.Repeat("x", 501)
	if _, _, err := car.MCPUpdateInsurancePolicy(ctx, policyID, domain.InsurancePolicyChanges{Notes: &long}, "mcp:update_insurance_policy:long"); err == nil {
		t.Fatal("accepted long notes")
	}
}
