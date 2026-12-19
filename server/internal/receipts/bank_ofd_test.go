package receipts

import (
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestExtractSingleBankReceiptsAndSBP(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name     string
		text     string
		amount   domain.Kopecks
		date     string
		category domain.Category
		comment  string
	}{
		{
			name: "T-Bank fuel receipt",
			text: `Квитанция
Т-Банк
Дата операции: 10.12.2026 12:34
Дата формирования документа: 11.12.2026
Сумма операции: 2 350,40 ₽
Комиссия: 0,00 ₽
Получатель: TATNEFT AZS 147
Назначение платежа: Оплата топлива`,
			amount: 235040, date: "2026-12-10", category: domain.Fuel, comment: "Татнефть",
		},
		{
			name: "Sber wash receipt",
			text: `Сбербанк Онлайн
Чек по операции
Дата операции: 09.12.2026 18:20
Сумма операции: 1 200,00 ₽
Получатель: ООО "Автомойка Восход"
Назначение платежа: Оплата услуг автомойки`,
			amount: 120000, date: "2026-12-09", category: domain.Wash, comment: "Автомойка Восход",
		},
		{
			name: "Alfa-Bank SBP parking transfer",
			text: `Альфа-Банк
Квитанция о переводе
Дата операции: 08.12.2026
Сумма перевода: 850,00 ₽
Получатель: Пётр Петров
Назначение платежа: Оплата парковки`,
			amount: 85000, date: "2026-12-08", category: domain.Parking, comment: "Пётр Петров",
		},
		{
			name: "VTB receipt with fields on one line",
			text: `ВТБ Онлайн
Квитанция
Дата операции: 07.12.2026 09:15    Сумма операции: 4 300,00 ₽
Получатель: FIT SERVICE
Назначение платежа: Техническое обслуживание`,
			amount: 430000, date: "2026-12-07", category: domain.Service, comment: "FIT SERVICE",
		},
		{
			name: "Ozon Bank receipt",
			text: `Озон Банк
Чек по операции
Дата: 06.12.2026
Сумма: 3 100,00 ₽
Получатель: АЗС Газпромнефть
Назначение платежа: Бензин АИ-95`,
			amount: 310000, date: "2026-12-06", category: domain.Fuel, comment: "Газпромнефть",
		},
		{
			name: "Yandex Pay receipt",
			text: `Яндекс Пэй
Чек
Дата операции: 05.12.2026 20:05
Сумма платежа: 1 500,00 ₽
Получатель: Парковки России
Назначение платежа: Парковка`,
			amount: 150000, date: "2026-12-05", category: domain.Parking, comment: "Парковки России",
		},
		{
			name: "Raiffeisen receipt",
			text: `Райффайзен Банк
Квитанция
Дата операции: 04.12.2026
Сумма операции: 950,00 ₽
Получатель: Иван Сергеев
Назначение платежа: Оплата штрафа`,
			amount: 95000, date: "2026-12-04", category: domain.Other, comment: "Иван Сергеев",
		},
		{
			name: "standard SBP receipt",
			text: `Квитанция СБП
Система быстрых платежей
Дата операции: 03.12.2026 11:42
Сумма перевода: 2 000,00 ₽
Получатель: Анна Смирнова
Назначение платежа: Оплата ремонта двигателя`,
			amount: 200000, date: "2026-12-03", category: domain.Service, comment: "Анна Смирнова",
		},
		{
			name: "purpose falls back to comment when recipient is absent",
			text: `Тинькофф
Квитанция
Дата операции: 02.12.2026
Сумма операции: 700,00 ₽
Назначение платежа: Оплата мойки`,
			amount: 70000, date: "2026-12-02", category: domain.Wash, comment: "Оплата мойки",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			draft := ExtractText(tc.text, now)
			if draft.Kind != DocumentBankReceipt {
				t.Fatalf("kind = %q, want bank receipt", draft.Kind)
			}
			assertDraftEqual(t, draft, kopecksPtr(tc.amount), strPtr(tc.date))
			if draft.Category != tc.category {
				t.Errorf("category = %q, want %q", draft.Category, tc.category)
			}
			if !strings.Contains(draft.Comment, tc.comment) {
				t.Errorf("comment = %q, want %q", draft.Comment, tc.comment)
			}
			if len(draft.Items) != 0 || draft.NeedsReview {
				t.Errorf("bank receipt produced items: %+v review=%v", draft.Items, draft.NeedsReview)
			}
		})
	}
}

func TestExtractOFDFuelReceipts(t *testing.T) {
	t.Parallel()
	now := time.Date(2025, 12, 15, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name   string
		text   string
		seller string
		amount domain.Kopecks
		date   string
		grade  string
		liters int64
	}{
		{
			name: "Taxcom OFD fuel receipt with multiline item",
			text: `Кассовый чек № 12345
ООО "АЗС Ромашка"
Пользователь: ООО "АЗС Ромашка"
Место расчетов: АЗС № 7
ИНН 7700000000
Дата и время: 10.12.2025 14:32
Смена № 12
Чек № 123
Приход
1. АИ-95-К5 ЕВРО
   42.50 л x 58.20             =2 473.50
В т.ч. НДС 20%                  412.25
ИТОГ                            =2 473.50
Безналичными                    2 473.50
ФН 9960440300123456
ФД 123456
ОФД: ООО "Такском"`,
			seller: "АЗС Ромашка", amount: 247350, date: "2025-12-10", grade: "АИ-95-К5 ЕВРО", liters: 42500,
		},
		{
			name: "Yandex Zapravki fuel receipt",
			text: `Яндекс Заправки
Чек об оплате
АЗС «Лукойл» № 12
Дата: 12.12.2025 08:15
АИ-92 35,00 л x 54,90 = 1 921,50
ИТОГО 1 921,50`,
			seller: "Лукойл", amount: 192150, date: "2025-12-12", grade: "АИ-92", liters: 35000,
		},
		{
			name: "First OFD receipt with labeled quantity and price lines",
			text: `Первый ОФД
Электронный чек
Продавец: ООО "Нефть Сервис"
Пользователь: ООО "Нефть Сервис"
Дата чека: 13.12.2025 19:05
ДТ
35,00 л
Цена: 65,90 ₽/л
Сумма: 2 306,50 ₽
Итого: 2 306,50 ₽
ФН 1234567890123456`,
			seller: "Нефть Сервис", amount: 230650, date: "2025-12-13", grade: "ДТ", liters: 35000,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			draft := ExtractText(tc.text, now)
			if draft.Kind != DocumentOFDReceipt {
				t.Fatalf("kind = %q, want OFD receipt", draft.Kind)
			}
			assertDraftEqual(t, draft, kopecksPtr(tc.amount), strPtr(tc.date))
			if !strings.Contains(draft.Comment, tc.seller) {
				t.Errorf("comment = %q, want seller %q", draft.Comment, tc.seller)
			}
			if draft.Category != domain.Fuel {
				t.Errorf("category = %q, want fuel", draft.Category)
			}
			if draft.LitersML == nil || *draft.LitersML != tc.liters {
				t.Errorf("liters = %v, want %d ml", draft.LitersML, tc.liters)
			}
			if len(draft.Items) != 1 || draft.Items[0].Category != domain.Fuel ||
				draft.Items[0].Amount != tc.amount || draft.Items[0].LitersML == nil || *draft.Items[0].LitersML != tc.liters ||
				!strings.Contains(draft.Items[0].Name, tc.grade) {
				t.Errorf("items = %+v, want fuel item %q", draft.Items, tc.grade)
			}
		})
	}
}

func TestExtractOFDServiceReceiptItems(t *testing.T) {
	t.Parallel()
	now := time.Date(2025, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`Электронный чек
Платформа ОФД
Продавец: ООО "Автосервис Мотор"
Адрес: г. Москва, ул. Тестовая, 1
Дата чека: 11.12.2025 10:05
1. Замена масла в двигателе       3 500,00
2. Масло моторное 5W-30 4 л       2 800,00
3. Фильтр масляный                  900,00
ИТОГО                               7 200,00
ФН 1234567890123456`, now)
	if draft.Kind != DocumentOFDReceipt {
		t.Fatalf("kind = %q, want OFD receipt", draft.Kind)
	}
	assertDraftEqual(t, draft, kopecksPtr(720000), strPtr("2025-12-11"))
	if draft.Category != domain.Service || !strings.Contains(draft.Comment, "Автосервис Мотор") {
		t.Fatalf("service hints = category %q comment %q", draft.Category, draft.Comment)
	}
	if draft.NeedsReview || len(draft.Items) != 3 {
		t.Fatalf("service items = %+v, review=%v", draft.Items, draft.NeedsReview)
	}
	want := []struct {
		name   string
		amount domain.Kopecks
	}{
		{"Замена масла в двигателе", 350000},
		{"Масло моторное 5W-30", 280000},
		{"Фильтр масляный", 90000},
	}
	for i, item := range want {
		if draft.Items[i].Name != item.name || draft.Items[i].Amount != item.amount || draft.Items[i].Category != domain.Service {
			t.Errorf("item %d = %+v, want %q %d service", i, draft.Items[i], item.name, item.amount)
		}
	}
}

func TestExtractBankSplitKopecksOnDateLine(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`ВТБ Онлайн
Квитанция
Дата операции: 07.12.2026    Сумма операции: 950 руб. 45 коп.
Получатель: ООО "Автомойка Восход"
Назначение платежа: Оплата услуг автомойки`, now)
	if draft.Kind != DocumentBankReceipt || draft.AmountKopecks == nil || *draft.AmountKopecks != 95045 {
		t.Fatalf("split kopecks draft = %+v", draft)
	}
	if draft.Date == nil || *draft.Date != "2026-12-07" || draft.Category != domain.Wash {
		t.Fatalf("split kopecks date/category = %+v", draft)
	}
}

func TestExtractRejectsRefundsAndNegativeBankAmounts(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	cases := []struct {
		name string
		text string
	}{
		{
			name: "bank refund",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Возврат покупки
Сумма операции: 950,00 ₽
Получатель: Автомойка Восход`,
		},
		{
			name: "negative ascii bank amount",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Сумма: -950,00 ₽
Получатель: Автомойка Восход`,
		},
		{
			name: "negative unicode minus bank amount",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Сумма: −950,00 ₽
Получатель: Автомойка Восход`,
		},
		{
			name: "fiscal refund receipt",
			text: `Кассовый чек
Платформа ОФД
Возврат прихода
Дата чека: 10.12.2026 12:34
АИ-95 40,00 л
ИТОГО 2 400,00 ₽
ФН 9960440300123456`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			draft := ExtractText(tc.text, now)
			if !draft.Rejected || draft.AmountKopecks != nil || len(draft.Items) != 0 {
				t.Fatalf("refund draft = %+v, want rejected with no amount", draft)
			}
		})
	}
}

func TestFindFuelInLinesDoesNotBorrowNeighborVolume(t *testing.T) {
	t.Parallel()
	found, ml, ok := findFuelInLines([]string{"АИ-95", "Канистра 20 л", "ИТОГО 1 000,00"})
	if !found || !ok || ml != nil {
		t.Fatalf("neighbor volume borrowed: found=%v ml=%v ok=%v", found, ml, ok)
	}
	found, ml, ok = findFuelInLines([]string{"ДТ", "Количество: 35,00 л", "Цена: 65,90 ₽/л"})
	if !found || !ok || ml == nil || *ml != 35000 {
		t.Fatalf("labeled quantity not read: found=%v ml=%v ok=%v", found, ml, ok)
	}
	found, ml, ok = findFuelInLines([]string{"1. АИ-95-К5 ЕВРО", "42.50 л x 58.20 = 2 473.50"})
	if !found || !ok || ml == nil || *ml != 42500 {
		t.Fatalf("fuel calculation line not read: found=%v ml=%v ok=%v", found, ml, ok)
	}
}

func TestSingleBankReceiptIsNotAStatementHeader(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`Т-Банк
Квитанция
Дата операции: 10.12.2026 12:34
Сумма операции: 2 350,40 ₽
Получатель: Автомойка Восход`, now)
	if draft.AmountKopecks == nil || *draft.AmountKopecks != 235040 || draft.Date == nil || *draft.Date != "2026-12-10" {
		t.Fatalf("single receipt draft = %+v", draft)
	}
	if draft.Category != domain.Wash {
		t.Fatalf("single receipt category = %q, want wash", draft.Category)
	}
	statement := ExtractText(`Выписка по счёту
Период: 01.12.2026 - 31.12.2026
Дата операции;Дата платежа;Сумма;Описание
01.12.2026;01.12.2026;1 200,00;Покупка
ИТОГО 1 200,00`, now)
	if statement.Kind != DocumentGeneric {
		t.Fatalf("statement unexpectedly parsed as %q", statement.Kind)
	}
}

func TestCategoryHintDoesNotMatchDieselInsideConfirmationWord(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	draft := ExtractText(`СберБанк Онлайн
Подтверждение операции
Статус: Подтвержден
Дата операции: 10.12.2026 12:34
Сумма операции: 1 200,00 ₽
Получатель: ООО Восход
Назначение платежа: Оплата мойки`, now)
	if draft.Category != domain.Wash {
		t.Fatalf("confirmation receipt category = %q, want wash", draft.Category)
	}
	if cat := categoryHint("Оплата ДТ-Евро на кассе"); cat != domain.Fuel {
		t.Fatalf("standalone ДТ category = %q, want fuel", cat)
	}
}
