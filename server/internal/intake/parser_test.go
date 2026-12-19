package intake

import (
	"context"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

func TestParseLocalVoiceFuel(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	got := ParseLocal("залил 45 литров на 2800, пробег 91 200", domain.Voice, now)
	if got.Category != domain.Fuel || got.Amount != 280000 || got.LitersML == nil || *got.LitersML != 45000 ||
		got.OdometerKm == nil || *got.OdometerKm != 91200 || got.Date != "2026-12-11" {
		t.Fatalf("unexpected fuel parse: %+v", got)
	}
}

func TestIntakeKeepsKopecksInGroupedAmounts(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	for _, text := range []string{
		"залил 45 литров на 3 200,50, пробег 91 200",
		"заправка 3\u202f200,50",
		"парковка 3\u00a0200,50 руб.",
		"заменил масло за 3 200,50",
	} {
		got := ParseLocal(text, domain.Voice, now)
		if got.Amount != 320050 {
			t.Errorf("wrong total for %q: %+v", text, got)
		}
		if strings.HasPrefix(text, "заменил") && (len(got.Works) != 1 || got.Works[0].Title != "заменил масло" || got.Works[0].Amount == nil || *got.Works[0].Amount != 320050) {
			t.Errorf("wrong work for %q: %+v", text, got.Works)
		}
	}
}

func TestParseLocalServiceWithOdometer(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	got := ParseLocal("заменил масло в двигателе на 5000, пробег 91 200", domain.Manual, now)
	if got.Amount != 500000 || got.OdometerKm == nil || *got.OdometerKm != 91200 || len(got.Works) != 1 ||
		got.Works[0].Title != "заменил масло в двигателе" || got.Works[0].Amount == nil || *got.Works[0].Amount != 500000 {
		t.Fatalf("unexpected service parse: %+v", got)
	}
}

func TestParseLocalWorkOrder(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	got := ParseLocal(`Заказ-наряд №42
Дата: 10.12.2026
Замена масла в двигателе 3000.00
Масляный фильтр 1200.00
Итого к оплате 4200.00
Пробег: 91 200 км`, domain.Photo, now)
	if got.Category != domain.Service || got.Amount != 420000 || got.Date != "2026-12-10" ||
		got.OdometerKm == nil || *got.OdometerKm != 91200 || len(got.Works) != 1 || len(got.Parts) != 1 {
		t.Fatalf("unexpected work order parse: %+v", got)
	}
	if got.Works[0].Title != "Замена масла в двигателе" || got.Works[0].Amount == nil || *got.Works[0].Amount != 300000 ||
		got.Parts[0].Name != "Масляный фильтр" || got.Parts[0].Amount == nil || *got.Parts[0].Amount != 120000 {
		t.Fatalf("unexpected line items: works=%+v parts=%+v", got.Works, got.Parts)
	}
}

func TestParseLocalSumsLineItemsAndKeepsYesterday(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	got := ParseLocal("Замена масла в двигателе 3000 руб.\nМасляный фильтр 1200 руб.\nвчера", domain.Manual, now)
	if got.Amount != 420000 || got.Date != "2026-12-10" || len(got.Works) != 1 || len(got.Parts) != 1 {
		t.Fatalf("line items were not summed: %+v", got)
	}
}

func TestParseLocalStopsOnForeignCurrencyAndRefunds(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	for _, tc := range []struct {
		name string
		text string
	}{
		{
			name: "foreign currency with ruble commission",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Сумма операции: 20 USD
Комиссия: 30 ₽
Получатель: FIT SERVICE`,
		},
		{
			name: "bank refund",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Возврат
Сумма операции: 950,00 ₽`,
		},
		{
			name: "negative bank amount",
			text: `Т-Банк
Квитанция
Дата операции: 10.12.2026
Сумма: −950,00 ₽`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := ParseLocal(tc.text, domain.Manual, now)
			if got.Amount != 0 || got.Comment != "" || len(got.Works) != 0 || len(got.Parts) != 0 {
				t.Fatalf("rejected document recovered an amount: %+v", got)
			}
		})
	}
}

func TestParseLocalWorkOrderWithSBPStillExtractsWorksAndParts(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	got := ParseLocal(`Заказ-наряд №42
Дата: 10.12.2026
Выполненные работы:
Замена масла в двигателе 3000.00
Масляный фильтр 1200.00
Итого к оплате 4200.00
Оплата через СБП`, domain.Photo, now)
	if !got.IsWorkOrder || got.Category != domain.Service || got.Amount != 420000 ||
		len(got.Works) != 1 || len(got.Parts) != 1 {
		t.Fatalf("work order with SBP was misclassified: %+v", got)
	}
	if got.Works[0].Title != "Замена масла в двигателе" || got.Works[0].Amount == nil || *got.Works[0].Amount != 300000 ||
		got.Parts[0].Name != "Масляный фильтр" || got.Parts[0].Amount == nil || *got.Parts[0].Amount != 120000 {
		t.Fatalf("work order lines = works %+v parts %+v", got.Works, got.Parts)
	}
}

func TestBuiltinPDFText(t *testing.T) {
	t.Parallel()
	pdf := []byte("%PDF-1.4\n1 0 obj\n<< /Length 65 >>\nstream\nBT /F1 12 Tf (\\320\\230\\321\\202\\320\\276\\320\\263\\320\\276 4200 \\321\\200\\321\\203\\320\\261.) Tj ET\nendstream\nendobj\n%%EOF")
	text, err := PDFText(context.Background(), pdf)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(text, "4200") {
		t.Fatalf("PDF text = %q", text)
	}
}

type fakeOCR struct{ text string }

func (f fakeOCR) RecognizeText(context.Context, []byte) (string, error) { return f.text, nil }

type fakeTranscriber struct{ text string }

func (f fakeTranscriber) Transcribe(context.Context, []byte, string) (string, error) {
	return f.text, nil
}

func TestEngineImageAndVoice(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 12, 11, 14, 0, 0, 0, time.UTC)
	engine := NewEngine(fakeOCR{text: "Итого к оплате 900 руб.\nМойка"}, fakeTranscriber{text: "залил 45 литров на 2800, пробег 91 200"}, nil)
	docText, err := engine.DocumentText(t.Context(), []byte("image"), "image")
	if err != nil {
		t.Fatalf("DocumentText err = %v", err)
	}
	image := ParseLocal(docText, domain.Photo, now)
	if image.Amount != 90000 || image.Source != domain.Photo {
		t.Fatalf("image intake = %+v", image)
	}
	voiceText, err := engine.TranscribeVoice(t.Context(), []byte("audio"), "audio/ogg", "")
	if err != nil || voiceText == "" {
		t.Fatalf("TranscribeVoice = %q, err = %v", voiceText, err)
	}
	voice := ParseLocal(voiceText, domain.Voice, now)
	if voice.Amount != 280000 || voice.Source != domain.Voice {
		t.Fatalf("voice intake = %+v", voice)
	}
}
