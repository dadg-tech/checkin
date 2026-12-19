package domain

import (
	"strings"
	"testing"
)

func TestBankSourcesIncludeLocalStatementBanks(t *testing.T) {
	t.Parallel()
	item := BankItem{
		Fingerprint: strings.Repeat("a", 64), Bank: "vtb", Date: "2026-12-11", Time: "12:05",
		AmountKopecks: 125050, Merchant: "Мойка", Category: Wash,
	}
	for _, bank := range []string{"tbank", "alfa", "sber", "notice", "vtb", "ozon", "yandex_pay", "raiffeisen"} {
		item.Bank = bank
		if err := ValidateBankItem(item); err != nil {
			t.Fatalf("%s rejected: %v", bank, err)
		}
		if !EntrySource(bank).Valid() {
			t.Fatalf("%s is not a valid expense source", bank)
		}
	}
	item.Bank = "unknown"
	if err := ValidateBankItem(item); err == nil {
		t.Fatal("unknown bank accepted")
	}
}

func TestBankReconciliationAllowsNewStatementBanks(t *testing.T) {
	t.Parallel()
	revision := int64(0)
	for _, bank := range []string{"vtb", "ozon", "yandex_pay", "raiffeisen"} {
		items := []BankItem{{
			Fingerprint: strings.Repeat("b", 64), Bank: bank, Date: "2026-12-11",
			AmountKopecks: 125050, Merchant: "Мойка", Category: Wash,
		}}
		if err := (BankReconciliation{Month: "2026-12", Revision: &revision}).Validate(items); err != nil {
			t.Fatalf("%s reconciliation rejected: %v", bank, err)
		}
		items = append(items, BankItem{
			Fingerprint: strings.Repeat("c", 64), Bank: "sber", Date: "2026-12-11",
			AmountKopecks: 125050, Merchant: "Мойка", Category: Wash,
		})
		if err := (BankReconciliation{Month: "2026-12", Revision: &revision}).Validate(items); err == nil {
			t.Fatalf("%s accepted mixed banks", bank)
		}
	}
	notice := []BankItem{{
		Fingerprint: strings.Repeat("d", 64), Bank: "notice", Date: "2026-12-11",
		AmountKopecks: 125050, Merchant: "Мойка", Category: Wash,
	}}
	if err := (BankReconciliation{Month: "2026-12", Revision: &revision}).Validate(notice); err == nil {
		t.Fatal("notice accepted for month reconciliation")
	}
}
