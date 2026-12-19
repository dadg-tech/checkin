package banknotice

import (
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestNotificationPurchases(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		raw      string
		amount   domain.Kopecks
		name     string
		category domain.Category
		date     string
	}{
		{"VISA0000 10.12.26 12:00 покупка 2850.50р TATNEFT AZS 147 Баланс: 6210.35р", 285050, "Татнефть", domain.Fuel, "2026-12-10"},
		{"MIR-0000 01:04 покупка LUKOIL 2300р Баланс: 7540.20р 900", 230000, "Лукойл", domain.Fuel, ""},
		{"Покупка, карта *0000. 2350,40 RUB. TATNEFT. Доступно 9000,07 RUB", 235040, "Татнефть", domain.Fuel, ""},
		{"Т-Банк\nПокупка, карта *0000.\n4 300 RUB.\nFIT SERVICE.\nДоступно 123,5 RUB", 430000, "FIT SERVICE", domain.Service, ""},
		{"Покупка *0000: 1 100 RUR в AVTODOR Баланс: 18 196,96 RUR", 110000, "Автодор", domain.Parking, ""},
		{"Альфа-Банк. Покупка *0000: 780,2 RUR в SELENA Баланс: 2300 RUR", 78020, "SELENA", "", ""},
		{"Оплата СБП 870 ₽ FIT SERVICE", 87000, "FIT SERVICE", domain.Service, ""},
		{"МИР *0000. Баланс 18 420 ₽. Покупка 2 350,40 ₽ АЗС ЛУКОЙЛ", 235040, "Лукойл", domain.Fuel, ""},
		{"Оплата СБП 1 700,10 ₽ FIT SERVICE Остаток 6 000,45 ₽", 170010, "FIT SERVICE", domain.Service, ""},
		{"Сбербанк. Списано 500 руб. АЗС Газпромнефть 28.11.2026", 50000, "Газпромнефть", domain.Fuel, "2026-11-28"},
		{"Т-Банк −850 ₽ Феникс. Карта •1234", 85000, "Феникс", "", ""},
		{"VISA1234 2026-12-10 20:15 Оплачено 3850 руб. LUKOIL MCC 5541", 385000, "Лукойл", domain.Fuel, "2026-12-10"},
		{"Покупка, карта Black *0013. 310,50 RUB. Мойка 24. Доступно 2200 RUB", 31050, "Мойка 24", "", ""},
	} {
		date := tc.date
		if date == "" {
			date = "2026-12-11"
		}
		want := Notice{Kind: Purchase, Amount: tc.amount, Merchant: tc.name, Category: tc.category, Date: date}
		if got := Parse(tc.raw, now); got != want {
			t.Errorf("%q got %+v, want %+v", tc.raw, got, want)
		}
	}
}

func TestNotificationRouting(t *testing.T) {
	t.Parallel()
	for kind, inputs := range map[Kind][]string{
		Ordinary: {
			"мойка 900", "бензин 3200, 42 л, 84200 км", "Привет", "замена масла 2500 ₽", "42 л", "отмена", "Скрипит при торможении",
			"КАССОВЫЙ ЧЕК\nИтого 4200 ₽\nОплата картой", "ФН 9960440300123456", "РН ККТ 1234567890098765",
			"Сбербанк\nКассовый чек\nИТОГ 2500\nОплата картой MIR0044",
		},
		Statement: {"Справка о движении средств", "Выписка по дебетовой карте", "Дата операции;Дата платежа;Сумма;Описание"},
		Skip: {
			"Резерв суммы. Покупка 2500 ₽ LUKOIL",
			"Возврат 2200 ₽ АЗС ЛУКОЙЛ",
			"Отказ. Покупка 2200 ₽ АЗС ЛУКОЙЛ",
			"Перевод СБП 850 ₽ Получатель А. Т.",
			"−850 ₽ СБП Иван П.",
			"−850 ₽ Пётр А.",
			"Списание 1800 ₽ по номеру телефона",
			"Покупка 3200 ₽ LUKOIL. Код подтверждения XXXX",
			"Никому не сообщайте код 324345",
			"Сбер. Зачисление 3500 ₽ Баланс 5000 ₽",
			"Покупка 900 руб. отклонена",
			"Код: 003322",
			"123456 — ваш код",
			"Покупка 1200 ₽ TATNEFT. В ожидании подтверждения",
			"Перевод СБП 930 Павел",
			"Покупка 950 руб. Карта 1234 5678 1111 0000",
		},
		Clarify: {
			"Покупка *0000: сумма скрыта RUR в TATNEFT Баланс: 19000 RUR",
			"Покупка 900 ₽ FIT SERVICE 1800 ₽ Баланс 6200 ₽",
			"Покупка, карта *0000. 900 RUB. Доступно 6200 RUB",
			"Покупка 900 ₽ TATNEFT Баланс 6200 ₽. Покупка 500 ₽ LUKOIL",
			"Покупка, карта *0000. 10 USD. FIT SERVICE. Доступно 6200 RUB",
			"MIR-0000 01:04 покупка TATNEFT AZS 147 850р Баланс: 3700р",
			"Покупка 1200 руб. TEST 79111234",
			"Карта ***2345. Баланс 310,50 руб.",
			"Покупка 09.13.26 500 RUB Альфа",
			"Покупка ЛУКОЙЛ 123,456 ₽",
			"Покупка 1.234 ₽ TATNEFT",
			"25:03 Покупка 200 ₽ ЛУКОЙЛ",
			"200 ₽ ЛУКОЙЛ Покупка 900 ₽ TATNEFT",
			"09:01 Покупка 950 ₽ АЗС 10:15",
			"Баланс 9000",
			"Покупка 1200 RUB АЗС 345 USD",
		},
	} {
		for _, raw := range inputs {
			if got := Parse(raw, time.Now()); got != (Notice{Kind: kind}) {
				t.Errorf("%q got %+v, want kind %v with no private fields", raw, got, kind)
			}
		}
	}
}

func TestStatementMultilineHeaders(t *testing.T) {
	t.Parallel()
	if !IsStatement("Дата операции\nСумма\nОписание\n01.12.2026\n1 200,00\nПокупка") {
		t.Fatal("multiline statement headers were not recognized")
	}
	if IsStatement("Квитанция\nТ-Банк\nДата операции\nСумма\nОписание\n10.12.2026\n2 350,40 ₽") {
		t.Fatal("single bank receipt with multiline labels was treated as a statement")
	}
}

func TestForwardedBankFormats(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	for _, raw := range []string{
		"ВТБ Онлайн\nОплата 1 250,50 ₽\nМойка 24\n4276 **** 1234\nДоступный остаток 50 000 ₽",
		"Сбербанк\nПокупка МИР-1234: 1 250,50 ₽ Мойка 24\nОстаток 50 000 ₽",
		"Альфа-Банк\nСписано *1234: 1 250,50 ₽ Мойка 24\nДоступно 50 000 ₽",
		"Т-Банк\nПокупка Black *1234: 1 250,50 ₽ Мойка 24\nБаланс 50 000 ₽",
	} {
		want := Notice{Kind: Purchase, Amount: 125050, Merchant: "Мойка 24", Date: "2026-12-11"}
		if got := Parse(raw, now); got != want {
			t.Errorf("purchase = %+v, want %+v", got, want)
		}
	}
}
