package domain

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateExpenseTemplate(t *testing.T) {
	t.Parallel()
	amount := Kopecks(320000)
	liters := int64(42500)
	zeroAmount := Kopecks(0)
	negAmount := Kopecks(-100)
	zeroLiters := int64(0)
	hugeLiters := int64(1000001)

	valid := ExpenseTemplate{
		Name:     "  АЗС Лукойл 95  ",
		Category: Fuel,
		Amount:   &amount,
		LitersML: &liters,
		Comment:  "  Лукойл АИ-95  ",
	}
	if err := ValidateExpenseTemplate(&valid); err != nil {
		t.Fatalf("expected valid template, got %v", err)
	}
	if valid.Name != "АЗС Лукойл 95" || valid.Comment != "Лукойл АИ-95" {
		t.Fatalf("expected trimmed fields, got name=%q comment=%q", valid.Name, valid.Comment)
	}

	minimal := ExpenseTemplate{Name: "Мойка", Category: Wash}
	if err := ValidateExpenseTemplate(&minimal); err != nil {
		t.Fatalf("expected minimal template without amount/liters to be valid, got %v", err)
	}

	cases := []struct {
		name      string
		tpl       ExpenseTemplate
		wantField string
	}{
		{"empty name", ExpenseTemplate{Name: "   ", Category: Fuel}, "name"},
		{"name over 60 runes", ExpenseTemplate{Name: strings.Repeat("я", 61), Category: Fuel}, "name"},
		{"invalid category", ExpenseTemplate{Name: "Тест", Category: Category("unknown")}, "category"},
		{"zero amount", ExpenseTemplate{Name: "Тест", Category: Fuel, Amount: &zeroAmount}, "amountKopecks"},
		{"negative amount", ExpenseTemplate{Name: "Тест", Category: Fuel, Amount: &negAmount}, "amountKopecks"},
		{"zero liters", ExpenseTemplate{Name: "Тест", Category: Fuel, LitersML: &zeroLiters}, "liters"},
		{"liters over 1000L", ExpenseTemplate{Name: "Тест", Category: Fuel, LitersML: &hugeLiters}, "liters"},
		{"comment over 500 runes", ExpenseTemplate{Name: "Тест", Category: Fuel, Comment: strings.Repeat("б", 501)}, "comment"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tpl := tc.tpl
			err := ValidateExpenseTemplate(&tpl)
			var valErr *ValidationError
			if !errors.As(err, &valErr) {
				t.Fatalf("expected ValidationError, got %v", err)
			}
			if valErr.Field != tc.wantField {
				t.Fatalf("error field = %q, want %q", valErr.Field, tc.wantField)
			}
		})
	}
}
