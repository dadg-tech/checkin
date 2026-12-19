package inboundemail

import (
	"errors"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestParseReceiptEmails(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)

	cases := []struct {
		name     string
		message  Message
		date     string
		amount   domain.Kopecks
		category domain.Category
		source   string
		merchant string
		liters   int64
	}{
		{
			name: "yandex fuel",
			message: Message{
				To: "chk-abc@in.garage.example", From: "Яндекс Заправки <noreply@yandex.example>",
				Subject: "Чек за заправку",
				Text:    "Яндекс Заправки\nАЗС Татнефть\nДата: 15.12.2026 18:40\nАИ-95\n42,5 л\nСумма: 2 550,50 ₽",
			},
			date: "2026-12-15", amount: 255050, category: domain.Fuel, source: "Яндекс Заправки",
			merchant: "Татнефть", liters: 42500,
		},
		{
			name: "platform ofd html",
			message: Message{
				To: "chk-abc@in.garage.example", From: "noreply@platformaofd.ru",
				Subject: "Кассовый чек",
				HTML:    `<html><body><h1>Платформа ОФД</h1><p>Продавец: ООО «Автомойка Блеск»</p><p>Кассовый чек от 14.12.2026</p><p>Мойка комплексная</p><p>ИТОГО: 1 900,00 руб.</p></body></html>`,
			},
			date: "2026-12-14", amount: 190000, category: domain.Wash, source: "Платформа ОФД",
			merchant: "ООО «Автомойка Блеск»",
		},
		{
			name: "taxcom autodoc",
			message: Message{
				To: "chk-abc@in.garage.example", From: "AutoDoc <mail@autodoc.example>",
				Subject: "Чек AutoDoc заказ 777",
				Text:    "Такском\nAutoDoc\nДата 2026-12-13\nОплачено 4 320 руб\nСумма: 4 320,00",
			},
			date: "2026-12-13", amount: 432000, category: domain.Service, source: "Такском",
			merchant: "AutoDoc",
		},
		{
			name: "kontur first ofd tires",
			message: Message{
				To: "chk-abc@in.garage.example", From: "Первый ОФД <noreply@1-ofd.ru>",
				Subject: "Кассовый чек",
				Text:    "Первый ОФД\nПродавец: ИП Иванов\nКомплект шин\n14 декабря 2026\nИтого 32 000 ₽",
			},
			date: "2026-12-14", amount: 3200000, category: domain.TireExpense, source: "Первый ОФД",
			merchant: "ИП Иванов",
		},
		{
			name: "avtodor and no date fallback",
			message: Message{
				To: "chk-abc@in.garage.example", From: "Автодор <noreply@avtodor.example>",
				Subject: "Оплата проезда",
				Text:    "Автодор\nПлата за проезд\nСумма 500 ₽",
			},
			date: "2026-12-16", amount: 50000, category: domain.Other, source: "Автодор",
			merchant: "Автодор",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := Parse(tc.message, today)
			if err != nil {
				t.Fatal(err)
			}
			if got.Date != tc.date || got.AmountKopecks != tc.amount || got.Category != tc.category ||
				got.SourceLabel != tc.source || got.Merchant != tc.merchant || got.Comment == "" {
				t.Fatalf("parsed = %+v", got)
			}
			if tc.liters == 0 && got.LitersMilli != nil {
				t.Fatalf("unexpected liters: %d", *got.LitersMilli)
			}
			if tc.liters != 0 && (got.LitersMilli == nil || *got.LitersMilli != tc.liters) {
				t.Fatalf("liters = %v, want %d", got.LitersMilli, tc.liters)
			}
		})
	}
}

func TestParseRejectsForeignCurrencyAndGarbage(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	for _, msg := range []Message{
		{Subject: "Receipt", Text: "Total: 25.50 USD"},
		{Subject: "Оплата", Text: "Сумма: 100 €"},
		{Subject: "Spam", Text: "Скидки только сегодня, переходите по ссылке"},
		{Subject: "НДС", Text: "Сумма НДС 100,00"},
	} {
		_, err := Parse(msg, today)
		if !errors.Is(err, ErrForeignCurrency) && !errors.Is(err, ErrNoAmount) {
			t.Fatalf("message %q returned %v", msg.Text, err)
		}
	}
}

func TestParseRejectsRefunds(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	for _, msg := range []Message{
		{Subject: "Возврат прихода", Text: "АЗС Лукойл\nВозврат прихода\nСумма: 1 000 ₽"},
		{Subject: "Refund receipt", Text: "Refund\nTotal: 20.00"},
		{Subject: "Чек", Text: "Мойка\nИтого: -500,00 ₽"},
		{Subject: "Чек", Text: "Мойка\nСумма: -1 000 ₽"},
	} {
		if _, err := Parse(msg, today); !errors.Is(err, ErrRefund) {
			t.Fatalf("refund message %q returned %v", msg.Text, err)
		}
	}
}

func TestParseRejectsAllForeignCurrenciesAroundAmount(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	for _, text := range []string{
		"Total: 25.50 CAD", "Total: 25.50 AUD", "Total: 25.50 CHF",
		"Total: 25.50 GBP", "Total: 25.50 EUR", "Total: 25.50 USD",
		"Сумма: 25 000 KZT", "Сумма: 25 BYN", "Сумма: 25 TRY",
		"Total: 25 AED", "Total: 25 CNY", "Total: 25 JPY",
		"Цена 25 долларов", "Цена 25 евро", "Стоимость 25 лир",
	} {
		if _, err := Parse(Message{Subject: "Receipt", Text: text}, today); !errors.Is(err, ErrForeignCurrency) {
			t.Fatalf("currency message %q returned %v", text, err)
		}
	}
	for _, text := range []string{
		"Сумма: 1 000 ₽", "Итого: 1 000 руб.", "Оплачено 1 000 рублей",
	} {
		if _, err := Parse(Message{Subject: "Чек", Text: text}, today); err != nil {
			t.Fatalf("rubles message %q returned %v", text, err)
		}
	}
}

func TestParseFutureDateLitersAndHTMLFallback(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	future, err := Parse(Message{Subject: "Чек", Text: "Дата: 18.12.2026\nСумма: 500 ₽"}, today)
	if err != nil || future.Date != "2026-12-16" {
		t.Fatalf("future date parse = %+v, %v", future, err)
	}
	tomorrow, err := Parse(Message{Subject: "Чек", Text: "Дата: 17.12.2026\nСумма: 500 ₽"}, today)
	if err != nil || tomorrow.Date != "2026-12-17" {
		t.Fatalf("tomorrow date parse = %+v, %v", tomorrow, err)
	}
	pieces, err := Parse(Message{
		Subject: "Чек",
		Text:    "АЗС Лукойл\nАИ-95\nКоличество: 1 шт.\nСумма: 5 000 ₽",
	}, today)
	if err != nil || pieces.Category != domain.Fuel || pieces.LitersMilli != nil {
		t.Fatalf("pieces liters = %+v, %v", pieces, err)
	}
	liters, err := Parse(Message{
		Subject: "Чек",
		Text:    "АЗС Лукойл\nАИ-95\nКоличество: 42 л\nСумма: 5 000 ₽",
	}, today)
	if err != nil || liters.LitersMilli == nil || *liters.LitersMilli != 42000 {
		t.Fatalf("explicit liters = %+v, %v", liters, err)
	}
	fallback, err := Parse(Message{
		Subject: "Кассовый чек",
		Text:    "Платформа ОФД\nПисьмо в формате HTML",
		HTML: `<html><body><p>Платформа ОФД</p><p>Продавец: ООО Ромашка</p>` +
			`<p>Дата: 15.12.2026</p><p>АИ-95 30 л</p><p>ИТОГО: 1 500,00 ₽</p></body></html>`,
	}, today)
	if err != nil || fallback.AmountKopecks != 150000 || fallback.Date != "2026-12-15" ||
		fallback.Merchant != "ООО Ромашка" || fallback.LitersMilli == nil || *fallback.LitersMilli != 30000 {
		t.Fatalf("html fallback = %+v, %v", fallback, err)
	}
}

func TestForwardingConfirmationExtractsOnlyCode(t *testing.T) {
	t.Parallel()
	code, ok := ForwardingConfirmation(Message{
		From:    "Gmail Team <forwarding-noreply@google.com>",
		Subject: "Gmail Forwarding Confirmation",
		HTML:    `<script>alert(1)</script><p>Confirmation code: 123456789</p>`,
	})
	if !ok || code != "123456789" {
		t.Fatalf("confirmation = %q, %v", code, ok)
	}
	if _, ok := ForwardingConfirmation(Message{From: "noreply@ofd.test", Text: "Confirmation code: 1"}); ok {
		t.Fatal("non-Google sender treated as confirmation")
	}
	if code, ok := ForwardingConfirmation(Message{
		From: "mail-noreply@google.com", Subject: "Подтверждение пересылки", Text: "Код подтверждения: 555777",
	}); !ok || code != "555777" {
		t.Fatalf("localized confirmation = %q, %v", code, ok)
	}
}

func TestParsePrefersAuthoritativeTotalAndIgnoresReturnPolicy(t *testing.T) {
	t.Parallel()
	today := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)

	multi, err := Parse(Message{
		Subject: "Кассовый чек",
		Text: "Приход\n" +
			"Фильтр масляный\nСумма: 500,00 ₽\n" +
			"Масло моторное\nСумма: 1500,00 ₽\n" +
			"ИТОГО: 2000,00 ₽\n" +
			"Возврат товара возможен в течение 14 дней",
	}, today)
	if err != nil {
		t.Fatalf("multi-item receipt with return policy failed: %v", err)
	}
	if multi.AmountKopecks != 200000 {
		t.Fatalf("amount = %d, want 200000", multi.AmountKopecks)
	}

	discounted, err := Parse(Message{
		Subject: "Кассовый чек",
		Text: "Приход\n" +
			"Мойка комплексная\n" +
			"Скидка: -100 руб.\n" +
			"Итого: 900 руб.",
	}, today)
	if err != nil {
		t.Fatalf("discounted purchase failed: %v", err)
	}
	if discounted.AmountKopecks != 90000 {
		t.Fatalf("discounted amount = %d, want 90000", discounted.AmountKopecks)
	}
}
