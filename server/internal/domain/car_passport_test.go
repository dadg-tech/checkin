package domain

import (
	"errors"
	"strings"
	"testing"
)

func validationField(err error) string {
	var invalid *ValidationError
	if errors.As(err, &invalid) {
		return invalid.Field
	}
	return ""
}

func TestNormalizeCarPassportDetails(t *testing.T) {
	t.Parallel()
	vin := " 1hgcm82650a000000 "
	engine := " B48B20 "
	number := " 12345679 "
	trim := " M Sport "
	color := " Синий "
	production := " 2020-02-30 "
	country := " Германия "
	patch := CarPassportDetailsChanges{
		VIN: &vin, Plate: new(" А123ВС77 "), Engine: &engine, EngineNumber: &number,
		Trim: &trim, Color: &color, ProductionDate: &production, Country: &country,
	}
	if err := NormalizeCarPassportDetails(&patch); validationField(err) != "productionDate" {
		t.Fatalf("invalid calendar date error = %v", err)
	}
	*patch.ProductionDate = " 2020-02-29 "
	if err := NormalizeCarPassportDetails(&patch); err != nil {
		t.Fatal(err)
	}
	if *patch.VIN != "1HGCM82650A000000" || *patch.Plate != "А123ВС77" || *patch.Engine != "B48B20" ||
		*patch.EngineNumber != "12345679" || *patch.Trim != "M Sport" || *patch.Color != "Синий" ||
		*patch.ProductionDate != "2020-02-29" || *patch.Country != "Германия" {
		t.Fatalf("unexpected normalized patch: %+v", patch)
	}
	empty := ""
	clearing := CarPassportDetailsChanges{VIN: &empty, Plate: &empty, Engine: &empty, EngineNumber: &empty, Trim: &empty, Color: &empty, ProductionDate: &empty, Country: &empty}
	if err := NormalizeCarPassportDetails(&clearing); err != nil || *clearing.VIN != "" || *clearing.Engine != "" {
		t.Fatalf("clear failed: %+v, %v", clearing, err)
	}
	if clearing.Empty() || !(CarPassportDetailsChanges{}).Empty() {
		t.Fatal("empty detection is wrong")
	}
	for _, tc := range []struct {
		name  string
		patch CarPassportDetailsChanges
		field string
	}{
		{"short vin", CarPassportDetailsChanges{VIN: new("123")}, "vin"},
		{"long plate", CarPassportDetailsChanges{Plate: new(strings.Repeat("1", 25))}, "plate"},
		{"long engine", CarPassportDetailsChanges{Engine: new(strings.Repeat("x", 81))}, "engine"},
		{"newline number", CarPassportDetailsChanges{EngineNumber: new("123\n456")}, "engineNumber"},
		{"long trim", CarPassportDetailsChanges{Trim: new(strings.Repeat("x", 121))}, "trim"},
		{"long color", CarPassportDetailsChanges{Color: new(strings.Repeat("x", 61))}, "color"},
		{"long country", CarPassportDetailsChanges{Country: new(strings.Repeat("x", 81))}, "country"},
		{"future production", CarPassportDetailsChanges{ProductionDate: new("2999-01-01")}, "productionDate"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := NormalizeCarPassportDetails(&tc.patch); validationField(err) != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestNormalizeCarOwnership(t *testing.T) {
	t.Parallel()
	price := Kopecks(250000050)
	km := int64(0)
	ownership := CarOwnership{
		PurchaseDate: " 2024-03-01 ", PurchasePriceKopecks: &price,
		InitialOdometerKm: &km, ReceivedDate: " 2024-03-02 ",
	}
	if err := NormalizeCarOwnership(&ownership); err != nil {
		t.Fatal(err)
	}
	if ownership.PurchaseDate != "2024-03-01" || ownership.ReceivedDate != "2024-03-02" || *ownership.InitialOdometerKm != 0 {
		t.Fatalf("ownership = %+v", ownership)
	}
	if err := NormalizeCarOwnership(&CarOwnership{}); err != nil {
		t.Fatal(err)
	}
	badPrice, highPrice := Kopecks(0), MaxPassportPriceKopecks+1
	negKm, highKm := int64(-1), MaxPassportInitialOdometer+1
	for _, tc := range []struct {
		name  string
		in    CarOwnership
		field string
	}{
		{"future purchase", CarOwnership{PurchaseDate: "2999-01-01"}, "purchaseDate"},
		{"invalid purchase", CarOwnership{PurchaseDate: "2024-02-30"}, "purchaseDate"},
		{"future received", CarOwnership{ReceivedDate: "2999-01-01"}, "receivedDate"},
		{"received before purchase", CarOwnership{PurchaseDate: "2024-03-02", ReceivedDate: "2024-03-01"}, "receivedDate"},
		{"zero price", CarOwnership{PurchasePriceKopecks: &badPrice}, "purchasePriceKopecks"},
		{"huge price", CarOwnership{PurchasePriceKopecks: &highPrice}, "purchasePriceKopecks"},
		{"negative odometer", CarOwnership{InitialOdometerKm: &negKm}, "initialOdometerKm"},
		{"huge odometer", CarOwnership{InitialOdometerKm: &highKm}, "initialOdometerKm"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := tc.in
			if err := NormalizeCarOwnership(&in); validationField(err) != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestInsurancePolicyValidationAndPatch(t *testing.T) {
	t.Parallel()
	premium := Kopecks(1200000)
	input := InsurancePolicyInput{
		Company: " АльфаСтрахование ", PolicyNumber: " ААА 001 ", Kind: InsuranceOSAGO,
		StartDate: "2025-01-01", EndDate: "2026-01-01", PremiumKopecks: &premium, Notes: " каско нет ",
	}
	if err := input.Normalize(); err != nil {
		t.Fatal(err)
	}
	if input.Company != "АльфаСтрахование" || input.PolicyNumber != "ААА 001" || input.Notes != "каско нет" ||
		input.Kind.LabelRU() != "ОСАГО" || InsuranceKASKO.LabelRU() != "КАСКО" || InsuranceOther.LabelRU() != "Другое" {
		t.Fatalf("unexpected normalized policy: %+v", input)
	}
	for _, kind := range []InsurancePolicyKind{InsuranceOSAGO, InsuranceKASKO, InsuranceOther} {
		valid := input
		valid.Kind = kind
		if err := valid.Normalize(); err != nil {
			t.Fatalf("kind %s rejected: %v", kind, err)
		}
	}
	zero, negative := Kopecks(0), Kopecks(-1)
	for _, tc := range []struct {
		name  string
		edit  func(*InsurancePolicyInput)
		field string
	}{
		{"empty company", func(in *InsurancePolicyInput) { in.Company = " " }, "company"},
		{"company newline", func(in *InsurancePolicyInput) { in.Company = "A\nB" }, "company"},
		{"long company", func(in *InsurancePolicyInput) { in.Company = strings.Repeat("x", 121) }, "company"},
		{"long number", func(in *InsurancePolicyInput) { in.PolicyNumber = strings.Repeat("x", 81) }, "policyNumber"},
		{"unknown kind", func(in *InsurancePolicyInput) { in.Kind = "green" }, "kind"},
		{"invalid start", func(in *InsurancePolicyInput) { in.StartDate = "2025-02-30" }, "startDate"},
		{"invalid end", func(in *InsurancePolicyInput) { in.EndDate = "2026-13-01" }, "endDate"},
		{"end before start", func(in *InsurancePolicyInput) { in.EndDate = "2024-12-31" }, "endDate"},
		{"zero premium", func(in *InsurancePolicyInput) { in.PremiumKopecks = &zero }, "premiumKopecks"},
		{"negative premium", func(in *InsurancePolicyInput) { in.PremiumKopecks = &negative }, "premiumKopecks"},
		{"long notes", func(in *InsurancePolicyInput) { in.Notes = strings.Repeat("я", 501) }, "notes"},
		{"control notes", func(in *InsurancePolicyInput) { in.Notes = "a\x00b" }, "notes"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			in := input
			tc.edit(&in)
			if err := in.Normalize(); validationField(err) != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
	current := input
	if err := (InsurancePolicyChanges{PremiumKopecks: new(Kopecks(100)), ClearPremium: true}).Apply(&current); validationField(err) != "premiumKopecks" {
		t.Fatalf("conflicting premium instructions = %v", err)
	}
	kind := InsuranceKASKO
	start, end, notes := "2026-01-01", "2027-01-01", " продлено "
	if err := (InsurancePolicyChanges{Kind: &kind, StartDate: &start, EndDate: &end, Notes: &notes, ClearPremium: true}).Apply(&current); err != nil {
		t.Fatal(err)
	}
	if current.Kind != InsuranceKASKO || current.StartDate != "2026-01-01" || current.EndDate != "2027-01-01" ||
		current.Notes != "продлено" || current.PremiumKopecks != nil || current.Company != "АльфаСтрахование" {
		t.Fatalf("patched policy = %+v", current)
	}
	badEnd := "2025-12-31"
	if err := (InsurancePolicyChanges{EndDate: &badEnd}).Apply(&current); validationField(err) != "endDate" {
		t.Fatalf("patch validation error = %v", err)
	}
}
