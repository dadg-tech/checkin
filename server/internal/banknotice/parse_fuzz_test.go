package banknotice

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func FuzzParse(f *testing.F) {
	for _, seed := range []string{
		"Покупка 1 234,56 ₽ ЛУКОЙЛ Баланс 10 000 ₽", "Сбер Карта *1234 Оплата 500р Магнит 01.12.2026 12:30",
		"Код подтверждения 123456", "Списание 0 руб", "Покупка 99999999999999999999 ₽ X",
	} {
		f.Add(seed)
	}
	now := time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)
	f.Fuzz(func(t *testing.T, raw string) {
		if len(raw) > 2048 {
			return
		}
		notice := Parse(raw, now)
		if notice.Amount < 0 || notice.Kind == Purchase && notice.Amount == 0 {
			t.Fatalf("%q = %+v", raw, notice)
		}
		if notice.Date != "" && domain.ValidateDate("date", notice.Date) != nil {
			t.Fatalf("%q date = %q", raw, notice.Date)
		}
		// The merchant is stored, so it must not carry card or account digits.
		if unexpectedNumber.MatchString(notice.Merchant) {
			t.Fatalf("%q kept a number in merchant %q", raw, notice.Merchant)
		}
	})
}
