package banknotice

import (
	"strings"
	"testing"
)

func TestMerchantCatalog(t *testing.T) {
	t.Parallel()
	for _, entry := range merchants {
		if entry.Name == "" || !entry.Category.Valid() || len(entry.Aliases) == 0 {
			t.Fatalf("incomplete merchant: %+v", entry)
		}
		for _, alias := range entry.Aliases {
			name, category := MatchMerchant("RU/" + strings.ToLower(alias) + "_42")
			if name != entry.Name || category != entry.Category {
				t.Errorf("alias %q matched %q (%s), want %q (%s)", alias, name, category, entry.Name, entry.Category)
			}
		}
	}
	if name, _ := MatchMerchant("NOTATNEFT"); name != "" {
		t.Fatalf("unexpected partial match: %q", name)
	}
}

func TestTollParkingAndFineMerchants(t *testing.T) {
	t.Parallel()
	cases := []struct {
		raw      string
		name     string
		category string
	}{
		{"ООО ЦКАД ПЛАТЕЖ 42", "Автодор", "parking"},
		{"AVTODOR TR 99", "Автодор", "parking"},
		{"SZKK 12", "СЗКК", "parking"},
		{"ОССП 100", "ОССП", "parking"},
		{"Московский скоростной диаметр", "МСД", "parking"},
		{"MSD 100", "МСД", "parking"},
		{"Проспект Багратиона", "Проспект Багратиона", "parking"},
		{"M ROAD 55", "Проспект Багратиона", "parking"},
		{"Горпаркинг", "Парковки СПб", "parking"},
		{"Parking SPB 10", "Парковки СПб", "parking"},
		{"Казанский паркинг", "Казанский паркинг", "parking"},
		{"Штрафы ГИБДД 500", "Штрафы ГИБДД", "other"},
		{"ГИС ГМП 800", "Штрафы ГИБДД", "other"},
		{"МАДИ штраф", "МАДИ", "other"},
		{"Госуслуги штраф", "Штрафы ГИБДД", "other"},
		{"CAFE M-4", "", ""},
		{"ГОСПОШЛИНА ГИБДД", "", ""},
	}
	for _, tc := range cases {
		name, category := MatchMerchant(tc.raw)
		if name != tc.name || string(category) != tc.category {
			t.Errorf("MatchMerchant(%q) = %q (%s), want %q (%s)", tc.raw, name, category, tc.name, tc.category)
		}
	}
}
