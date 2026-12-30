package botchat

import (
	"testing"

	"checkin/server/internal/domain"
)

func FuzzParseQuickExpense(f *testing.F) {
	for _, seed := range []string{"бензин 1500 40,5 л 84 720", "мойка 900 вчера", "АИ-95 40л 2400₽ 01.12.2026", "5 л 99999999999999999999 л"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		if len(raw) > 1024 {
			return
		}
		draft := ParseQuickExpense(raw, "2026-12-30")
		if draft.Amount < 0 || draft.LitersML != nil && *draft.LitersML <= 0 ||
			draft.OdometerKm != nil && (*draft.OdometerKm <= 0 || *draft.OdometerKm > 9_999_999) {
			t.Fatalf("%q = %+v", raw, draft)
		}
		if draft.Date != "" && domain.ValidateDate("date", draft.Date) != nil {
			t.Fatalf("%q date = %q", raw, draft.Date)
		}
	})
}
