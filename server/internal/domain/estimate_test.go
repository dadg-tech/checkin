package domain

import (
	"encoding/json"
	"os"
	"slices"
	"strings"
	"testing"
)

func TestParseEstimateMatchesMiniApp(t *testing.T) {
	t.Parallel()
	data, err := os.ReadFile("../../../shared/estimate.fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var cases []struct {
		Name, Text string
		Expected   Estimate
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		t.Run(tc.Name, func(t *testing.T) {
			got, err := json.Marshal(ParseEstimate(tc.Text))
			if err != nil {
				t.Fatal(err)
			}
			want, err := json.Marshal(tc.Expected)
			if err != nil {
				t.Fatal(err)
			}
			if string(got) != string(want) {
				t.Errorf("got %s, want %s", got, want)
			}
		})
	}
}

func TestParseEstimateLimits(t *testing.T) {
	t.Parallel()
	for name, text := range map[string]string{
		"too many rows": strings.Repeat("Замена 1000\n", 101),
		"too long":      strings.Repeat("a", 20001),
		"utf16 length":  "Сервис 500\n" + strings.Repeat("🚙", 10000),
	} {
		t.Run(name, func(t *testing.T) {
			got := ParseEstimate(text)
			if got.Warning == "" || got.Total != 0 || len(got.Rows) > 0 || got.Quoted != nil || len(got.Skipped) > 0 {
				t.Fatalf("expected a warning without partial results, got %+v", got)
			}
		})
	}
	got := ParseEstimate(strings.Repeat("Ремонт 100000000\n", 100) + strings.Repeat("a", 499) + " 1\nИтого 1000")
	if got.Total != 100*MaxExpectedAmountKopecks || len(got.Rows) != 100 || !slices.Equal(got.Skipped, []int{101}) || got.Quoted == nil || *got.Quoted != 100000 || got.Warning != "" {
		t.Fatalf("limit boundary: %+v", got)
	}
}

func TestParseEstimateRejectsInvalidPrices(t *testing.T) {
	t.Parallel()
	for _, line := range []string{
		"Фильтр 0", "Смазка -500", "Смазка -1 250", "Масло 2 × -1 250 = 100", "Фильтр 1.050", "Свечи 9999999999999999999999999", "2x500", "2 шт. × 25",
		"Масло 0 x 100", "Работа 1.0001 ч x 500", "Работа -2 × 100", "Работа 10000 × 100",
		"Масло 9999,999 x 100 000 000", "Масло 2 x 0 = 500", "Масло 2 x 100 000 001 = 500",
		"Телефон +7 900 000 00 01", "Клиент Андрей 451", "Заказчик Иван 112", "Адрес Казань 51", "ГОС. НОМЕР А 123",
		"В т. ч. НДС 100", "Номер заказа 400", "Счёт № 138", "Работы 1400", "Запчасти 1300", "Материалы 540",
	} {
		t.Run(line, func(t *testing.T) {
			got := ParseEstimate(line)
			if got.Total != 0 || got.Quoted != nil || len(got.Rows) > 0 || !slices.Equal(got.Skipped, []int{1}) {
				t.Fatalf("accepted %q: %+v", line, got)
			}
		})
	}
}

func TestParseEstimatePreservesOrderAndNames(t *testing.T) {
	t.Parallel()
	got := ParseEstimate("ЗАМЕНА масла 1900; Масло 6000; Замена масла 2000; Замена масла АКПП 7000; Передние колодки 100; Задние колодки 200\nКолодки 123-AB 4500\nКолодки AB-123 4400")
	want := []string{"ЗАМЕНА масла", "Масло", "Замена масла", "Замена масла АКПП", "Передние колодки", "Задние колодки", "Колодки 123-AB", "Колодки AB-123"}
	if len(got.Rows) != len(want) {
		t.Fatalf("rows: %+v", got)
	}
	for i, row := range got.Rows {
		if row.Name != want[i] || row.Line != i+1 {
			t.Errorf("row %d: %+v", i+1, row)
		}
	}
}
