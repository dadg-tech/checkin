package receipts

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func kopecksPtr(v domain.Kopecks) *domain.Kopecks {
	return &v
}

func strPtr(s string) *string {
	return &s
}

func TestExtractDraftRussianReceiptsAndEstimates(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)

	cases := []struct {
		name       string
		text       string
		wantAmount *domain.Kopecks
		wantDate   *string
	}{
		{
			name: "Russian fuel receipt 54-FZ with EURO fuel grade, VAT, cash, change",
			text: `ООО "АЗС-СЕРВИС"
КАССОВЫЙ ЧЕК / ПРИХОД
18.04.25 14:32
АИ-95-К5 ЕВРО
42.50 л x 58.20             =2473.50
ИТОГ                        =2473.50
В Т.Ч. НДС 20%               412.25
НАЛИЧНЫМИ                   3000.00
СДАЧА                        526.50
ФН 9960440300123456
18.04.25 14:32`,
			wantAmount: kopecksPtr(247350),
			wantDate:   strPtr("2025-04-18"),
		},
		{
			name: "Russian receipt with rus+eng OCR homoglyphs",
			text: `АВТОМОЙКА ЛЮКС
Дата чека: 05.11.2025
Комплекс мойка               1 800,00
K ОПЛАТЕ:                    1 800,00 ₽`,
			wantAmount: kopecksPtr(180000),
			wantDate:   strPtr("2025-11-05"),
		},
		{
			name: "Russian receipt with Latin homoglyphs in ИТОГО",
			text: `ШИНОМОНТАЖ
09.04.2025 18:10
Балансировка                 2 400.00
ИTОГO                        2 400.00`,
			wantAmount: kopecksPtr(240000),
			wantDate:   strPtr("2025-04-09"),
		},
		{
			name: "Russian auto service estimate with sections, VAT, rubles+kopecks, and expiry date",
			text: `ЗАКАЗ-НАРЯД № 451 от 14 марта 2025 г.
Срок действия сметы до 28.03.2025
Работы:
1. Замена масла и фильтра    2 500,00
Итого работы:                2 500,00
Запчасти:
1. Масло моторное 5W-30      6 450,50
2. Фильтр масляный           1 500,00
Итого запчасти:              7 950,50
Итого без НДС:              10 450,50
НДС 20%:                     2 000,00
Всего к оплате: 12 450 руб. 50 коп.`,
			wantAmount: kopecksPtr(1245050),
			wantDate:   strPtr("2025-03-14"),
		},
		{
			name:     "Order date takes priority over delivery and other dates",
			text:     "Заказ-наряд № 451 от 14.03.2025\nДата доставки: 16.03.2025\nСогласовано: 12.03.2025",
			wantDate: strPtr("2025-03-14"),
		},
		{
			name:     "Numbered document date takes priority over unlabeled dates",
			text:     "Документ № 451 от 14.03.2025\nСогласовано: 12.03.2025",
			wantDate: strPtr("2025-03-14"),
		},
		{
			name: "Russian 1C invoice summary line",
			text: `Счет на оплату № 88 от 21.02.2026
Оплатить до 01.03.2026
1. Колодки тормозные передние   9 500,00
2. Замена колодок               5 000,00
Без налога (НДС)                      -
Всего наименований 2, на сумму 14 500,00 руб.`,
			wantAmount: kopecksPtr(1450000),
			wantDate:   strPtr("2026-02-21"),
		},
		{
			name: "Russian receipt with discount where К ОПЛАТЕ overrides ИТОГО",
			text: `АВТОЗАПЧАСТИ
Дата: 12.01.2026
Фильтр салонный              3 500.00
ИТОГО:                       3 500.00
СКИДКА:                        300.00
ИТОГО К ОПЛАТЕ:              3 200.00`,
			wantAmount: kopecksPtr(320000),
			wantDate:   strPtr("2026-01-12"),
		},
		{
			name: "Russian estimate with Итого с НДС and Итого без НДС",
			text: `СМЕТА № 12 от 03.05.2026
Итого без НДС: 10 000.00
НДС 20%: 2 000.00
Итого с НДС (20%): 12 000.00`,
			wantAmount: kopecksPtr(1200000),
			wantDate:   strPtr("2026-05-03"),
		},
		{
			name: "Russian estimate with Итого с учетом скидки",
			text: `Дата документа: 2026-04-02
Итого с учетом скидки: 8 900,00 ₽`,
			wantAmount: kopecksPtr(890000),
			wantDate:   strPtr("2026-04-02"),
		},
		{
			name: "Russian receipt with dot and dash leaders",
			text: `ПАРКОВКА ЦЕНТР
2026-03-19T09:15:00
ИТОГО........1 250.00`,
			wantAmount: kopecksPtr(125000),
			wantDate:   strPtr("2026-03-19"),
		},
		{
			name: "Total on following line after ИТОГО",
			text: `АЗС № 77
18.05.2026 11:04
АИ-95  40.00 л
ИТОГО
=3 200,50 ₽`,
			wantAmount: kopecksPtr(320050),
			wantDate:   strPtr("2026-05-18"),
		},
		{
			name: "Total on following line separated by rule",
			text: `ЗАКАЗ-НАРЯД
Дата: 11.06.2026
ИТОГО К ОПЛАТЕ (руб.):
----------------
14 500,00`,
			wantAmount: kopecksPtr(1450000),
			wantDate:   strPtr("2026-06-11"),
		},
		{
			name: "English auto service estimate with subtotal, VAT, and RUB grand total",
			text: `AUTO SERVICE ESTIMATE
Invoice Date: April 18, 2025
Oil filter                   1,200.00
Labor                        3,000.00
Subtotal                     4,200.00
VAT 20%                        840.00
Grand Total                  5,040.00 RUB`,
			wantAmount: kopecksPtr(504000),
			wantDate:   strPtr("2025-04-18"),
		},
		{
			name: "English receipt with plain currency-less total on next line",
			text: `CITY PARKING
Date: 2026-05-20
GRAND TOTAL:
1,250.50`,
			wantAmount: kopecksPtr(125050),
			wantDate:   strPtr("2026-05-20"),
		},
		{
			name: "English receipt with DMY textual date and European dot-thousands total",
			text: `GARAGE WORKSHOP
18 Apr 2026
Total Due: 12.500,50`,
			wantAmount: kopecksPtr(1250050),
			wantDate:   strPtr("2026-04-18"),
		},
		{
			name: "Ambiguous table footer overridden by unambiguous Tier 1 grand total",
			text: `СЧЕТ № 7 от 08.05.2026
Итого:       10 000.00   2 000.00   12 000.00
Всего к оплате: 12 000.00 руб.`,
			wantAmount: kopecksPtr(1200000),
			wantDate:   strPtr("2026-05-08"),
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractText(tc.text, now)
			assertDraftEqual(t, got, tc.wantAmount, tc.wantDate)
		})
	}
}

func TestExtractDraftRejectsAmbiguityNonTotalsAndInvalidData(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 6, 15, 12, 0, 0, 0, time.UTC)

	cases := []struct {
		name       string
		text       string
		wantAmount *domain.Kopecks
		wantDate   *string
	}{
		{
			name: "Item prices only without named total",
			text: `АЗС № 12
18.04.2026 10:15
АИ-95  40.00 л x 59.50 = 2 380.00
Омыватель 350.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-04-18"),
		},
		{
			name: "Motor oil brand TOTAL QUARTZ is not a receipt total",
			text: `АВТОМАГАЗИН
Дата: 10.05.2026
TOTAL QUARTZ 9000 5W-30 4L    3 800.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-10"),
		},
		{
			name: "Only subtotal, VAT, cash, and change",
			text: `АВТОСЕРВИС
Дата: 2026-05-10
Подытог: 5 000.00
В т.ч. НДС 20%: 833.33
Наличными: 6 000.00
Сдача: 1 000.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-10"),
		},
		{
			name: "Cropped estimate with only section subtotals",
			text: `ЗАКАЗ-НАРЯД № 19 от 04.04.2026
Итого работы: 4 500.00
Итого запчасти: 7 800.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-04-04"),
		},
		{
			name: "Following line is VAT, must not attach to bare ИТОГО",
			text: `ЧЕК
Дата: 04.04.2026
ИТОГО
В Т.Ч. НДС 20% 500.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-04-04"),
		},
		{
			name: "Following line is item description, must not attach to bare ИТОГО",
			text: `ЧЕК
Дата: 04.04.2026
ИТОГО
Масло моторное 2 500.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-04-04"),
		},
		{
			name: "Two conflicting Tier 2 totals (two receipts in one photo)",
			text: `ИТОГО: 3 200.00
---
ИТОГО: 1 850.00`,
			wantAmount: nil,
			wantDate:   nil,
		},
		{
			name: "Two conflicting Tier 1 totals",
			text: `ИТОГО К ОПЛАТЕ: 3 200.00
ВСЕГО К ОПЛАТЕ: 4 500.00`,
			wantAmount: nil,
			wantDate:   nil,
		},
		{
			name:       "Two conflicting amounts on the same total line",
			text:       `ИТОГО:   10 000.00   12 000.00`,
			wantAmount: nil,
			wantDate:   nil,
		},
		{
			name: "Mixed currencies USD and RUB across receipt",
			text: `AUTO PARTS
Date: 2026-05-01
Filter      $50.00
TOTAL       4 500.00 RUB`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Mixed currencies on total line",
			text: `Date: 2026-05-01
TOTAL: 100.00 EUR / 9 800.00 ₽`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Foreign-only currency USD is not converted to kopecks",
			text: `GARAGE SHOP
Date: 2026-05-01
TOTAL: $85.40`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Negative total amount rejected",
			text: `ВОЗВРАТ ПРИХОДА
Дата: 2026-05-01
ИТОГО: -3 200.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name:     "Unicode minus sign is negative",
			text:     "ИТОГ −3200.50\nДата: 18.04.2025",
			wantDate: strPtr("2025-04-18"),
		},
		{
			name:       "Two dates on one line are ambiguous",
			text:       "Дата: 18.04.2025 19.04.2025\nИТОГ 3200.50",
			wantAmount: kopecksPtr(320050),
		},
		{
			name: "Minus separated by a space preserves the negative payable total",
			text: "ИТОГО: 3 200,00\nК ОПЛАТЕ: - 500,00",
		},
		{
			name: "Minus separated by a nonbreaking space preserves negative split currency",
			text: "ИТОГО: −\u00a03 200 руб. 50 коп.",
		},
		{
			name: "Zero total amount rejected",
			text: `Дата: 2026-05-01
ИТОГО: 0.00`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Invalid 3-decimal total rejected",
			text: `Дата: 2026-05-01
ИТОГО: 3200.125`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Ambiguous bare comma-3-digit value rejected",
			text: `Дата: 2026-05-01
ИТОГО: 1,250`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Malformed double dot rejected",
			text: `Дата: 2026-05-01
ИТОГО: 3200..50`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Quantity-only Итого rejected",
			text: `Дата: 2026-05-01
ИТОГО: 42.50 л`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Fiscal INN number on total line rejected as implausibly large",
			text: `Дата: 2026-05-01
ИТОГО: 770708389312`,
			wantAmount: nil,
			wantDate:   strPtr("2026-05-01"),
		},
		{
			name: "Invalid calendar date rejected",
			text: `Дата: 31.02.2026
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Future date beyond plausibility window rejected",
			text: `Дата: 2030-05-01
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Historical date before 2000 rejected",
			text: `Основано 15.05.1998
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Conflicting dates across receipt leave date nil",
			text: `10.03.2026
12.03.2026
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Ambiguous numeric slash date not guessed",
			text: `Date: 04/05/2026
TOTAL: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Warranty and validity dates ignored",
			text: `Гарантия до 15.03.2026
Valid until 2026-05-01
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name: "Part article code resembling short date ignored",
			text: `Арт. 05.04.25
ИТОГО: 1 500.00`,
			wantAmount: kopecksPtr(150000),
			wantDate:   nil,
		},
		{
			name:       "Empty OCR text yields nil draft fields",
			text:       "   \n\t\n  ",
			wantAmount: nil,
			wantDate:   nil,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := ExtractText(tc.text, now)
			assertDraftEqual(t, got, tc.wantAmount, tc.wantDate)
		})
	}
}

func assertDraftEqual(t *testing.T, got Draft, wantAmount *domain.Kopecks, wantDate *string) {
	t.Helper()
	if (got.AmountKopecks == nil) != (wantAmount == nil) {
		t.Errorf("AmountKopecks = %v, want %v", fmtKopecks(got.AmountKopecks), fmtKopecks(wantAmount))
	} else if got.AmountKopecks != nil && *got.AmountKopecks != *wantAmount {
		t.Errorf("AmountKopecks = %d, want %d", *got.AmountKopecks, *wantAmount)
	}
	if (got.Date == nil) != (wantDate == nil) {
		t.Errorf("Date = %v, want %v", fmtStr(got.Date), fmtStr(wantDate))
	} else if got.Date != nil && *got.Date != *wantDate {
		t.Errorf("Date = %q, want %q", *got.Date, *wantDate)
	}
}

func fmtKopecks(k *domain.Kopecks) any {
	if k == nil {
		return nil
	}
	return *k
}

func fmtStr(s *string) any {
	if s == nil {
		return nil
	}
	return *s
}
