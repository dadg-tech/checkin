package receipts

import (
	"bytes"
	"context"
	"fmt"
	"image"
	"image/png"
	"net/url"
	"os"
	"testing"
	"time"

	"checkin/server/internal/domain"
)

var fuzzNow = time.Date(2026, 12, 30, 12, 0, 0, 0, time.UTC)

func FuzzParseQR(f *testing.F) {
	f.Add("t=20261201T1230&s=1234.50&fn=9999078900004312&i=1&fp=2&n=1")
	f.Add("t=20261201T123059&s=1&n=1")
	f.Add("s=0.00&t=20260230T0000&n=1&%zz")
	f.Fuzz(func(t *testing.T, raw string) {
		draft, err := ParseQR(raw)
		if err != nil {
			return
		}
		if draft.AmountKopecks == nil || *draft.AmountKopecks <= 0 || *draft.AmountKopecks > maxReceiptKopecks {
			t.Fatalf("%q amount = %v", raw, draft.AmountKopecks)
		}
		if draft.Date == nil || domain.ValidateDate("date", *draft.Date) != nil {
			t.Fatalf("%q date = %v", raw, draft.Date)
		}
	})
}

func FuzzQRRoundTrip(f *testing.F) {
	f.Add(int64(123450), int64(0))
	f.Add(int64(1), int64(1_700_000_000))
	f.Fuzz(func(t *testing.T, amount, seconds int64) {
		at := time.Unix(seconds, 0).UTC()
		if amount <= 0 || amount > int64(maxReceiptKopecks) || at.Year() < minPlausibleYear || at.Year() > 9999 {
			return
		}
		raw := url.Values{
			"t": {at.Format("20060102T1504")}, "s": {fmt.Sprintf("%d.%02d", amount/100, amount%100)},
			"fn": {"1"}, "i": {"2"}, "fp": {"3"}, "n": {"1"},
		}.Encode()
		draft, err := ParseQR(raw)
		if err != nil || int64(*draft.AmountKopecks) != amount || *draft.Date != at.Format(time.DateOnly) {
			t.Fatalf("%q = %+v, %v", raw, draft, err)
		}
	})
}

func FuzzExtractText(f *testing.F) {
	for _, seed := range []string{
		"Кассовый чек\nИтого: 1 234,56\n01.12.2026 12:30", "АЗС\nАИ-95 40,5 л x 60,10\nИТОГ 2434.05\n2026-12-01",
		"Квитанция\nСумма 500 ₽ 50 коп", "Дата: 32.13.2025\nВсего 99999999999", "\xff\x00 ИТОГО = 1",
	} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, text string) {
		if len(text) > 4096 {
			return
		}
		draft := ExtractText(text, fuzzNow)
		if a := draft.AmountKopecks; a != nil && (*a <= 0 || *a > maxReceiptKopecks) {
			t.Fatalf("%q amount = %d", text, *a)
		}
		if d := draft.Date; d != nil && (domain.ValidateDate("date", *d) != nil || *d > fuzzNow.AddDate(0, 0, 2).Format(time.DateOnly)) {
			t.Fatalf("%q date = %s", text, *d)
		}
		if l := draft.LitersML; l != nil && *l <= 0 {
			t.Fatalf("%q liters = %d", text, *l)
		}
		for _, item := range draft.Items {
			if item.Amount <= 0 {
				t.Fatalf("%q item = %+v", text, item)
			}
		}
	})
}

// The QR decoder runs in its own goroutine, where a panic would stop the server.
func FuzzScanQRImage(f *testing.F) {
	raw, err := os.ReadFile("testdata/qr_receipt.png")
	if err != nil {
		f.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(raw))
	if err != nil {
		f.Fatal(err)
	}
	const side = 96
	pixels := make([]byte, side*side)
	b := img.Bounds()
	for i := range pixels {
		r, _, _, _ := img.At(b.Min.X+i%side*b.Dx()/side, b.Min.Y+i/side*b.Dy()/side).RGBA()
		pixels[i] = byte(r >> 8)
	}
	f.Add(uint8(side), pixels)
	f.Add(uint8(1), []byte{0})
	f.Fuzz(func(t *testing.T, width uint8, pixels []byte) {
		if width == 0 || len(pixels) < int(width) || len(pixels) > 1<<16 {
			return
		}
		gray := &image.Gray{Pix: pixels, Stride: int(width), Rect: image.Rect(0, 0, int(width), len(pixels)/int(width))}
		var encoded bytes.Buffer
		if err := png.Encode(&encoded, gray); err != nil {
			t.Fatal(err)
		}
		_, _ = scanQRImage(context.Background(), "image/png", encoded.Bytes())
	})
}
