package httpapi

import (
	"testing"

	"checkin/server/internal/domain"
)

func FuzzParseExpensesCSV(f *testing.F) {
	f.Add([]byte("date,category,amount\n2026-12-01,fuel,1234.56\n"))
	f.Add([]byte("Дата;Категория;Сумма\n01.12.2026;Топливо;1 234,56\n"))
	f.Add([]byte("\xef\xbb\xbfdate\tcategory\tamount\n\"x"))
	f.Fuzz(func(t *testing.T, raw []byte) {
		if len(raw) > 4096 {
			return
		}
		expenses, _, err := ParseExpensesCSV(raw)
		if err != nil {
			return
		}
		for _, expense := range expenses {
			if err := domain.ValidateExpense(expense); err != nil {
				t.Fatalf("%q accepted invalid expense %+v: %v", raw, expense, err)
			}
		}
	})
}
