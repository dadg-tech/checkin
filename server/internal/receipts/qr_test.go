package receipts

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"math"
	"os"
	"strings"
	"testing"
	"time"

	"checkin/server/internal/documenttool"
	"checkin/server/internal/domain"
	"github.com/makiuchi-d/gozxing"
	"github.com/makiuchi-d/gozxing/qrcode"
)

func TestParseQRValid(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name       string
		input      string
		wantAmount domain.Kopecks
		wantDate   string
		wantKey    string
	}{
		{
			name:       "full bare receipt",
			input:      "t=20261210T1734&s=1234.56&fn=9960440300123456&i=12345&fp=987654321&n=1",
			wantAmount: 123456,
			wantDate:   "2026-12-10",
			wantKey:    "9960440300123456:12345:987654321",
		},
		{
			name:       "reordered fields with optional seconds",
			input:      "n=1&fp=987654321&s=999.05&i=12345&t=20261210T173459&fn=9960440300123456",
			wantAmount: 99905,
			wantDate:   "2026-12-10",
			wantKey:    "9960440300123456:12345:987654321",
		},
		{
			name:       "minimal required fields integer amount",
			input:      "t=20261210T0000&s=500",
			wantAmount: 50000,
			wantDate:   "2026-12-10",
		},
		{
			name:       "one fractional digit",
			input:      "t=20261210T235959&s=42.5",
			wantAmount: 4250,
			wantDate:   "2026-12-10",
		},
		{
			name:       "leap day and sub-ruble amount",
			input:      "t=20240229T1200&s=0.01",
			wantAmount: 1,
			wantDate:   "2024-02-29",
		},
		{
			name:       "maximum allowed expense amount",
			input:      "t=20261210T1734&s=100000000.00",
			wantAmount: 10000000000,
			wantDate:   "2026-12-10",
		},
		{
			name:       "surrounding whitespace and extra ignored fiscal values",
			input:      "  \nt=20261210T1734&s=100&fn=abc&i=1&fp=2&fd=3\r\n ",
			wantAmount: 10000,
			wantDate:   "2026-12-10",
			wantKey:    "abc:1:2",
		},
		{
			name:       "partial fiscal identity has no key",
			input:      "t=20261210T1734&s=100&fn=9960440300123456&i=12345",
			wantAmount: 10000,
			wantDate:   "2026-12-10",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got, err := ParseQR(tc.input)
			if err != nil {
				t.Fatalf("ParseQR(%q) unexpected error: %v", tc.input, err)
			}
			if got.AmountKopecks == nil || *got.AmountKopecks != tc.wantAmount {
				t.Fatalf("AmountKopecks = %v, want %d", got.AmountKopecks, tc.wantAmount)
			}
			if got.Date == nil || *got.Date != tc.wantDate {
				t.Fatalf("Date = %v, want %q", got.Date, tc.wantDate)
			}
			if got.Source != domain.QR {
				t.Fatalf("Source = %q, want %q", got.Source, domain.QR)
			}
			if got.OFDFiscalKey != tc.wantKey {
				t.Fatalf("OFDFiscalKey = %q, want %q", got.OFDFiscalKey, tc.wantKey)
			}
		})
	}
}

func TestParseQRInvalid(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name  string
		input string
	}{
		{name: "empty", input: ""},
		{name: "whitespace only", input: " \t\n "},
		{name: "oversize raw text", input: "t=20261210T1734&s=100&fn=" + strings.Repeat("1", maxQRTextBytes)},
		{name: "missing t", input: "s=1234.56&n=1"},
		{name: "missing s", input: "t=20261210T1734&n=1"},
		{name: "empty t", input: "t=&s=1234.56"},
		{name: "empty s", input: "t=20261210T1734&s="},
		{name: "refund operation n=2", input: "t=20261210T1734&s=1234.56&n=2"},
		{name: "operation n=3", input: "t=20261210T1734&s=1234.56&n=3"},
		{name: "operation n=0", input: "t=20261210T1734&s=1234.56&n=0"},
		{name: "operation n=01", input: "t=20261210T1734&s=1234.56&n=01"},
		{name: "empty operation n", input: "t=20261210T1734&s=1234.56&n="},
		{name: "duplicate t different", input: "t=20261210T1734&t=20261211T1734&s=100"},
		{name: "duplicate t identical", input: "t=20261210T1734&t=20261210T1734&s=100"},
		{name: "duplicate s", input: "t=20261210T1734&s=100&s=200"},
		{name: "duplicate n", input: "t=20261210T1734&s=100&n=1&n=1"},
		{name: "duplicate fn", input: "t=20261210T1734&s=100&fn=1&fn=2"},
		{name: "duplicate i", input: "t=20261210T1734&s=100&i=1&i=2"},
		{name: "duplicate fp", input: "t=20261210T1734&s=100&fp=1&fp=2"},
		{name: "malformed percent encoding in value", input: "t=20261210T1734&s=100&fn=%ZZ"},
		{name: "malformed percent encoding in key", input: "t=20261210T1734&s=100&%2=1"},
		{name: "https url with receipt query", input: "https://example.com/?t=20261210T1734&s=100"},
		{name: "leading question mark", input: "?t=20261210T1734&s=100"},
		{name: "unrelated url", input: "https://nalog.ru/check"},
		{name: "wifi qr", input: "WIFI:S:Garage;T:WPA;P:secret;;"},
		{name: "semicolon separator", input: "t=20261210T1734;s=100"},
		{name: "double ampersand", input: "t=20261210T1734&&s=100"},
		{name: "trailing ampersand", input: "t=20261210T1734&s=100&"},
		{name: "invalid month 13", input: "t=20261301T1200&s=100"},
		{name: "invalid non-leap feb 29", input: "t=20260229T1200&s=100"},
		{name: "invalid hour 24", input: "t=20261210T2400&s=100"},
		{name: "invalid minute 60", input: "t=20261210T1260&s=100"},
		{name: "invalid second 60", input: "t=20261210T120060&s=100"},
		{name: "missing time part", input: "t=20261210&s=100"},
		{name: "hyphenated timestamp", input: "t=2026-12-10T1734&s=100"},
		{name: "implausible year 1999", input: "t=19991231T2359&s=100"},
		{name: "zero amount integer", input: "t=20261210T1734&s=0"},
		{name: "zero amount decimal", input: "t=20261210T1734&s=0.00"},
		{name: "negative amount", input: "t=20261210T1734&s=-10.00"},
		{name: "plus sign amount", input: "t=20261210T1734&s=+10.00"},
		{name: "comma decimal separator", input: "t=20261210T1734&s=10,50"},
		{name: "three fractional digits", input: "t=20261210T1734&s=10.123"},
		{name: "trailing dot", input: "t=20261210T1734&s=10."},
		{name: "leading dot", input: "t=20261210T1734&s=.50"},
		{name: "grouped spaces in amount", input: "t=20261210T1734&s=1 000.00"},
		{name: "exceeds max receipt amount", input: "t=20261210T1734&s=100000000.01"},
		{name: "non-numeric amount", input: "t=20261210T1734&s=abc"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := ParseQR(tc.input); !errors.Is(err, ErrInvalidQR) {
				t.Fatalf("ParseQR(%q) error = %v, want ErrInvalidQR", tc.input, err)
			}
		})
	}
}

func renderQRImage(t *testing.T, payload string, size int) *image.RGBA {
	t.Helper()
	matrix, err := qrcode.NewQRCodeWriter().EncodeWithoutHint(payload, gozxing.BarcodeFormat_QR_CODE, size, size)
	if err != nil {
		t.Fatalf("encode qr %q: %v", payload, err)
	}
	w, h := matrix.GetWidth(), matrix.GetHeight()
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			if matrix.Get(x, y) {
				img.SetRGBA(x, y, color.RGBA{R: 15, G: 15, B: 18, A: 255})
			}
		}
	}
	return img
}

func encodePNGBytes(t *testing.T, img image.Image) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("encode png: %v", err)
	}
	return buf.Bytes()
}

func encodePhotographedJPEG(t *testing.T, qr *image.RGBA, angleDeg float64) []byte {
	t.Helper()
	canvas := image.NewRGBA(image.Rect(0, 0, 640, 760))
	paper := color.RGBA{R: 242, G: 239, B: 232, A: 255}
	draw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: paper}, image.Point{}, draw.Src)

	ink := color.RGBA{R: 60, G: 62, B: 66, A: 255}
	for row := 0; row < 6; row++ {
		y0 := 60 + row*36
		draw.Draw(canvas, image.Rect(70, y0, 420+(row%3)*45, y0+12), &image.Uniform{C: ink}, image.Point{}, draw.Src)
	}

	rad := angleDeg * math.Pi / 180
	cosA, sinA := math.Cos(rad), math.Sin(rad)
	cx, cy := float64(qr.Bounds().Dx())/2, float64(qr.Bounds().Dy())/2
	ox, oy := 320.0, 500.0
	for dy := -170; dy <= 170; dy++ {
		for dx := -170; dx <= 170; dx++ {
			sx := int(math.Round(float64(dx)*cosA + float64(dy)*sinA + cx))
			sy := int(math.Round(-float64(dx)*sinA + float64(dy)*cosA + cy))
			if image.Pt(sx, sy).In(qr.Bounds()) {
				canvas.Set(int(ox)+dx, int(oy)+dy, qr.At(sx, sy))
			}
		}
	}

	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, canvas, &jpeg.Options{Quality: 75}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

type recordingOCR struct {
	called bool
	output string
	err    error
}

func (r *recordingOCR) Recognize(_ context.Context, _ []byte) (Draft, error) {
	r.called = true
	return ExtractText(r.output, time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)), r.err
}

func TestScannerQRAndOCRFallback(t *testing.T) {
	t.Parallel()
	t.Run("PNG fixture succeeds without OCR and sets source qr", func(t *testing.T) {
		t.Parallel()
		data, err := os.ReadFile("testdata/qr_receipt.png")
		if err != nil {
			t.Fatal(err)
		}
		scanner := NewScanner(nil)
		draft, err := scanner.Recognize(t.Context(), data)
		if err != nil {
			t.Fatalf("Recognize() unexpected error: %v", err)
		}
		assertDraftEqual(t, draft, kopecksPtr(123456), strPtr("2026-12-10"))
		if draft.Source != domain.QR {
			t.Fatalf("Source = %q, want %q", draft.Source, domain.QR)
		}
		raw, err := json.Marshal(draft)
		if err != nil {
			t.Fatal(err)
		}
		if string(raw) != `{"amountKopecks":123456,"date":"2026-12-10","source":"qr","ofdFiscalKey":"9960440300123456:12345:987654321"}` {
			t.Fatalf("JSON = %s", raw)
		}
	})

	t.Run("JPEG fixture succeeds without OCR", func(t *testing.T) {
		t.Parallel()
		data, err := os.ReadFile("testdata/qr_receipt.jpg")
		if err != nil {
			t.Fatal(err)
		}
		scanner := NewScanner(nil)
		draft, err := scanner.Recognize(t.Context(), data)
		if err != nil {
			t.Fatalf("Recognize() unexpected error: %v", err)
		}
		assertDraftEqual(t, draft, kopecksPtr(123456), strPtr("2026-12-10"))
		if draft.Source != domain.QR {
			t.Fatalf("Source = %q, want %q", draft.Source, domain.QR)
		}
	})

	t.Run("photographed rotated JPEG uses OCR only for items when QR succeeds", func(t *testing.T) {
		t.Parallel()
		qr := renderQRImage(t, "t=20261210T1734&s=2473.50&fn=9960440300123456&i=123&fp=456&n=1", 260)
		photo := encodePhotographedJPEG(t, qr, 4.0)
		ocr := &recordingOCR{output: "АИ-95 2200.00\nКофе 273.50\nИТОГО: 999.00\nДата: 01.02.2025"}
		draft, err := NewScanner(ocr).Recognize(t.Context(), photo)
		if err != nil {
			t.Fatalf("Recognize() unexpected error: %v", err)
		}
		if !ocr.called || len(draft.Items) != 2 || draft.Items[0].Category != domain.Fuel || !draft.Items[1].Personal {
			t.Fatalf("expected OCR items in QR draft, got %+v", draft.Items)
		}
		assertDraftEqual(t, draft, kopecksPtr(247350), strPtr("2026-12-10"))
		if draft.Source != domain.QR {
			t.Fatalf("Source = %q, want %q", draft.Source, domain.QR)
		}
	})

	t.Run("QR preserves the review flag and can also be read without a second OCR pass", func(t *testing.T) {
		t.Parallel()
		photo := encodePNGBytes(t, renderQRImage(t, "t=20261210T1734&s=2900.00&n=1", 260))
		ocr := &recordingOCR{output: "Бензин\nКофе\nОмывайка"}
		scanner := NewScanner(ocr)
		qr, err := scanner.ScanQR(t.Context(), photo)
		if err != nil || qr.Source != domain.QR || qr.NeedsReview || ocr.called {
			t.Fatalf("unexpected QR-only result: %+v, %v", qr, err)
		}
		draft, err := scanner.Recognize(t.Context(), photo)
		if err != nil || draft.Source != domain.QR || !draft.NeedsReview || len(draft.Items) != 0 {
			t.Fatalf("expected manual review of mixed QR receipt: %+v, %v", draft, err)
		}
		assertDraftEqual(t, draft, kopecksPtr(290000), strPtr("2026-12-10"))
	})

	t.Run("promo URL QR plus valid FNS QR uses FNS QR", func(t *testing.T) {
		t.Parallel()
		canvas := image.NewRGBA(image.Rect(0, 0, 620, 320))
		draw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
		promo := renderQRImage(t, "https://azs.example/loyalty?card=42", 240)
		fns := renderQRImage(t, "t=20261211T0915&s=3100.00&n=1", 240)
		draw.Draw(canvas, image.Rect(20, 40, 260, 280), promo, image.Point{}, draw.Src)
		draw.Draw(canvas, image.Rect(340, 40, 580, 280), fns, image.Point{}, draw.Src)

		ocr := &recordingOCR{err: ErrBusy}
		draft, err := NewScanner(ocr).Recognize(t.Context(), encodePNGBytes(t, canvas))
		if err != nil {
			t.Fatalf("Recognize() unexpected error: %v", err)
		}
		if !ocr.called || len(draft.Items) != 0 {
			t.Fatal("busy OCR must leave a valid FNS QR usable without items")
		}
		assertDraftEqual(t, draft, kopecksPtr(310000), strPtr("2026-12-11"))
		if draft.Source != domain.QR {
			t.Fatalf("Source = %q, want %q", draft.Source, domain.QR)
		}
	})

	t.Run("two distinct FNS QRs are ambiguous and fall back to OCR", func(t *testing.T) {
		t.Parallel()
		canvas := image.NewRGBA(image.Rect(0, 0, 620, 320))
		draw.Draw(canvas, canvas.Bounds(), &image.Uniform{C: color.White}, image.Point{}, draw.Src)
		qr1 := renderQRImage(t, "t=20261210T1000&s=1000.00&n=1", 240)
		qr2 := renderQRImage(t, "t=20261210T1100&s=2000.00&n=1", 240)
		draw.Draw(canvas, image.Rect(20, 40, 260, 280), qr1, image.Point{}, draw.Src)
		draw.Draw(canvas, image.Rect(340, 40, 580, 280), qr2, image.Point{}, draw.Src)

		ocr := &recordingOCR{output: "ИТОГО: 3000.00\n"}
		draft, err := NewScanner(ocr).Recognize(t.Context(), encodePNGBytes(t, canvas))
		if err != nil {
			t.Fatalf("Recognize() unexpected error: %v", err)
		}
		if !ocr.called {
			t.Fatal("OCR did not run on ambiguous multi-QR image")
		}
		assertDraftEqual(t, draft, kopecksPtr(300000), nil)
		if draft.Source != "" {
			t.Fatalf("OCR fallback Source = %q, want empty", draft.Source)
		}
	})

	t.Run("non-FNS QR and plain image fall back to OCR or return ErrOCRUnavailable", func(t *testing.T) {
		t.Parallel()
		promoOnly := encodePNGBytes(t, renderQRImage(t, "https://example.com/receipt", 220))
		plainReceipt, err := os.ReadFile("testdata/receipt.png")
		if err != nil {
			t.Fatal(err)
		}

		for _, img := range [][]byte{promoOnly, plainReceipt} {
			if _, err := NewScanner(nil).Recognize(t.Context(), img); !errors.Is(err, ErrOCRUnavailable) {
				t.Fatalf("Recognize() without OCR error = %v, want ErrOCRUnavailable", err)
			}
			ocr := &recordingOCR{output: "Дата: 2026-12-09\nИТОГО: 950.00\n"}
			draft, err := NewScanner(ocr).Recognize(t.Context(), img)
			if err != nil || draft.Source != "" {
				t.Fatalf("Recognize() with OCR fallback = (%+v, %v)", draft, err)
			}
			if !ocr.called {
				t.Fatal("OCR fallback did not run")
			}
			assertDraftEqual(t, draft, kopecksPtr(95000), strPtr("2026-12-09"))
		}
	})

	t.Run("corrupt images fail cleanly with ErrInvalidImage without calling OCR", func(t *testing.T) {
		t.Parallel()
		validPNG := makeTestPNG(t, 64, 64)
		corruptPNG := append([]byte(nil), validPNG...)
		idatIdx := bytes.Index(corruptPNG, []byte("IDAT"))
		if idatIdx <= 0 || idatIdx+8 >= len(corruptPNG) {
			t.Fatal("missing IDAT in test PNG")
		}
		corruptPNG[idatIdx+6] ^= 0xFF
		corruptPNG[idatIdx+7] ^= 0xFF

		validJPEG := makeTestJPEG(t, 64, 64)
		sosIdx := bytes.Index(validJPEG, []byte{0xFF, 0xDA})
		if sosIdx <= 0 {
			t.Fatal("missing SOS in test JPEG")
		}
		corruptJPEG := append([]byte(nil), validJPEG[:sosIdx+12]...)

		for _, data := range [][]byte{corruptPNG, corruptJPEG, []byte("not an image")} {
			ocr := &recordingOCR{output: "ИТОГО: 100.00\n"}
			if _, err := NewScanner(ocr).Recognize(t.Context(), data); !errors.Is(err, ErrInvalidImage) {
				t.Fatalf("Recognize(corrupt) error = %v, want ErrInvalidImage", err)
			}
			if ocr.called {
				t.Fatal("OCR ran on corrupt image")
			}
		}
	})

	t.Run("cancelled scan does not start recognition", func(t *testing.T) {
		t.Parallel()
		ctx, cancel := context.WithCancel(t.Context())
		cancel()
		if _, err := NewScanner(nil).Recognize(ctx, makeTestPNG(t, 32, 32)); !errors.Is(err, context.Canceled) {
			t.Fatalf("Recognize() error = %v, want context.Canceled", err)
		}
	})

	t.Run("real scanner with Tesseract falls back cleanly on non-QR receipt", func(t *testing.T) {
		ocr, err := NewTesseract(t.Context())
		if err != nil {
			t.Skipf("Tesseract with rus and eng is required: %v", err)
		}
		photo, err := os.ReadFile("testdata/receipt.png")
		if err != nil {
			t.Fatal(err)
		}
		draft, err := NewScanner(ocr).Recognize(t.Context(), photo)
		if err != nil {
			t.Fatal(err)
		}
		assertDraftEqual(t, draft, kopecksPtr(320050), strPtr("2025-04-18"))
		if draft.Source != "" {
			t.Fatalf("OCR fallback Source = %q, want empty", draft.Source)
		}
	})
}

func TestScanQRWaitsForSlotThenReads(t *testing.T) {
	t.Parallel()
	scanner := NewScanner(nil)
	hold, err := scanner.gate.Acquire(context.Background(), ErrBusy)
	if err != nil {
		t.Fatal(err)
	}
	img := makeTestPNG(t, 32, 32)
	entered := make(chan struct{})
	scanner.gate.OnWaiting = func() { close(entered) }
	done := make(chan error, 1)
	go func() {
		_, scanErr := scanner.ScanQR(context.Background(), img)
		done <- scanErr
	}()
	select {
	case <-entered:
	case <-time.After(2 * time.Second):
		t.Fatal("ScanQR did not wait for the slot")
	}
	if _, err := scanner.ScanQR(context.Background(), img); !errors.Is(err, ErrBusy) {
		t.Fatalf("third ScanQR error = %v, want ErrBusy", err)
	}
	hold()
	if err := <-done; err != nil {
		t.Fatalf("queued ScanQR error = %v", err)
	}
}

func TestScanQRBusyWhenSlotWaitExpires(t *testing.T) {
	t.Parallel()
	scanner := NewScanner(nil)
	scanner.gate = documenttool.NewQueue(1, 1, 25*time.Millisecond)
	hold, err := scanner.gate.Acquire(context.Background(), ErrBusy)
	if err != nil {
		t.Fatal(err)
	}
	defer hold()
	img := makeTestPNG(t, 32, 32)
	if _, err := scanner.ScanQR(context.Background(), []byte("not an image")); !errors.Is(err, ErrInvalidImage) {
		t.Fatalf("invalid image error = %v, want ErrInvalidImage", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	scanner.gate.OnWaiting = func() { cancel() }
	if _, err := scanner.ScanQR(ctx, img); !errors.Is(err, context.Canceled) {
		t.Fatalf("canceled ScanQR error = %v, want context.Canceled", err)
	}
	scanner.gate.OnWaiting = nil
	started := time.Now()
	if _, err := scanner.ScanQR(context.Background(), img); !errors.Is(err, ErrBusy) {
		t.Fatalf("expired ScanQR error = %v, want ErrBusy", err)
	}
	if time.Since(started) > time.Second {
		t.Fatalf("slot wait lasted %s", time.Since(started))
	}
}
