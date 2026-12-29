package fxrates

import (
	"strings"
	"testing"
)

const cbrXML = `<?xml version="1.0" encoding="windows-1251"?>
<ValCurs Date="01.03.2025" name="Foreign Currency Market">
  <Valute ID="47">
    <NumCode>840</NumCode>
    <CharCode>USD</CharCode>
    <Nominal>1</Nominal>
    <Name>Доллар США</Name>
    <Value>90,1234</Value>
  </Valute>
  <Valute ID="978">
    <NumCode>978</NumCode>
    <CharCode>EUR</CharCode>
    <Nominal>1</Nominal>
    <Name>Евро</Name>
    <Value>100,5000</Value>
  </Valute>
  <Valute ID="398">
    <NumCode>398</NumCode>
    <CharCode>KZT</CharCode>
    <Nominal>100</Nominal>
    <Name>Тенге</Name>
    <Value>18,0000</Value>
  </Valute>
</ValCurs>`

const ecbXML = `<?xml version="1.0" encoding="UTF-8"?>
<gesmes:Envelope xmlns:gesmes="http://www.gesmes.org/xml/2002-08-01" xmlns="http://www.ecb.int/vocabulary/2002-08-01/eurofxref">
  <gesmes:subject>Reference rates</gesmes:subject>
  <Cube>
    <Cube time="2025-03-01">
      <Cube currency="USD" rate="1.1000"/>
      <Cube currency="GBP" rate="0.8500"/>
      <Cube currency="KZT" rate="510.00"/>
    </Cube>
  </Cube>
</gesmes:Envelope>`

func TestParseCBR(t *testing.T) {
	quotes, err := ParseCBR(strings.NewReader(cbrXML), "2025-02-28")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int64{"USD": 90_123_400, "EUR": 100_500_000, "KZT": 180_000}
	if len(quotes) != len(want) {
		t.Fatalf("quotes = %+v", quotes)
	}
	for _, q := range quotes {
		if q.Date != "2025-03-01" || q.Quote != "RUB" || q.Source != "cbr" || q.RateMicros != want[q.Base] {
			t.Fatalf("unexpected cbr quote %+v", q)
		}
		delete(want, q.Base)
	}
	if len(want) != 0 {
		t.Fatalf("missing currencies: %v", want)
	}
}

func TestParseCBRFallbackDate(t *testing.T) {
	xml := `<ValCurs Date=""><Valute><CharCode>USD</CharCode><Nominal>1</Nominal><Value>90,5</Value></Valute></ValCurs>`
	quotes, err := ParseCBR(strings.NewReader(xml), "2025-03-02")
	if err != nil || len(quotes) != 1 || quotes[0].Date != "2025-03-02" || quotes[0].RateMicros != 90_500_000 {
		t.Fatalf("quotes = %+v, err = %v", quotes, err)
	}
}

func TestParseECB(t *testing.T) {
	quotes, err := ParseECB(strings.NewReader(ecbXML))
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int64{"USD": 1_100_000, "GBP": 850_000, "KZT": 510_000_000}
	if len(quotes) != len(want) {
		t.Fatalf("quotes = %+v", quotes)
	}
	for _, q := range quotes {
		if q.Date != "2025-03-01" || q.Base != "EUR" || q.Source != "ecb" || q.RateMicros != want[q.Quote] {
			t.Fatalf("unexpected ecb quote %+v", q)
		}
		delete(want, q.Quote)
	}
	if len(want) != 0 {
		t.Fatalf("missing currencies: %v", want)
	}
}

func TestParseMalformedXML(t *testing.T) {
	if _, err := ParseCBR(strings.NewReader("<ValCurs>"), "2025-03-01"); err == nil {
		t.Fatal("expected cbr parse error")
	}
	if _, err := ParseECB(strings.NewReader("<Envelope>")); err == nil {
		t.Fatal("expected ecb parse error")
	}
}
