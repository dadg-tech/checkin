package store

import (
	"encoding/json"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestPartsMigrationPreservesInstallationsAndProtectsPlan(t *testing.T) {
	t.Parallel()
	db, provider := migrationDB(t, 52)
	car := migrationCar(t, db, 101)
	ctx := t.Context()
	logID := migrationValue[int64](t, db, `INSERT INTO service_logs (car_id, kind, title, done_date, created_at, updated_at)
		VALUES (?, 'repair', 'Замена', '2026-01-02', '', '') RETURNING id`, car.scope.CarID)
	id := newRecordUUID()
	migrationExec(t, db, `INSERT INTO installed_parts(car_id, id, service_log_id, zone, name, name_key, sku, purchase_url)
		VALUES (?, ?, ?, 'front', 'Рычаг', 'рычаг', 'Brand 001a', 'https://shop.example/001a')`, car.scope.CarID, id, logID)
	if _, err := provider.UpTo(ctx, 57); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	items, err := car.Parts(ctx)
	if err != nil || len(items) != 1 || items[0].ID != id || items[0].SKU != "Brand 001a" || items[0].Side != "" ||
		items[0].Axle != "" || items[0].Manufacturer != "" || items[0].PurchaseURL != "https://shop.example/001a" {
		t.Fatalf("legacy installation: %+v, %v", items, err)
	}
	input := items[0].PartInput
	if err := car.SavePart(ctx, newRecordUUID(), input); err == nil {
		t.Fatal("duplicate of a legacy position accepted")
	}
	refuseLoss := func() {
		t.Helper()
		if _, err := provider.DownTo(ctx, 56); err == nil || !strings.Contains(err.Error(), "preserve_part_positions_and_plan") {
			t.Fatalf("lossy downgrade: %v", err)
		}
	}
	otherID := newRecordUUID()
	input.Side = "right"
	if err := car.SavePart(ctx, otherID, input); err != nil {
		t.Fatal(err)
	}
	refuseLoss()
	if err := car.DeletePart(ctx, otherID); err != nil {
		t.Fatal(err)
	}
	migrationExec(t, db, `INSERT INTO part_candidates
		(car_id, id, zone, name, name_key, side, axle, manufacturer, sku, purchase_url, saved_at)
		VALUES (?, ?, 'front', 'Рычаг', 'рычаг', '', '', '', '001', '', '')`, car.scope.CarID, otherID)
	refuseLoss()
	if err := car.DeletePartCandidate(ctx, otherID); err != nil {
		t.Fatal(err)
	}
	if _, err := provider.DownTo(ctx, 56); err != nil {
		t.Fatal(err)
	}
	if sku := migrationValue[string](t, db, "SELECT sku FROM installed_parts WHERE car_id=? AND id=?", car.scope.CarID, id); sku != items[0].SKU {
		t.Fatalf("downgrade changed legacy SKU: %s", sku)
	}
	assertMigrationForeignKeys(t, db)
}

func TestPartsLegacyWorkOrderHashInput(t *testing.T) {
	t.Parallel()
	// CommitWorkOrder hashes the serialized input on first use and retry.
	want := `{"serviceLogId":0,"zone":"front","name":"Рычаг","sku":"Brand 001a","amountKopecks":null,"purchaseUrl":""}`
	raw, err := json.Marshal(PartInput{Zone: "front", Name: "Рычаг", SKU: "Brand 001a"})
	if err != nil || string(raw) != want {
		t.Fatalf("legacy part hash input changed: %s, %v", raw, err)
	}
}

func TestImportedPartCandidatesPreservePlanOptions(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 103)
	car := migrationCar(t, db, 301)
	const id = "12345678-1234-4321-8123-123456789abc"
	migrationExec(t, db, `INSERT INTO part_candidates
		(car_id, id, zone, name, name_key, side, axle, manufacturer, sku, purchase_url, saved_at)
		VALUES (?, ?, 'front', 'Рычаг', 'рычаг', '', '', '', '001', 'https://shop.example/old', 'original')`, car.scope.CarID, id)
	if _, err := provider.UpTo(ctx, 104); err != nil {
		t.Fatal(err)
	}
	legacy, err := car.PartsPlan(ctx)
	if err != nil || len(legacy) != 1 || legacy[0].Amount != nil || legacy[0].Tier != "" {
		t.Fatalf("legacy candidate: %+v, %v", legacy, err)
	}
	input := PartCandidateInput{
		Zone: "front", Name: "Рычаг", SKU: "001", Tier: "analog",
		Amount: new(domain.Kopecks(125000)), PurchaseURL: "https://shop.example/updated",
	}
	if err := car.SavePartCandidate(ctx, id, input); err != nil {
		t.Fatal(err)
	}
	imported := PartCandidateInput{Zone: input.Zone, Name: input.Name, SKU: input.SKU}
	if err := car.SavePartCandidate(ctx, "a2345678-1234-4321-8123-123456789abc", imported); err != nil {
		t.Fatal(err)
	}
	imported.PurchaseURL = "https://shop.example/old"
	if err := car.SaveImportedPartCandidate(ctx, id, imported); err != nil {
		t.Fatal(err)
	}
	imported.SKU = "002"
	if err := car.SaveImportedPartCandidate(ctx, id, imported); err != nil {
		t.Fatal(err)
	}
	items, err := car.PartsPlan(ctx)
	if err != nil || len(items) != 2 {
		t.Fatalf("parts plan: %+v, %v", items, err)
	}
	for _, item := range items {
		if item.ID == id && (item.Amount == nil || *item.Amount != *input.Amount || item.Tier != input.Tier || item.PurchaseURL != input.PurchaseURL || item.SavedAt != "original") {
			t.Fatalf("original candidate: %+v", item)
		}
		if item.ID != id && (item.SKU != "002" || item.Amount != nil || item.Tier != "") {
			t.Fatalf("imported candidate: %+v", item)
		}
	}
}
