package store

import (
	"errors"
	"testing"

	"checkin/server/internal/domain"
)

func TestMultibrandPartsMigrationUpDown(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db, provider := migrationDB(t, 134)
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	tableExists := func(name string) bool {
		t.Helper()
		var count int
		return db.DB.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+name).Scan(&count) == nil
	}
	for _, table := range []string{"part_price_quotes", "part_cross_refs"} {
		if tableExists(table) {
			t.Fatalf("%s exists before migration 135", table)
		}
	}
	car := migrationCar(t, db, 99501)
	if _, err := provider.UpTo(ctx, 135); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	for _, table := range []string{"part_price_quotes", "part_cross_refs"} {
		if !tableExists(table) {
			t.Fatalf("%s missing after migration 135", table)
		}
	}
	quote, err := db.ForCar(car.scope).CreatePartQuote(ctx, domain.PartQuoteInput{
		OEMNumber: "34116850568", Brand: "BMW", PartNumber: "34116850568", Kind: domain.PartQuoteOEM,
		Seller: "Дилер", PriceKopecks: 1250000, URL: "https://shop.example/oem", QuotedOn: "2026-12-20",
	})
	if err != nil || quote.ID == 0 || quote.Currency != "RUB" {
		t.Fatalf("quote after up = %+v, %v", quote, err)
	}
	ref, err := db.ForCar(car.scope).CreatePartCrossRef(ctx, domain.PartCrossRefInput{
		OEMNumber: "34116850568", AnalogBrand: "Brembo", AnalogNumber: "P 06 039", Note: "аналог",
	})
	if err != nil || ref.ID == 0 {
		t.Fatalf("cross ref after up = %+v, %v", ref, err)
	}
	if _, err := provider.DownTo(ctx, 134); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	for _, table := range []string{"part_price_quotes", "part_cross_refs"} {
		if tableExists(table) {
			t.Fatalf("%s survived down migration", table)
		}
	}
	if _, err := provider.UpTo(ctx, 135); err != nil {
		t.Fatal(err)
	}
	assertMigrationForeignKeys(t, db)
	// Cascade cleanup under the new foreign keys.
	migrationExec(t, db, `INSERT INTO part_price_quotes (car_id, oem_number, brand, part_number, kind, seller, price_kopecks, currency, url, quoted_on, created_at)
		VALUES (?, 'ABC', '', 'PN', 'oem', '', 100, 'RUB', '', '2026-12-21', '')`, car.scope.CarID)
	migrationExec(t, db, `INSERT INTO part_cross_refs (car_id, oem_number, analog_brand, analog_number, note, created_at)
		VALUES (?, 'ABC', 'Brand', 'AN', '', '')`, car.scope.CarID)
	migrationExec(t, db, "DELETE FROM cars WHERE id = ?", car.scope.CarID)
	if left := migrationValue[int](t, db, "SELECT COUNT(*) FROM part_price_quotes"); left != 0 {
		t.Fatalf("quotes left after car delete = %d", left)
	}
	if left := migrationValue[int](t, db, "SELECT COUNT(*) FROM part_cross_refs"); left != 0 {
		t.Fatalf("cross refs left after car delete = %d", left)
	}
}

func TestPartsCompareStoreCrudCurrencyAndIsolation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	db := openStoreForCarTest(t)
	first := provisionTestCar(t, db, 99601)
	second := provisionTestCar(t, db, 99602)
	ownerCtx := WithActor(ctx, first.scope.UserID)
	if err := first.SavePartCandidate(ownerCtx, "12345678-1234-4321-8123-123456789abc", PartCandidateInput{
		Zone: "brakes", Name: "Колодки", SKU: "34116850568", Manufacturer: "BMW",
	}); err != nil {
		t.Fatal(err)
	}
	planID := "12345678-1234-4321-8123-123456789abc"
	oem, err := first.CreatePartQuote(ownerCtx, domain.PartQuoteInput{
		PartPlanID: &planID, OEMNumber: "34116850568", Brand: "BMW", PartNumber: "34116850568",
		Kind: domain.PartQuoteOEM, Seller: "Дилер", PriceKopecks: 900000, QuotedOn: "2026-12-20",
	})
	if err != nil || oem.ID == 0 || oem.PartPlanID == nil || *oem.PartPlanID != planID || oem.Currency != "RUB" {
		t.Fatalf("oem quote = %+v, %v", oem, err)
	}
	aftermarket, err := first.CreatePartQuote(ownerCtx, domain.PartQuoteInput{
		OEMNumber: " 34116850568 ", Brand: "Brembo", PartNumber: "P 06 039",
		Kind: domain.PartQuoteAftermarket, Seller: "Exist", PriceKopecks: 600000, QuotedOn: "2026-12-21",
	})
	if err != nil || aftermarket.OEMNumber != "34116850568" || aftermarket.Currency != "RUB" {
		t.Fatalf("aftermarket quote = %+v, %v", aftermarket, err)
	}
	var validation *domain.ValidationError
	_, err = first.CreatePartQuote(ownerCtx, domain.PartQuoteInput{
		OEMNumber: "34116850568", PartNumber: "X", Kind: domain.PartQuoteOEM, PriceKopecks: 100, Currency: "USD",
	})
	if !errors.As(err, &validation) || validation.Field != "currency" {
		t.Fatalf("mismatched currency error = %v", err)
	}
	invalidPlan := "99999999-1234-4321-8123-123456789abc"
	_, err = first.CreatePartQuote(ownerCtx, domain.PartQuoteInput{
		PartPlanID: &invalidPlan, OEMNumber: "34116850568", PartNumber: "X",
		Kind: domain.PartQuoteOEM, PriceKopecks: 100,
	})
	if !errors.As(err, &validation) || validation.Field != "partPlanId" {
		t.Fatalf("bad plan error = %v", err)
	}
	quotes, err := first.PartQuotes(ctx)
	if err != nil || len(quotes) != 2 || quotes[0].ID != aftermarket.ID {
		t.Fatalf("quotes = %+v, %v", quotes, err)
	}
	if other, err := second.PartQuotes(ctx); err != nil || other == nil || len(other) != 0 {
		t.Fatalf("second car quotes = %+v, %v", other, err)
	}
	comparison, err := first.ComparePartQuotes(ctx, " 34116850568 ")
	if err != nil || comparison.Currency != "RUB" || comparison.BestOEM == nil || comparison.BestOEM.ID != oem.ID ||
		comparison.BestAftermarket == nil || comparison.BestAftermarket.ID != aftermarket.ID ||
		comparison.SavingsMinor == nil || *comparison.SavingsMinor != 300000 {
		t.Fatalf("comparison = %+v, %v", comparison, err)
	}
	if err := second.DeletePartQuote(WithActor(ctx, second.scope.UserID), oem.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("foreign quote delete = %v", err)
	}
	editorScope := first.scope
	editorScope.Role, editorScope.ActorID = string(domain.RoleEditor), second.scope.UserID
	editor := db.ForCar(editorScope)
	editorCtx := WithActor(ctx, editorScope.ActorID)
	if _, err := editor.CreatePartQuote(editorCtx, domain.PartQuoteInput{
		OEMNumber: "X", PartNumber: "Y", Kind: domain.PartQuoteOEM, PriceKopecks: 100, QuotedOn: "2026-12-21",
	}); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor create quote = %v", err)
	}
	if err := editor.DeletePartQuote(editorCtx, oem.ID); !errors.Is(err, ErrCarForbidden) {
		t.Fatalf("editor delete quote = %v", err)
	}
	if list, err := editor.PartQuotes(ctx); err != nil || len(list) != 2 {
		t.Fatalf("editor read quotes = %+v, %v", list, err)
	}

	ref, err := first.CreatePartCrossRef(ownerCtx, domain.PartCrossRefInput{
		OEMNumber: "34116850568", AnalogBrand: "Brembo", AnalogNumber: "P 06 039", Note: "аналог",
	})
	if err != nil || ref.ID == 0 || ref.AnalogNumber != "P 06 039" {
		t.Fatalf("cross ref = %+v, %v", ref, err)
	}
	_, err = first.CreatePartCrossRef(ownerCtx, domain.PartCrossRefInput{
		OEMNumber: "34116850568", AnalogBrand: "Brembo", AnalogNumber: "P 06 039",
	})
	if !errors.As(err, &validation) || validation.Field != "analogNumber" {
		t.Fatalf("duplicate cross ref error = %v", err)
	}
	if _, err := second.CreatePartCrossRef(WithActor(ctx, second.scope.UserID), domain.PartCrossRefInput{
		OEMNumber: "34116850568", AnalogBrand: "Brembo", AnalogNumber: "P 06 039",
	}); err != nil {
		t.Fatalf("same cross ref on another car = %v", err)
	}
	refs, err := first.PartCrossRefs(ctx)
	if err != nil || len(refs) != 1 || refs[0].ID != ref.ID {
		t.Fatalf("cross refs = %+v, %v", refs, err)
	}
	if err := second.DeletePartCrossRef(WithActor(ctx, second.scope.UserID), ref.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("cross-car cross ref delete = %v", err)
	}
	if err := first.DeletePartCrossRef(ownerCtx, ref.ID); err != nil {
		t.Fatalf("delete cross ref: %v", err)
	}
	if err := first.DeletePartQuote(ownerCtx, oem.ID); err != nil {
		t.Fatalf("delete quote: %v", err)
	}
	if quotes, err = first.PartQuotes(ctx); err != nil || len(quotes) != 1 {
		t.Fatalf("quotes after delete = %+v, %v", quotes, err)
	}
}
