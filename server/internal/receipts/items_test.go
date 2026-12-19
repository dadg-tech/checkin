package receipts

import (
	"reflect"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestMixedReceiptItems(t *testing.T) {
	t.Parallel()
	liters := int64(42500)
	draft := ExtractText(`ООО "АЗС-СЕРВИС"
АЗС № 77
Режим работы 24/7
18.04.25 14:32
КАССОВЫЙ ЧЕК / ПРИХОД
1. АИ-95-К5 ЕВРО
42.50 л x 58.20             =2 473.50
НДС 20%                       412.25
2. KОФE капучино 0,3 л  2 шт. × 100,25 = 200,50
3. Жидкость стеклоомывателя 5л
1 * 349,99 =349,99
4. Товар X          10.00
ИТОГ                        =3033.99
В Т.Ч. НДС 20%               505.66
НАЛИЧНЫМИ                   4000.00
СДАЧА                        966.01
ФН 9960440300123456`, time.Now())
	assertDraftEqual(t, draft, kopecksPtr(303399), strPtr("2025-04-18"))
	want := []domain.ReceiptItem{
		{Name: "АИ-95-К5 ЕВРО", Amount: 247350, Category: domain.Fuel, LitersML: &liters},
		{Name: "KОФE капучино", Amount: 20050, Personal: true},
		{Name: "Жидкость стеклоомывателя", Amount: 34999, Category: domain.Other},
		{Name: "Товар X", Amount: 1000},
	}
	if !reflect.DeepEqual(draft.Items, want) {
		t.Errorf("items = %+v, want %+v", draft.Items, want)
	}
}

func TestMixedReceiptVariants(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		text   string
		fuel   domain.Kopecks
		liters int64
		total  *domain.Kopecks
	}{
		{"Бензин АИ-95 40 л 2400,50\nКофе 150,00\nОмывайка 350,00\nИтого 2900,50", 240050, 40000, kopecksPtr(290050)},
		{"Бензин 2400\nКофе 150\nОмывайка 350", 240000, 0, nil},
		{"Бензин 2400, кофе 150 и омывайка 350.", 240000, 0, nil},
		{"Бензин АИ-95\n40 лх 60,00 =2400,00\nКофе капучино 150,00\nОмывайка 5 л 350,00\nИТОГО 2900,00", 240000, 40000, kopecksPtr(290000)},
		{"Купил бензин 2 400,50, кофе 150 и омывайку 350", 240050, 0, nil},
		{"ДТ 2 400 ₽; латте 150 руб.; незамерзайка 350 р.", 240000, 0, nil},
		{"АИ 95 40,125 л = 2400\nАмерикано\n=150.00\nОмыватель: 350,00 ₽\nСКИДКА 50\nК ОПЛАТЕ 2850", 240000, 40125, kopecksPtr(285000)},
		{"Бензин 2400\nКофе 150\nОмывайка 350\nУпаковка - 10\nЧай −5\nЧай 1 шт\nКофе 2 х 55.00\nБонусы 100\nПодытог 2900\nБЕЗНАЛИЧНЫМИ 2900", 240000, 0, nil},
	} {
		t.Run(tc.text, func(t *testing.T) {
			draft := ExtractText(tc.text, time.Now())
			assertDraftEqual(t, draft, tc.total, nil)
			items := draft.Items
			if len(items) != 3 || items[0].Category != domain.Fuel || items[0].Amount != tc.fuel ||
				!items[1].Personal || items[1].Category != "" || items[1].Amount != 15000 ||
				items[2].Category != domain.Other || items[2].Amount != 35000 {
				t.Fatalf("unexpected receipt rows: %+v", items)
			}
			if tc.liters == 0 && items[0].LitersML != nil || tc.liters != 0 && (items[0].LitersML == nil || *items[0].LitersML != tc.liters) {
				t.Errorf("unexpected fuel volume: %v", items[0].LitersML)
			}
		})
	}
}

func TestReceiptIncompleteBreakdown(t *testing.T) {
	t.Parallel()
	partial := ExtractText("Бензин 2400, кофе 150 и омывайка", time.Now())
	if len(partial.Items) != 2 || !partial.NeedsReview {
		t.Fatalf("unpriced auto purchase must be reviewed: %+v", partial)
	}
	for _, text := range []string{
		"Бензин 2400\nКофе\nИТОГО 2550",
		"Бензин 2400\nКофе 15О,00\nИТОГО 2550",
		"Бензин 2400\nИТОГО 2550",
		"Бензин 2400\nКофе ???",
	} {
		draft := ExtractText(text, time.Now())
		if len(draft.Items) != 1 || draft.Items[0].Amount != 240000 || draft.Items[0].Category != domain.Fuel {
			t.Errorf("expected one fuel row for %q, got %+v", text, draft)
		}
	}
	for _, text := range []string{
		"Бензин\nКофе\nОмывайка\nИтого 2900",
		"Бензин, кофе и омывайка за 2900",
		"Купил бензин, кофе и омывайку.",
		"Кофе\nИтого 150",
	} {
		draft := ExtractText(text, time.Now())
		if len(draft.Items) != 0 || !draft.NeedsReview {
			t.Errorf("expected manual review of %q, got %+v", text, draft)
		}
	}
	draft := ExtractText(strings.Repeat("Кофе 200\n", MaxReceiptItems+1)+"Итого 10200", time.Now())
	if len(draft.Items) != MaxReceiptItems || draft.AmountKopecks == nil || *draft.AmountKopecks != 1020000 {
		t.Fatalf("expected first %d rows and original total, got %+v", MaxReceiptItems, draft)
	}
}

func TestReceiptPersonalOnlyAndRepeatedRows(t *testing.T) {
	t.Parallel()
	for _, n := range []int{1, 2, MaxReceiptItems} {
		draft := ExtractText(strings.Repeat("Кофе 150\n", n), time.Now())
		if len(draft.Items) != n {
			t.Fatalf("got %d personal items, want %d", len(draft.Items), n)
		}
		for _, item := range draft.Items {
			if !item.Personal || item.Category != "" || item.Amount != 15000 {
				t.Fatalf("unexpected personal item: %+v", item)
			}
		}
	}
}

func TestReceiptToothbrushIsNotServiceButWiperBladeIs(t *testing.T) {
	t.Parallel()
	now := time.Date(2025, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`Электронный чек
Платформа ОФД
Продавец: ООО "Автосервис Мотор"
Дата чека: 11.12.2025 10:05
1. Замена масла в двигателе       3 500,00
2. Зубная щетка                      200,00
3. Щетка стеклоочистителя             500,00
ИТОГО                               4 200,00
ФН 1234567890123456`, now)
	if draft.NeedsReview || len(draft.Items) != 3 {
		t.Fatalf("items = %+v, review=%v", draft.Items, draft.NeedsReview)
	}
	if draft.Items[0].Category != domain.Service || draft.Items[1].Category == domain.Service || draft.Items[2].Category != domain.Service {
		t.Fatalf("toothbrush/wiper categories = %+v", draft.Items)
	}
}

func TestReceiptUnitPriceLineIsNotItemTotal(t *testing.T) {
	t.Parallel()
	now := time.Date(2025, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`Электронный чек
Платформа ОФД
Продавец: ООО "Автомойка"
Дата чека: 13.12.2025 19:05
Комплексная мойка
Цена: 60 ₽
Сумма: 180,00 ₽
Итого: 180,00 ₽
ФН 1234567890123456`, now)
	if draft.NeedsReview || len(draft.Items) != 1 {
		t.Fatalf("items = %+v, review=%v", draft.Items, draft.NeedsReview)
	}
	if draft.Items[0].Amount != 18000 || draft.Items[0].Category != domain.Wash || draft.Items[0].Name != "Комплексная мойка" {
		t.Fatalf("unit price line was used as total: %+v", draft.Items[0])
	}
}

func TestReceiptPreservesStandaloneAndNonPurchaseFlows(t *testing.T) {
	t.Parallel()
	for _, text := range []string{
		"АЗС № 23\nАИ-95 35л 1800\nИТОГО 1800\nФД 23",
		"Замена масла в двигателе 3000 руб.\nМасляный фильтр 1200 руб.\nвчера",
		"Замена антифриза 1000\nАнтифриз 1500\nИтого 2500",
		"Работы\nПромывка 500\nЗапчасти\nАнтифриз 1500\nОмывайка 200\nИтого 2200",
		"ЗАКАЗ-НАРЯД № 31\nЗамена масла 500\nОмывайка 200\nИтого 700",
		"ДТ 1580\nКофе $2.00\nОмывайка 250\nИтого 1980",
		"Возврат прихода\nАИ-92 1250\nКапучино 150\nИтог 1400",
		"Бензин 40 л * 60.00\nИТОГ 2400",
		"Кофе − 100\nКофе -50\nКофе -1 250,00\nКофе 7.123\nКофе 0\nКофе 10%\nКофе 1000000000",
	} {
		if draft := ExtractText(text, time.Now()); len(draft.Items) != 0 || draft.NeedsReview {
			t.Errorf("unexpected rows for %q: %+v", text, draft)
		}
	}
}
