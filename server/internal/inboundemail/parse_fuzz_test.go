package inboundemail

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

var fuzzToday = time.Date(2026, 12, 30, 0, 0, 0, 0, time.UTC)

func grouped(rubles int64, separator string) string {
	digits := fmt.Sprint(rubles)
	for i := len(digits) - 3; i > 0; i -= 3 {
		digits = digits[:i] + separator + digits[i:]
	}
	return digits
}

func FuzzEmailAmountNotations(f *testing.F) {
	for _, seed := range []int64{1, 150_000, 123_456, 100_000_00, maxReceiptKopecks} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, kopecks int64) {
		if kopecks <= 0 || kopecks > maxReceiptKopecks {
			return
		}
		rubles, cents := kopecks/100, fmt.Sprintf("%02d", kopecks%100)
		for _, amount := range []string{
			fmt.Sprint(rubles) + "." + cents, fmt.Sprint(rubles) + "," + cents,
			grouped(rubles, " ") + "," + cents, grouped(rubles, "\u00a0") + "." + cents,
			grouped(rubles, "  ") + "," + cents, grouped(rubles, "\t") + "," + cents,
			grouped(rubles, ".") + "," + cents, grouped(rubles, ",") + "." + cents,
		} {
			// Text after the total must not become part of it.
			for _, tail := range []string{"", " ₽", " 12:30", " 2 шт", " 30.12.2026"} {
				receipt, err := Parse(Message{Text: "Чек\nИтого: " + amount + tail}, fuzzToday)
				if err != nil || int64(receipt.AmountKopecks) != kopecks {
					t.Fatalf("%q = %d, %v, want %d", amount+tail, receipt.AmountKopecks, err, kopecks)
				}
			}
			for _, head := range []string{"Карта 1234 ", "12:30 ", "30.12.2026 "} {
				receipt, err := Parse(Message{Text: "Чек\n" + head + amount + " ₽"}, fuzzToday)
				if err != nil || int64(receipt.AmountKopecks) != kopecks {
					t.Fatalf("%q = %d, %v, want %d", head+amount, receipt.AmountKopecks, err, kopecks)
				}
			}
		}
	})
}

func FuzzParseEmail(f *testing.F) {
	f.Add("Чек", "АИ-95 Объём: 40,5 л\nИтого: 2 434,05 ₽\n01.12.2026", "")
	f.Add("", "", "<p>К оплате</p><b>1500 руб.</b> 5 января 2026")
	f.Add("Возврат", "Итого -5", "<script>")
	f.Fuzz(func(t *testing.T, subject, text, html string) {
		if len(subject)+len(text)+len(html) > 4096 {
			return
		}
		receipt, err := Parse(Message{Subject: subject, Text: text, HTML: html}, fuzzToday)
		if err != nil {
			return
		}
		if receipt.AmountKopecks <= 0 || int64(receipt.AmountKopecks) > maxReceiptKopecks || !receipt.Category.Valid() {
			t.Fatalf("receipt = %+v", receipt)
		}
		if domain.ValidateDate("date", receipt.Date) != nil || receipt.Date > "2026-12-31" {
			t.Fatalf("date = %q", receipt.Date)
		}
		if receipt.LitersMilli != nil && (*receipt.LitersMilli <= 0 || *receipt.LitersMilli > 1_000_000) {
			t.Fatalf("liters = %d", *receipt.LitersMilli)
		}
		if strings.ContainsAny(receipt.Merchant, "\r\n") {
			t.Fatalf("merchant = %q", receipt.Merchant)
		}
	})
}

func TestEmailTotalIgnoresNeighbouringNumbers(t *testing.T) {
	t.Parallel()
	for text, want := range map[string]int64{
		"Итого: 1500.00 12:30":    150000,
		"Итого: 1 500,00 2 шт":    150000,
		"Сумма 1 500 2":           150000,
		"Итого 1500 30.12.2026":   150000,
		"Итого: 1500.00\t1500.00": 150000,
		"Оплачено 2 500.00 30.12": 250000,
		"Итого: 1500.":            150000,
		"Итого 1.500":             150000,
		"Карта 1234 1 500 ₽":      150000,
		"Итого: 1  500,00 ₽":      150000,
		"Итого: 1\t500,00 ₽":      150000,
		"12:30 100 000,00 ₽":      10000000,
		"Сумма:500₽":              50000,
		"Итого: 1500.000 12:30":   0,
	} {
		receipt, err := Parse(Message{Text: "Чек\n" + text}, fuzzToday)
		if int64(receipt.AmountKopecks) != want || (want == 0) != (err != nil) {
			t.Errorf("%q = %d, %v, want %d", text, receipt.AmountKopecks, err, want)
		}
	}
	html := "<table><tr><td>Итого</td><td>1500.00</td><td>12:30</td></tr></table>"
	if receipt, err := Parse(Message{HTML: html}, fuzzToday); err != nil || receipt.AmountKopecks != 150000 {
		t.Errorf("HTML total = %d, %v", receipt.AmountKopecks, err)
	}
}
