package domain

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestParsePartsCart(t *testing.T) {
	tests := []struct {
		label, text, brand, sku, name, url string
		store                              PartsStoreKind
		zone                               ServiceZone
		quantity, skipped                  int
		amount                             Kopecks
	}{
		{"spaced", "Exist\r\nMANN-FILTER HU 816 x Фильтр масляный 1 шт. 1\u202f450 ₽\r\nИтого 1 450 ₽", "MANN-FILTER", "HU 816 x", "Фильтр масляный", "", PartsStoreExist, "engine", 1, 2, 145000},
		{"pipe", "Autodoc\nАртикул Производитель Наименование Количество Цена\nATE | 13.0460-7294.2 | Колодки тормозные передние | 2 | 6 890,50", "ATE", "13.0460-7294.2", "Колодки тормозные передние", "", PartsStoreAutodoc, "brakes", 2, 2, 689050},
		{"tabs", "Emex\nSACHS\t3000 951 877\tКомплект сцепления\t1\t12 345", "SACHS", "3000 951 877", "Комплект сцепления", "", PartsStoreEmex, "transmission", 1, 1, 1234500},
		{"marketplace", "Ozon\nЗаказ №123\nЩётка стеклоочистителя\nБренд: Bosch\nАртикул Ozon: 987654321\n2 шт.\n1 289,90 ₽\nhttps://www.ozon.ru/product/987654321\nДоставка 0 ₽", "Bosch", "987654321", "Щётка стеклоочистителя", "https://www.ozon.ru/product/987654321", PartsStoreOzon, "body", 2, 3, 128990},
		{"receipt", "Wildberries\nНаименование: Лампа H7\nПроизводитель: OSRAM\nАртикул WB: 11223344\nКоличество: 3\nЦена: 200 руб.\nСкидка 10 ₽\nК оплате: 590 ₽", "OSRAM", "11223344", "Лампа H7", "", PartsStoreWildberries, "electrical", 3, 3, 20000},
		{"multiplication", "Свеча 2 × 1 299 ₽", "", "", "Свеча", "", PartsStoreGeneric, "engine", 2, 0, 129900},
		{"mapped columns", "Артикул | Производитель | Наименование | Цена | Количество\n13.0460-7294.2 | ATE | Колодки | 6 890,50 | 2", "ATE", "13.0460-7294.2", "Колодки", "", PartsStoreGeneric, "brakes", 2, 1, 689050},
		{"tire dimensions", "Шина 205 x 55 R16 4 шт. 6 000 ₽", "", "", "Шина 205 x 55 R16", "", PartsStoreGeneric, "wheels", 4, 0, 600000},
		{"blank lines within item", "Ozon\nЩётка стеклоочистителя\n\nАртикул Ozon: 123456\n\nПроизводитель: Bosch\n\n2 шт.\n\n200 ₽\n\nhttps://example.org/part", "Bosch", "123456", "Щётка стеклоочистителя", "https://example.org/part", PartsStoreOzon, "body", 2, 1, 20000},
		{"order summaries", "Фильтр 200 ₽\nСумма заказа: 999 ₽\nОбщая сумма: 999 ₽\nИтого к оплате: 999 ₽\nСтоимость доставки: 300 ₽", "", "", "Фильтр", "", PartsStoreGeneric, "engine", 1, 4, 20000},
	}
	for _, tt := range tests {
		t.Run(tt.label, func(t *testing.T) {
			got := ParsePartsCart(tt.text)
			if got.Store != tt.store || got.SkippedLines != tt.skipped || len(got.Items) != 1 {
				t.Fatalf("result = %+v", got)
			}
			p := got.Items[0]
			if p.ID != "1" || p.Store != tt.store || p.Manufacturer != tt.brand || p.SKU != tt.sku || p.Name != tt.name ||
				p.PurchaseURL != tt.url || p.Zone != tt.zone || p.Quantity != tt.quantity || p.AmountKopecks == nil || *p.AmountKopecks != tt.amount {
				t.Fatalf("part = %+v, want %+v", p, tt)
			}
		})
	}
}

func TestParsePartsCartLimitsAndSafety(t *testing.T) {
	got := ParsePartsCart("Название: " + strings.Repeat("я", 150) + "\nБренд: " + strings.Repeat("ж", 100) +
		"\nАртикул: VIN WBA12345678901234\nСсылка: https://user@emex.ru/part\n\n" +
		"Шина\nАртикул: " + strings.Repeat("X", 90) + "\nСсылка: http://example.org\n\n" +
		"Амортизатор задний 1 шт. 7 ₽\nhttps://example.org/" + strings.Repeat("x", 2048))
	if len(got.Items) != 3 {
		t.Fatalf("result = %+v", got)
	}
	first, second, third := got.Items[0], got.Items[1], got.Items[2]
	if first.SKU != "" || first.PurchaseURL != "" || utf8.RuneCountInString(first.Name) != 120 || utf8.RuneCountInString(first.Manufacturer) != 80 {
		t.Fatalf("wrong limits or unsafe fields: %+v", first)
	}
	if len(second.SKU) != 80 || second.PurchaseURL != "" || second.Zone != "wheels" || second.AmountKopecks != nil ||
		third.PurchaseURL != "" || third.Zone != "rear" {
		t.Fatalf("unexpected parts: %+v, %+v", second, third)
	}
}

func TestCartSKURejectsSeparatedVIN(t *testing.T) {
	for _, vin := range []string{"WBA 12345678901234", "WBA-1234567-8901234"} {
		got := ParsePartsCart("Колодки\nАртикул: " + vin)
		if len(got.Items) != 1 || got.Items[0].SKU != "" {
			t.Fatalf("VIN parsed as SKU: %+v", got)
		}
	}
}

func TestCartPurchaseURLPortRange(t *testing.T) {
	for _, port := range []string{"0", "65536", "", "abc", "1", "65535"} {
		url := "https://example.org:" + port + "/part"
		want := ""
		if port == "1" || port == "65535" {
			want = url
		}
		got := ParsePartsCart("Колодки\nАртикул: ABC123\n" + url)
		if len(got.Items) != 1 || got.Items[0].PurchaseURL != want {
			t.Errorf("port %q: result = %+v, want URL %q", port, got, want)
		}
	}
}

func TestParsePartsCartPreservesBrandFirstBoundaries(t *testing.T) {
	t.Parallel()
	raw := "Бренд: Bosch\nАртикул: A123\nНазвание: Фильтр масляный\nЦена: 1200 ₽\n\nБренд: ATE\nАртикул: B456\nНазвание: Колодки тормозные передние\nЦена: 4800 ₽"
	got := ParsePartsCart(raw)
	if len(got.Items) != 2 {
		t.Fatalf("got %d items, want 2: %+v", len(got.Items), got.Items)
	}
	if got.Items[0].Manufacturer != "Bosch" || got.Items[0].SKU != "A123" ||
		got.Items[1].Manufacturer != "ATE" || got.Items[1].SKU != "B456" {
		t.Fatalf("unexpected brand/sku boundaries: %+v", got.Items)
	}
}
