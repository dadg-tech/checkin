package domain_test

import (
	"errors"
	"strings"
	"testing"

	"checkin/server/internal/domain"
)

func TestPartQuoteInputNormalizeValidation(t *testing.T) {
	t.Parallel()
	plan := "  12345678-1234-4321-8123-123456789abc  "
	input := domain.PartQuoteInput{
		PartPlanID: &plan, OEMNumber: "  11 42 8 651 234 ", Brand: " BMW ", PartNumber: " 851-1234 ",
		Kind: domain.PartQuoteOEM, Seller: " Exist ", PriceKopecks: 1250000,
		Currency: " rub ", URL: " https://shop.example/part ", QuotedOn: "",
	}
	if err := input.Normalize("2026-12-28"); err != nil {
		t.Fatal(err)
	}
	if input.PartPlanID == nil || *input.PartPlanID != "12345678-1234-4321-8123-123456789abc" ||
		input.OEMNumber != "11 42 8 651 234" || input.Brand != "BMW" || input.PartNumber != "851-1234" ||
		input.Seller != "Exist" || input.Currency != "RUB" || input.URL != "https://shop.example/part" ||
		input.QuotedOn != "2026-12-28" {
		t.Fatalf("normalized quote = %+v", input)
	}
	empty := domain.PartQuoteInput{
		OEMNumber: "ABC", PartNumber: "XYZ", Kind: domain.PartQuoteAftermarket,
		PriceKopecks: 100, QuotedOn: "2026-12-01", PartPlanID: new(string),
	}
	if err := empty.Normalize("2026-12-28"); err != nil || empty.PartPlanID != nil || empty.QuotedOn != "2026-12-01" {
		t.Fatalf("optional quote = %+v, %v", empty, err)
	}
	long := strings.Repeat("A", 81)
	base := func() domain.PartQuoteInput {
		return domain.PartQuoteInput{OEMNumber: "OEM1", PartNumber: "PN1", Kind: domain.PartQuoteOEM, PriceKopecks: 100, QuotedOn: "2026-12-01"}
	}
	cases := []struct {
		name  string
		apply func(*domain.PartQuoteInput)
		field string
	}{
		{"empty oem", func(in *domain.PartQuoteInput) { in.OEMNumber = " " }, "oemNumber"},
		{"long oem", func(in *domain.PartQuoteInput) { in.OEMNumber = long }, "oemNumber"},
		{"long brand", func(in *domain.PartQuoteInput) { in.Brand = long }, "brand"},
		{"empty part", func(in *domain.PartQuoteInput) { in.PartNumber = "" }, "partNumber"},
		{"control seller", func(in *domain.PartQuoteInput) { in.Seller = "A\nB" }, "seller"},
		{"bad kind", func(in *domain.PartQuoteInput) { in.Kind = "brand" }, "kind"},
		{"zero price", func(in *domain.PartQuoteInput) { in.PriceKopecks = 0 }, "priceKopecks"},
		{"huge price", func(in *domain.PartQuoteInput) { in.PriceKopecks = int64(domain.MaxExpectedAmountKopecks) + 1 }, "priceKopecks"},
		{"bad currency", func(in *domain.PartQuoteInput) { in.Currency = "XXX" }, "currency"},
		{"http url", func(in *domain.PartQuoteInput) { in.URL = "http://shop.example/p" }, "url"},
		{"url credentials", func(in *domain.PartQuoteInput) { in.URL = "https://a:b@shop.example/p" }, "url"},
		{"bad date", func(in *domain.PartQuoteInput) { in.QuotedOn = "2026-02-30" }, "quotedOn"},
		{"long plan", func(in *domain.PartQuoteInput) { in.PartPlanID = &long }, "partPlanId"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			item := base()
			tc.apply(&item)
			err := item.Normalize("2026-12-28")
			var validation *domain.ValidationError
			if !errors.As(err, &validation) || validation.Field != tc.field {
				t.Fatalf("error = %v, want field %s", err, tc.field)
			}
		})
	}
}

func TestPartCrossRefInputNormalize(t *testing.T) {
	t.Parallel()
	input := domain.PartCrossRefInput{OEMNumber: " 11 42 8 651 234 ", AnalogBrand: " Bosch ", AnalogNumber: " 0 986 452 001 ", Note: "  аналог  "}
	if err := input.Normalize(); err != nil {
		t.Fatal(err)
	}
	if input.OEMNumber != "11 42 8 651 234" || input.AnalogBrand != "Bosch" || input.AnalogNumber != "0 986 452 001" || input.Note != "аналог" {
		t.Fatalf("normalized cross ref = %+v", input)
	}
	for _, field := range []string{"oemNumber", "analogBrand", "analogNumber"} {
		item := input
		switch field {
		case "oemNumber":
			item.OEMNumber = " "
		case "analogBrand":
			item.AnalogBrand = ""
		case "analogNumber":
			item.AnalogNumber = "\t"
		}
		err := item.Normalize()
		var validation *domain.ValidationError
		if !errors.As(err, &validation) || validation.Field != field {
			t.Fatalf("%s error = %v", field, err)
		}
	}
	item := input
	item.Note = strings.Repeat("Я", 501)
	var validation *domain.ValidationError
	if err := item.Normalize(); !errors.As(err, &validation) || validation.Field != "note" {
		t.Fatalf("long note error = %v", err)
	}
}

func TestComparePartQuotesBestAndSavings(t *testing.T) {
	t.Parallel()
	quotes := []domain.PartPriceQuote{
		{ID: 1, OEMNumber: "OEM-1", Kind: domain.PartQuoteOEM, PriceKopecks: 9000, Currency: "RUB", QuotedOn: "2026-12-01"},
		{ID: 2, OEMNumber: "oem-1", Kind: domain.PartQuoteOEM, PriceKopecks: 8000, Currency: "RUB", QuotedOn: "2026-12-02"},
		{ID: 3, OEMNumber: "OEM-1", Kind: domain.PartQuoteOEM, PriceKopecks: 8000, Currency: "RUB", QuotedOn: "2026-12-01"},
		{ID: 4, OEMNumber: "OEM-1", Kind: domain.PartQuoteAftermarket, PriceKopecks: 5500, Currency: "RUB", QuotedOn: "2026-12-03"},
		{ID: 5, OEMNumber: "OEM-1", Kind: domain.PartQuoteAftermarket, PriceKopecks: 5000, Currency: "USD", QuotedOn: "2026-12-04"},
		{ID: 6, OEMNumber: "OEM-2", Kind: domain.PartQuoteAftermarket, PriceKopecks: 100, Currency: "RUB", QuotedOn: "2026-12-04"},
	}
	result := domain.ComparePartQuotes(quotes, " oem-1 ", "rub")
	if result.OEMNumber != "OEM-1" || result.Currency != "RUB" || result.BestOEM == nil || result.BestOEM.ID != 2 ||
		result.BestAftermarket == nil || result.BestAftermarket.ID != 4 || result.SavingsMinor == nil || *result.SavingsMinor != 2500 {
		t.Fatalf("comparison = %+v", result)
	}
	expensive := []domain.PartPriceQuote{
		{ID: 1, OEMNumber: "OEM", Kind: domain.PartQuoteOEM, PriceKopecks: 4000, Currency: "RUB", QuotedOn: "2026-12-01"},
		{ID: 2, OEMNumber: "OEM", Kind: domain.PartQuoteAftermarket, PriceKopecks: 4500, Currency: "RUB", QuotedOn: "2026-12-01"},
	}
	result = domain.ComparePartQuotes(expensive, "OEM", "RUB")
	if result.SavingsMinor == nil || *result.SavingsMinor != -500 {
		t.Fatalf("negative savings = %+v", result)
	}
	partial := domain.ComparePartQuotes(quotes[:1], "OEM-1", "RUB")
	if partial.BestOEM == nil || partial.BestAftermarket != nil || partial.SavingsMinor != nil {
		t.Fatalf("partial comparison = %+v", partial)
	}
	empty := domain.ComparePartQuotes(nil, "OEM-1", "RUB")
	if empty.BestOEM != nil || empty.BestAftermarket != nil || empty.SavingsMinor != nil {
		t.Fatalf("empty comparison = %+v", empty)
	}
}
