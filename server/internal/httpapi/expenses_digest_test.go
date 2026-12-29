package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"testing"
)

// legacyCreateExpenseInput mirrors createExpenseInput before ofdFiscalKey was added.
type legacyCreateExpenseInput struct {
	expensePatch
	TemplateID              *int64 `json:"templateId"`
	ExpectedServicePayments *int   `json:"expectedServicePayments"`
}

func TestCreateExpenseInputDigestOmitsAbsentFiscalKey(t *testing.T) {
	t.Parallel()
	const raw = `{"ledgerCurrency":"RUB","category":"fuel","amountKopecks":320001,"date":"2026-12-11","liters":48.5,"odometerKm":84200,"isFullTank":false,"comment":"АИ-95","source":"manual"}`

	var current createExpenseInput
	if err := json.Unmarshal([]byte(raw), &current); err != nil {
		t.Fatal(err)
	}
	var legacy legacyCreateExpenseInput
	if err := json.Unmarshal([]byte(raw), &legacy); err != nil {
		t.Fatal(err)
	}
	currentJSON, err := json.Marshal(current)
	if err != nil {
		t.Fatal(err)
	}
	legacyJSON, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(currentJSON, []byte("ofdFiscalKey")) {
		t.Fatalf("absent fiscal key leaked into digest payload: %s", currentJSON)
	}
	if sha256.Sum256(currentJSON) != sha256.Sum256(legacyJSON) {
		t.Fatalf("digest payload changed\ncurrent: %s\nlegacy:  %s", currentJSON, legacyJSON)
	}

	var withKey createExpenseInput
	const keyed = `{"category":"fuel","amountKopecks":320001,"source":"qr","ofdFiscalKey":"9960440300123456:12345:987654321"}`
	if err := json.Unmarshal([]byte(keyed), &withKey); err != nil {
		t.Fatal(err)
	}
	keyedJSON, err := json.Marshal(withKey)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(keyedJSON, []byte(`"ofdFiscalKey":"9960440300123456:12345:987654321"`)) {
		t.Fatalf("fiscal key missing from digest payload: %s", keyedJSON)
	}
}
