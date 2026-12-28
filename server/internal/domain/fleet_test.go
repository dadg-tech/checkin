package domain

import (
	"bytes"
	"encoding/csv"
	"math/big"
	"strings"
	"testing"
)

func TestBuildFleetOverviewComplianceAndCurrencySeparation(t *testing.T) {
	t.Parallel()
	overview := BuildFleetOverview(FleetOverviewInput{
		AsOf:    "2026-12-20",
		Profile: FleetProfile{BaseCurrency: "RUB"},
		Cars: []FleetCarSnapshot{
			{
				ID: 1, Name: "BMW", Currency: "RUB", AccessRole: RoleOwner,
				OdometerKm: 50000, DistanceKm: 1000,
				Maintenance: []MaintenanceItem{
					{ID: 1, Kind: MaintenanceService, Title: "Oil", DueDate: new("2026-12-10"), RemindDaysBefore: 14},
					{ID: 2, Kind: MaintenanceService, Title: "Brakes", DueDate: new("2026-12-30"), DueOdometerKm: new(int64(52000)), RemindDaysBefore: 14},
					{ID: 3, Kind: MaintenanceDocument, Title: "STS", DueDate: new("2026-12-01"), RemindDaysBefore: 14},
					{ID: 4, Kind: MaintenanceDocument, Title: "License", DueDate: new("2026-12-28"), RemindDaysBefore: 14},
				},
				Insurance: []InsurancePolicy{
					{ID: 10, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Alpha", EndDate: "2026-12-01"}},
					{ID: 11, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Old", EndDate: "2025-01-01"}},
					{ID: 12, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceKASKO, Company: "Beta", EndDate: "2027-01-05"}},
				},
				Expenses: []FleetExpenseAmount{
					{Category: Fuel, Amount: 100000},
					{Category: Other, Amount: -20000},
				},
			},
			{
				ID: 2, Name: "Tesla", Currency: "USD", AccessRole: RoleEditor,
				DistanceKm: 500,
				Expenses: []FleetExpenseAmount{
					{Category: Service, Amount: 50000},
				},
			},
		},
	})

	if overview.FleetModeEligible || overview.ActiveCarCount != 2 {
		t.Fatalf("eligibility = %v active = %d", overview.FleetModeEligible, overview.ActiveCarCount)
	}
	if len(overview.Matrix) != 2 {
		t.Fatalf("matrix len = %d", len(overview.Matrix))
	}
	row := overview.Matrix[0]
	if row.Overall != FleetComplianceOverdue ||
		row.Maintenance.Status != FleetComplianceOverdue || row.Maintenance.Overdue != 1 || row.Maintenance.DueSoon != 1 ||
		row.Documents.Status != FleetComplianceOverdue || row.Documents.Overdue != 1 || row.Documents.DueSoon != 1 ||
		row.Insurance.Status != FleetComplianceOverdue || row.Insurance.Overdue != 1 || row.Insurance.DueSoon != 1 || row.Insurance.OK != 0 {
		t.Fatalf("compliance row = %+v", row)
	}
	if len(row.Maintenance.Items) != 2 || len(row.Documents.Items) != 2 || len(row.Insurance.Items) != 2 {
		t.Fatalf("compliance items = %+v", row)
	}
	if item := row.Maintenance.Items[1]; item.Status != FleetComplianceDueSoon || item.DaysRemaining == nil || *item.DaysRemaining != 10 ||
		item.KmRemaining == nil || *item.KmRemaining != 2000 {
		t.Fatalf("evaluated due-soon remaining = %+v", item)
	}
	if item := row.Documents.Items[0]; item.Status != FleetComplianceOverdue || item.DaysRemaining == nil || *item.DaysRemaining != -19 {
		t.Fatalf("evaluated overdue document remaining = %+v", item)
	}
	if overview.Matrix[1].Overall != FleetComplianceOK || overview.Matrix[1].Currency != "USD" {
		t.Fatalf("second row = %+v", overview.Matrix[1])
	}

	if len(overview.Currencies) != 2 {
		t.Fatalf("currencies = %+v", overview.Currencies)
	}
	rub, usd := overview.Currencies[0], overview.Currencies[1]
	if rub.Currency != "RUB" || usd.Currency != "USD" {
		t.Fatalf("currency ordering = %s, %s", rub.Currency, usd.Currency)
	}
	if rub.CarCount != 1 || rub.TotalKopecks.Cmp(big.NewInt(80000)) != 0 || rub.DistanceKm != 1000 ||
		rub.CostPerKmKopecks.Cmp(big.NewInt(80)) != 0 {
		t.Fatalf("RUB summary = %+v", rub)
	}
	if usd.CarCount != 1 || usd.TotalKopecks.Cmp(big.NewInt(50000)) != 0 || usd.DistanceKm != 500 ||
		usd.CostPerKmKopecks.Cmp(big.NewInt(100)) != 0 {
		t.Fatalf("USD summary = %+v", usd)
	}
	if len(rub.ByCategory) != 2 || rub.ByCategory[0].Category != Fuel || rub.ByCategory[0].TotalKopecks.Cmp(big.NewInt(100000)) != 0 ||
		rub.ByCategory[1].Category != Other || rub.ByCategory[1].TotalKopecks.Cmp(big.NewInt(-20000)) != 0 {
		t.Fatalf("RUB categories = %+v", rub.ByCategory)
	}
}

func TestFleetModeEligibility(t *testing.T) {
	t.Parallel()
	cars := []FleetCarSnapshot{{ID: 1}, {ID: 2}, {ID: 3}}
	if got := BuildFleetOverview(FleetOverviewInput{AsOf: "2026-12-20", Cars: cars[:2]}); got.FleetModeEligible {
		t.Fatal("two cars without enabled profile should not be eligible")
	}
	if got := BuildFleetOverview(FleetOverviewInput{AsOf: "2026-12-20", Cars: cars}); !got.FleetModeEligible {
		t.Fatal("three cars should be eligible")
	}
	if got := BuildFleetOverview(FleetOverviewInput{
		AsOf: "2026-12-20", Profile: FleetProfile{Enabled: true}, Cars: cars[:1],
	}); !got.FleetModeEligible {
		t.Fatal("enabled profile should make one car eligible")
	}
}

func TestFleetProfileInputNormalize(t *testing.T) {
	t.Parallel()
	input := FleetProfileInput{BaseCurrency: " usd ", CompanyName: "  Fleet LLC  ", TaxID: " 123 "}
	if err := input.Normalize(); err != nil {
		t.Fatal(err)
	}
	if input.BaseCurrency != "USD" || input.CompanyName != "Fleet LLC" || input.TaxID != "123" {
		t.Fatalf("normalized = %+v", input)
	}
	empty := FleetProfileInput{}
	if err := empty.Normalize(); err != nil || empty.BaseCurrency != "RUB" {
		t.Fatalf("default currency = %+v, %v", empty, err)
	}
	badCurrency := FleetProfileInput{BaseCurrency: "XXX"}
	if err := badCurrency.Normalize(); err == nil {
		t.Fatal("unsupported currency accepted")
	}
	badText := FleetProfileInput{CompanyName: "line\nbreak"}
	if err := badText.Normalize(); err == nil {
		t.Fatal("control character accepted")
	}
}

func TestWriteFleetExpenseCSVFormulaInjectionAndRFC4180(t *testing.T) {
	t.Parallel()
	for input, want := range map[string]string{
		"=1+1":  "'=1+1",
		"+SUM":  "'+SUM",
		"-2":    "'-2",
		"@cmd":  "'@cmd",
		"\tx":   "'\tx",
		"\rx":   "'\rx",
		"plain": "plain",
		"":      "",
	} {
		if got := EscapeCSVFormula(input); got != want {
			t.Errorf("EscapeCSVFormula(%q) = %q, want %q", input, got, want)
		}
	}

	external := "@SUM(A1)"
	odometer := int64(1234)
	rows := []FleetExportRow{
		{
			CarID: 7, CarName: "=HYPERLINK(\"http://evil\")", Currency: "RUB",
			Date: "2026-12-01", DatePrecision: DateDay, Category: Fuel, Subcategory: "-cmd",
			Amount: 12345, OdometerKm: &odometer, Comment: "+1+1", Source: Manual,
			ExternalTransactionID: &external,
		},
		{
			CarID: 7, CarName: "Safe, Car", Currency: "USD",
			Date: "2026-12-02", DatePrecision: DateMonth, Category: Other, Subcategory: "notes",
			Amount: 500, Comment: "line1,\"quoted\"\nline2", Source: Bank,
		},
	}
	var buf bytes.Buffer
	if err := WriteFleetExpenseCSV(&buf, rows); err != nil {
		t.Fatal(err)
	}
	raw := buf.String()
	if !strings.Contains(raw, "\r\n") {
		t.Fatalf("expected CRLF records, got %q", raw)
	}
	reader := csv.NewReader(strings.NewReader(raw))
	records, err := reader.ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if len(records) != 3 || len(records[0]) != 15 {
		t.Fatalf("records = %d, header = %v", len(records), records[0])
	}
	first := records[1]
	if first[0] != "7" || first[1] != "'=HYPERLINK(\"http://evil\")" || first[5] != "'-cmd" ||
		first[6] != "123.45" || first[7] != "RUB" || first[9] != "1234" ||
		first[10] != "'+1+1" || first[12] != "false" || first[14] != "'@SUM(A1)" {
		t.Fatalf("first row = %v", first)
	}
	second := records[2]
	if second[1] != "Safe, Car" || second[3] != "month" || second[6] != "5.00" ||
		second[10] != "line1,\"quoted\"\nline2" || second[12] != "false" {
		t.Fatalf("second row = %v", second)
	}
}

func TestFleetInsuranceCoverageGapNotMaskedByFutureRenewal(t *testing.T) {
	t.Parallel()
	overview := BuildFleetOverview(FleetOverviewInput{
		AsOf: "2026-12-20",
		Cars: []FleetCarSnapshot{{
			ID: 1, Name: "BMW", Currency: "RUB",
			Insurance: []InsurancePolicy{
				{ID: 1, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Alpha", StartDate: "2025-12-20", EndDate: "2026-12-19"}},
				{ID: 2, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Future", StartDate: "2027-01-01", EndDate: "2027-12-31"}},
				{ID: 3, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceKASKO, Company: "Beta", StartDate: "2026-01-01", EndDate: "2026-12-25"}},
			},
		}},
	})
	row := overview.Matrix[0]
	if row.Insurance.Status != FleetComplianceOverdue || row.Insurance.Overdue != 1 || row.Insurance.DueSoon != 1 || row.Insurance.OK != 0 {
		t.Fatalf("coverage gap group = %+v", row.Insurance)
	}
	var osago, kasko *FleetComplianceItem
	for i := range row.Insurance.Items {
		switch row.Insurance.Items[i].Title {
		case "ОСАГО · Alpha":
			osago = &row.Insurance.Items[i]
		case "КАСКО · Beta":
			kasko = &row.Insurance.Items[i]
		}
	}
	if osago == nil || osago.Status != FleetComplianceOverdue || osago.ID != "insurance:1" ||
		osago.DueDate == nil || *osago.DueDate != "2026-12-19" || osago.DaysRemaining == nil || *osago.DaysRemaining != -1 {
		t.Fatalf("expired policy = %+v", osago)
	}
	if kasko == nil || kasko.Status != FleetComplianceDueSoon || kasko.DaysRemaining == nil || *kasko.DaysRemaining != 5 {
		t.Fatalf("active policy = %+v", kasko)
	}

	futureOnly := BuildFleetOverview(FleetOverviewInput{
		AsOf: "2026-12-20",
		Cars: []FleetCarSnapshot{{
			ID: 2, Name: "DW", Currency: "RUB",
			Insurance: []InsurancePolicy{
				{ID: 4, InsurancePolicyInput: InsurancePolicyInput{Kind: InsuranceOSAGO, Company: "Future", StartDate: "2027-01-01", EndDate: "2027-12-31"}},
			},
		}},
	})
	if got := futureOnly.Matrix[0].Insurance; got.Status != FleetComplianceOverdue || got.Overdue != 1 || len(got.Items) != 1 ||
		got.Items[0].Status != FleetComplianceOverdue {
		t.Fatalf("future-only coverage group = %+v", got)
	}
}

func TestEscapeCSVFormulaLeadingWhitespace(t *testing.T) {
	t.Parallel()
	for input, want := range map[string]string{
		"  +1":     "'  +1",
		" \t=CMD":  "' \t=CMD",
		"\t=CMD":   "'\t=CMD",
		"\tplain":  "'\tplain",
		"\rplain":  "'\rplain",
		"\n=1":     "'\n=1",
		"  @cmd":   "'  @cmd",
		"   plain": "   plain",
		"  -1":     "'  -1",
	} {
		if got := EscapeCSVFormula(input); got != want {
			t.Errorf("EscapeCSVFormula(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestFleetCSVStandaloneCRPreserved(t *testing.T) {
	t.Parallel()
	rows := []FleetExportRow{{
		CarID: 1, CarName: "a\r\nb", Currency: "RUB", Date: "2026-12-01",
		DatePrecision: DateDay, Category: Other, Amount: 100, Comment: "foo\rbar", Source: Manual,
	}}
	var buf bytes.Buffer
	if err := WriteFleetExpenseCSV(&buf, rows); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "foobar") {
		t.Fatalf("standalone CR stripped and words joined: %q", buf.String())
	}
	records, err := csv.NewReader(strings.NewReader(buf.String())).ReadAll()
	if err != nil {
		t.Fatal(err)
	}
	if got := records[1][10]; got != "foo\nbar" {
		t.Fatalf("comment = %q, want line break between words", got)
	}
	if got := records[1][1]; got != "a\nb" {
		t.Fatalf("car name = %q, want normalized line break", got)
	}
}
