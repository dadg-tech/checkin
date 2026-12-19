package intake

import (
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestParseBatchTextSegmentsAndNormalizes(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	today := "2026-12-16"

	t.Run("fuel and wash", func(t *testing.T) {
		got := ParseBatchText("заправка 3400 52л пробег 91200 и мойка 900", now)
		if got.Transcript != "заправка 3400 52л пробег 91200 и мойка 900" || len(got.Items) != 2 || len(got.Warnings) != 0 {
			t.Fatalf("unexpected result: %+v", got)
		}
		fuel, wash := got.Items[0], got.Items[1]
		if fuel.Category != domain.Fuel || fuel.AmountKopecks != 340000 || fuel.LitersML == nil || *fuel.LitersML != 52000 ||
			fuel.OdometerKm == nil || *fuel.OdometerKm != 91200 || fuel.Date != today {
			t.Fatalf("unexpected fuel draft: %+v", fuel)
		}
		if wash.Category != domain.Wash || wash.AmountKopecks != 90000 || wash.LitersML != nil || wash.OdometerKm != nil || wash.Date != today {
			t.Fatalf("unexpected wash draft: %+v", wash)
		}
	})

	t.Run("compound descriptions stay together", func(t *testing.T) {
		for _, tc := range []struct {
			text     string
			category domain.Category
			amount   domain.Kopecks
		}{
			{"замена масла и фильтров 8000", domain.Service, 800000},
			{"мойка и химчистка 2500", domain.Wash, 250000},
		} {
			got := ParseBatchText(tc.text, now)
			if len(got.Items) != 1 {
				t.Fatalf("%q split into %+v", tc.text, got.Items)
			}
			item := got.Items[0]
			if item.Category != tc.category || item.AmountKopecks != tc.amount {
				t.Fatalf("%q parsed as %+v", tc.text, item)
			}
		}
	})

	t.Run("shared yesterday date", func(t *testing.T) {
		got := ParseBatchText("вчера заправка 3000 45л, парковка 400 и омывайка 350", now)
		if len(got.Items) != 3 {
			t.Fatalf("items = %+v", got.Items)
		}
		wantCategories := []domain.Category{domain.Fuel, domain.Parking, domain.Other}
		wantAmounts := []domain.Kopecks{300000, 40000, 35000}
		for i, item := range got.Items {
			if item.Date != "2026-12-15" || item.Category != wantCategories[i] || item.AmountKopecks != wantAmounts[i] {
				t.Fatalf("item %d = %+v", i, item)
			}
		}
		if got.Items[0].LitersML == nil || *got.Items[0].LitersML != 45000 {
			t.Fatalf("fuel liters = %+v", got.Items[0].LitersML)
		}
	})

	t.Run("spoken russian numbers", func(t *testing.T) {
		got := ParseBatchText("три тысячи четыреста рублей пятьдесят два литра и мойка девятьсот", now)
		if len(got.Items) != 2 {
			t.Fatalf("items = %+v", got.Items)
		}
		if got.Items[0].Category != domain.Fuel || got.Items[0].AmountKopecks != 340000 ||
			got.Items[0].LitersML == nil || *got.Items[0].LitersML != 52000 {
			t.Fatalf("fuel = %+v", got.Items[0])
		}
		if got.Items[1].Category != domain.Wash || got.Items[1].AmountKopecks != 90000 {
			t.Fatalf("wash = %+v", got.Items[1])
		}
	})

	t.Run("empty and gibberish", func(t *testing.T) {
		for _, text := range []string{"", "   ", "привет как дела"} {
			got := ParseBatchText(text, now)
			if len(got.Items) != 0 || len(got.Warnings) == 0 {
				t.Fatalf("%q = %+v", text, got)
			}
			if strings.TrimSpace(text) != "" && got.Transcript != strings.TrimSpace(text) {
				t.Fatalf("%q transcript = %q", text, got.Transcript)
			}
		}
	})

	t.Run("missing amount warning", func(t *testing.T) {
		got := ParseBatchText("мойка и химчистка", now)
		if len(got.Items) != 1 || got.Items[0].AmountKopecks != 0 || len(got.Items[0].Warnings) == 0 ||
			!strings.Contains(got.Items[0].Warnings[0], "Сумма не распознана") {
			t.Fatalf("unexpected drafts: %+v", got.Items)
		}
	})

	t.Run("explicit separator splits when both sides have anchors", func(t *testing.T) {
		got := ParseBatchText("мойка; парковка 400", now)
		if len(got.Items) != 2 {
			t.Fatalf("unexpected drafts: %+v", got.Items)
		}
		wash, parking := got.Items[0], got.Items[1]
		if wash.Category != domain.Wash || wash.AmountKopecks != 0 || len(wash.Warnings) == 0 ||
			!strings.Contains(wash.Warnings[0], "Сумма не распознана") {
			t.Fatalf("unexpected wash draft: %+v", wash)
		}
		if parking.Category != domain.Parking || parking.AmountKopecks != 40000 {
			t.Fatalf("unexpected parking draft: %+v", parking)
		}
	})

	t.Run("future date defaults to today", func(t *testing.T) {
		got := ParseBatchText("заправка 3400 2027-01-01", now)
		if len(got.Items) != 1 || got.Items[0].Date != today {
			t.Fatalf("unexpected date: %+v", got.Items)
		}
	})

	t.Run("caps at eight items", func(t *testing.T) {
		parts := make([]string, 0, 10)
		for i := range 10 {
			if i%2 == 0 {
				parts = append(parts, "мойка 100")
			} else {
				parts = append(parts, "парковка 200")
			}
		}
		got := ParseBatchText(strings.Join(parts, ", "), now)
		if len(got.Items) != maxBatchItems || len(got.Warnings) == 0 || !strings.Contains(got.Warnings[0], "8") {
			t.Fatalf("items=%d warnings=%v", len(got.Items), got.Warnings)
		}
	})
}
