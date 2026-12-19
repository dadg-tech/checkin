package intake

import (
	"slices"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func watchFieldMap(t *testing.T, fields []domain.WatchField) map[string]domain.WatchField {
	t.Helper()
	out := make(map[string]domain.WatchField, len(fields))
	for _, f := range fields {
		if _, exists := out[f.Key]; exists {
			t.Fatalf("duplicate field key %q", f.Key)
		}
		out[f.Key] = f
	}
	return out
}

func TestNormalizeRussianNumbers(t *testing.T) {
	t.Parallel()
	cases := []struct {
		in   string
		want string
	}{
		{"Мойка шестьсот", "Мойка 600"},
		{"Мойка шестьсот.", "Мойка 600."},
		{"Мойка тысяча двести пятьдесят", "Мойка 1250"},
		{"Мойка полторы тысячи", "Мойка 1500"},
		{"Залил сорок пять литров на две тысячи восемьсот, пробег девяносто одна тысяча двести", "Залил 45 литров на 2800, пробег 91200"},
		{"Пробег восемьдесят четыре тысячи семьсот двадцать", "Пробег 84720"},
		{"Залил сорок два с половиной литра", "Залил 42,5 литра"},
		{"Залил 45 литров на 2800, пробег 91 200", "Залил 45 литров на 2800, пробег 91 200"},
		{"Мойка 2 тысячи 800", "Мойка 2800"},
		{"СТО пять тысяч", "СТО 5000"},
		{"Мойка сто", "Мойка 100"},
		{"Справа стучит на кочках", "Справа стучит на кочках"},
	}
	for _, tc := range cases {
		if got := domain.NormalizeRussianNumbers(tc.in); got != tc.want {
			t.Errorf("NormalizeRussianNumbers(%q) = %q, want %q", tc.in, got, tc.want)
		}
	}
}

func TestParseWatchTextFourAcceptancePhrases(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 14, 13, 30, 0, 0, time.UTC)

	t.Run("wash spoken rubles", func(t *testing.T) {
		got := ParseWatchText("Мойка шестьсот", now)
		if got.Kind != domain.WatchExpense || got.Date != "2026-12-14" {
			t.Fatalf("got kind=%q date=%q", got.Kind, got.Date)
		}
		if len(got.Fields) != 2 || got.Fields[0].Key != "category" || got.Fields[1].Key != "amountRub" {
			t.Fatalf("unexpected expense fields: %+v", got.Fields)
		}
		if got.Fields[0].Value != "Мойка" || got.Fields[1].Value != "600" {
			t.Fatalf("unexpected values: %+v", got.Fields)
		}
		if slices.Contains(got.Fields[0].Choices, "Топливо") {
			t.Fatalf("expense choices must exclude fuel: %+v", got.Fields[0].Choices)
		}
		wantChoices := []string{"Сервис", "Мойка", "Парковка", "Страховка", "Шины", "Другое"}
		if !slices.Equal(got.Fields[0].Choices, wantChoices) {
			t.Fatalf("choices = %+v, want %+v", got.Fields[0].Choices, wantChoices)
		}
	})

	t.Run("fuel missing tank asks exact prompt", func(t *testing.T) {
		got := ParseWatchText("Залил 45 литров на 2800, пробег 91 200", now)
		if got.Kind != domain.WatchFuel || got.Date != "2026-12-14" {
			t.Fatalf("got kind=%q date=%q", got.Kind, got.Date)
		}
		if len(got.Fields) != 4 {
			t.Fatalf("expected 4 fuel fields, got %+v", got.Fields)
		}
		fields := watchFieldMap(t, got.Fields)
		if fields["amountRub"].Value != "2800" || fields["liters"].Value != "45" || fields["odometerKm"].Value != "91200" {
			t.Fatalf("unexpected fuel values: %+v", got.Fields)
		}
		tank := fields["tank"]
		if tank.Value != "" || tank.Prompt != "Полный бак или частичная заправка?" ||
			!slices.Equal(tank.Choices, []string{"Полный бак", "Частичная заправка"}) {
			t.Fatalf("unexpected tank field: %+v", tank)
		}
	})

	t.Run("odometer spaced digits", func(t *testing.T) {
		got := ParseWatchText("Пробег 84 720", now)
		if got.Kind != domain.WatchOdometer || got.Date != "2026-12-14" {
			t.Fatalf("got kind=%q date=%q", got.Kind, got.Date)
		}
		if len(got.Fields) != 1 || got.Fields[0].Key != "odometerKm" || got.Fields[0].Value != "84720" {
			t.Fatalf("unexpected odometer fields: %+v", got.Fields)
		}
	})

	t.Run("out of range odometer prompts for a value", func(t *testing.T) {
		got := ParseWatchText("Пробег 12345678", now)
		if got.Kind != domain.WatchOdometer || len(got.Fields) != 1 || got.Fields[0].Value != "" {
			t.Fatalf("unexpected invalid odometer draft: %+v", got)
		}
	})

	t.Run("symptom keeps exact note", func(t *testing.T) {
		got := ParseWatchText("Справа стучит на кочках", now)
		if got.Kind != domain.WatchSymptom || got.Date != "2026-12-14" {
			t.Fatalf("got kind=%q date=%q", got.Kind, got.Date)
		}
		if len(got.Fields) != 1 || got.Fields[0].Key != "text" || got.Fields[0].Value != "Справа стучит на кочках" {
			t.Fatalf("unexpected symptom fields: %+v", got.Fields)
		}
	})
}

func TestParseWatchTextTankAndMissingFields(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 14, 13, 30, 0, 0, time.UTC)

	full := watchFieldMap(t, ParseWatchText("Залил 45 литров на 2800, пробег 91 200, полный бак", now).Fields)
	if full["tank"].Value != domain.WatchTankFull {
		t.Fatalf("full tank = %q", full["tank"].Value)
	}
	partial := watchFieldMap(t, ParseWatchText("Залил 45 литров на 2800, пробег 91 200, не до полного", now).Fields)
	if partial["tank"].Value != domain.WatchTankPartial {
		t.Fatalf("partial tank = %q", partial["tank"].Value)
	}

	missingWash := ParseWatchText("Мойка", now)
	if missingWash.Kind != domain.WatchExpense {
		t.Fatalf("kind = %q, want expense", missingWash.Kind)
	}
	mw := watchFieldMap(t, missingWash.Fields)
	if mw["category"].Value != "Мойка" || mw["amountRub"].Value != "" {
		t.Fatalf("missing wash fields = %+v", missingWash.Fields)
	}

	missingCat := ParseWatchText("шестьсот рублей", now)
	if missingCat.Kind != domain.WatchExpense {
		t.Fatalf("kind = %q, want expense", missingCat.Kind)
	}
	mc := watchFieldMap(t, missingCat.Fields)
	if mc["category"].Value != "" || mc["amountRub"].Value != "600" {
		t.Fatalf("missing category fields = %+v", missingCat.Fields)
	}

	missingOdo := ParseWatchText("Пробег", now)
	if missingOdo.Kind != domain.WatchOdometer || missingOdo.Fields[0].Value != "" {
		t.Fatalf("missing odometer = %+v", missingOdo)
	}

	explicitSymptom := ParseWatchText("Симптом: свистят колодки при торможении", now)
	if explicitSymptom.Kind != domain.WatchSymptom || explicitSymptom.Fields[0].Value != "свистят колодки при торможении" {
		t.Fatalf("explicit symptom = %+v", explicitSymptom)
	}

	implicitSymptom := ParseWatchText("Свистят колодки при торможении", now)
	if implicitSymptom.Kind != domain.WatchSymptom || implicitSymptom.Fields[0].Value != "Свистят колодки при торможении" {
		t.Fatalf("implicit symptom = %+v", implicitSymptom)
	}

	yesterday := ParseWatchText("Мойка шестьсот вчера", now)
	if yesterday.Date != "2026-12-13" {
		t.Fatalf("yesterday date = %q, want 2026-12-13", yesterday.Date)
	}

	future := ParseWatchText("Мойка 600 2099-01-01", now)
	if future.Date != "2026-12-14" {
		t.Fatalf("future date must clamp to server today, got %q", future.Date)
	}
}
