package domain

import (
	"fmt"
	"math/big"
	"strings"
	"testing"
	"unicode"
	"unicode/utf8"
)

// exactKopecks reads a decimal amount independently of the parser under test.
func exactKopecks(raw string) (int64, bool) {
	cleaned := strings.TrimSpace(strings.TrimSuffix(strings.TrimSpace(raw), "₽"))
	cleaned = strings.Map(func(r rune) rune {
		switch {
		case unicode.IsSpace(r), r == '_':
			return -1
		case r == ',':
			return '.'
		}
		return r
	}, cleaned)
	value, ok := new(big.Rat).SetString(cleaned)
	if !ok {
		return 0, false
	}
	value.Mul(value, big.NewRat(100, 1))
	return value.Num().Int64(), value.IsInt() && value.Num().IsInt64()
}

func FuzzParseRublesToKopecks(f *testing.F) {
	for _, seed := range []string{"1 234,56 ₽", "0,01", ".5", "5.", "92233720368547758.07", "1_000", "1e3", "-1", "１２"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, raw string) {
		got, err := ParseRublesToKopecks(raw)
		if err != nil {
			return
		}
		want, ok := exactKopecks(raw)
		if !ok || int64(got) != want || got <= 0 {
			t.Fatalf("%q = %d kopecks, want %d (%t)", raw, got, want, ok)
		}
	})
}

func FuzzRublesNotations(f *testing.F) {
	for _, seed := range []int64{1, 10, 99, 100, 123456, 100_000_000_00} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, kopecks int64) {
		if kopecks <= 0 {
			return
		}
		plain := fmt.Sprintf("%d.%02d", kopecks/100, kopecks%100)
		for _, raw := range []string{plain, strings.Replace(plain, ".", ",", 1), " " + plain + " ₽"} {
			if got, err := ParseRublesToKopecks(raw); err != nil || int64(got) != kopecks {
				t.Fatalf("%q = %d, %v, want %d", raw, got, err, kopecks)
			}
		}
		if got, err := ParseAutomationRubles(plain); err == nil && int64(got) != kopecks {
			t.Fatalf("automation %q = %d, want %d", plain, got, kopecks)
		}
	})
}

func FuzzParsePartsCart(f *testing.F) {
	for _, seed := range []string{
		"MANN W 712/95 Фильтр масляный 2 x 1 250,50 ₽",
		"Наименование | Артикул | Бренд | Кол-во | Цена\nКолодки | 34116 | BMW | 2 | 5 100",
		"Товар: Свеча\nАртикул: ABC-1\nКоличество: 4\nЦена: 990 руб\nhttps://exist.ru/x",
		"\r\n\t|\x00\xff", "Масло 5W-30 0 ₽",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, input string) {
		if len(input) > 4096 {
			return
		}
		result := ParsePartsCart(input)
		for i, item := range result.Items {
			if item.ID != fmt.Sprint(i+1) || item.Quantity < 1 || item.Quantity > 1_000_000 ||
				item.AmountKopecks != nil && *item.AmountKopecks < 0 {
				t.Fatalf("%q gave invalid item %+v", input, item)
			}
			if utf8.RuneCountInString(item.Name) > 120 || utf8.RuneCountInString(item.SKU) > 80 ||
				utf8.RuneCountInString(item.Manufacturer) > 80 {
				t.Fatalf("%q exceeded a text limit: %+v", input, item)
			}
			if item.PurchaseURL != "" && !strings.HasPrefix(item.PurchaseURL, "https://") {
				t.Fatalf("%q kept an unsafe link %q", input, item.PurchaseURL)
			}
		}
		if strings.Contains(input, "\r") {
			return
		}
		windows := ParsePartsCart(strings.ReplaceAll(input, "\n", "\r\n"))
		if fmt.Sprintf("%+v", stripAmounts(windows)) != fmt.Sprintf("%+v", stripAmounts(result)) {
			t.Fatalf("%q depends on line endings", input)
		}
	})
}

func stripAmounts(result PartsCartResult) []string {
	out := []string{string(result.Store), fmt.Sprint(result.SkippedLines)}
	for _, item := range result.Items {
		amount := int64(-1)
		if item.AmountKopecks != nil {
			amount = int64(*item.AmountKopecks)
		}
		item.AmountKopecks = nil
		out = append(out, fmt.Sprintf("%+v %d", item, amount))
	}
	return out
}
