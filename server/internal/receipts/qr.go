package receipts

import (
	"context"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"checkin/server/internal/documenttool"
	"checkin/server/internal/domain"
	"github.com/makiuchi-d/gozxing"
	multiqrcode "github.com/makiuchi-d/gozxing/multi/qrcode"
)

const maxQRTextBytes = 4096

func ParseQR(text string) (Draft, error) {
	if len(text) > maxQRTextBytes {
		return Draft{}, ErrInvalidQR
	}
	text = strings.TrimSpace(text)
	if strings.IndexFunc(text, unicode.IsSpace) >= 0 || strings.ContainsAny(text, ":/?#") ||
		strings.HasPrefix(text, "&") || strings.HasSuffix(text, "&") || strings.Contains(text, "&&") {
		return Draft{}, ErrInvalidQR
	}
	fields, err := url.ParseQuery(text)
	if err != nil {
		return Draft{}, ErrInvalidQR
	}
	for _, field := range [...]string{"t", "s", "n", "fn", "i", "fp"} {
		if len(fields[field]) > 1 {
			return Draft{}, ErrInvalidQR
		}
	}
	if operation := fields["n"]; len(operation) == 1 && operation[0] != "1" {
		return Draft{}, ErrInvalidQR
	}

	timestamp := fields.Get("t")
	layout := "20060102T1504"
	if len(timestamp) == len("20060102T150405") {
		layout = "20060102T150405"
	}
	parsed, err := time.Parse(layout, timestamp)
	if err != nil || parsed.Year() < minPlausibleYear || parsed.Format(layout) != timestamp {
		return Draft{}, ErrInvalidQR
	}
	amount, ok := parseQRAmount(fields.Get("s"))
	if !ok {
		return Draft{}, ErrInvalidQR
	}
	date := parsed.Format(time.DateOnly)
	return Draft{
		AmountKopecks: &amount,
		Date:          &date,
		Source:        domain.QR,
		OFDFiscalKey:  qrFiscalKey(fields),
	}, nil
}

// qrFiscalKey builds the canonical FNS receipt identity from the fiscal drive,
// receipt number and fiscal sign. Partial or ambiguous values yield no key.
func qrFiscalKey(fields url.Values) string {
	fn, number, fp := fields.Get("fn"), fields.Get("i"), fields.Get("fp")
	if fn == "" || number == "" || fp == "" || strings.ContainsAny(fn+number+fp, ":") {
		return ""
	}
	return fn + ":" + number + ":" + fp
}

func parseQRAmount(raw string) (domain.Kopecks, bool) {
	whole, fraction, hasFraction := strings.Cut(raw, ".")
	rubles, err := strconv.ParseUint(whole, 10, 64)
	if err != nil || rubles > uint64(maxReceiptKopecks)/100 {
		return 0, false
	}
	var kopecks uint64
	if hasFraction {
		if len(fraction) == 0 || len(fraction) > 2 {
			return 0, false
		}
		kopecks, err = strconv.ParseUint(fraction, 10, 8)
		if err != nil {
			return 0, false
		}
		if len(fraction) == 1 {
			kopecks *= 10
		}
	}
	amount := domain.Kopecks(rubles*100 + kopecks)
	return amount, amount > 0 && amount <= maxReceiptKopecks
}

type Scanner struct {
	ocr  Recognizer
	gate *documenttool.Queue
}

func NewScanner(ocr Recognizer) *Scanner {
	return &Scanner{ocr: ocr, gate: documenttool.NewQueue(defaultMaxConcurrency, 1, defaultRecognizeTimeout)}
}

func (s *Scanner) Recognize(ctx context.Context, data []byte) (Draft, error) {
	draft, err := s.ScanQR(ctx, data)
	if err != nil {
		return Draft{}, err
	}
	if draft.Source == domain.QR {
		// A fiscal QR supplies the total and date but no products. OCR can
		// add rows without replacing either value or making OCR mandatory.
		if s.ocr != nil {
			if photo, err := s.ocr.Recognize(ctx, data); err == nil {
				draft.Items, draft.NeedsReview = photo.Items, photo.NeedsReview
			}
			if err := ctx.Err(); err != nil {
				return Draft{}, err
			}
		}
		return draft, nil
	}
	if s.ocr == nil {
		return Draft{}, ErrOCRUnavailable
	}
	return s.ocr.Recognize(ctx, data)
}

// ScanQR reads only the fiscal QR, returning an empty draft when none is
// identifiable. Callers that already have OCR text can avoid a second pass.
func (s *Scanner) ScanQR(ctx context.Context, data []byte) (Draft, error) {
	if err := ctx.Err(); err != nil {
		return Draft{}, err
	}
	contentType, err := inspectImage(data)
	if err != nil {
		return Draft{}, err
	}
	releaseSlot, err := s.gate.Acquire(ctx, ErrBusy)
	if err != nil {
		return Draft{}, err
	}

	qrCtx, cancel := context.WithTimeout(ctx, defaultRecognizeTimeout)
	defer cancel()
	release, err := documenttool.Acquire(qrCtx, ErrBusy)
	if err != nil {
		releaseSlot()
		return Draft{}, err
	}
	type result struct {
		draft Draft
		err   error
	}
	done := make(chan result, 1)
	go func() {
		// Decoding may outlive the caller. Only the worker can return capacity.
		draft, err := scanQRImage(qrCtx, contentType, data)
		release()
		releaseSlot()
		done <- result{draft, err}
	}()

	select {
	case <-qrCtx.Done():
		return Draft{}, qrCtx.Err()
	case res := <-done:
		if err := qrCtx.Err(); err != nil {
			return Draft{}, err
		}
		return res.draft, res.err
	}
}

func scanQRImage(ctx context.Context, contentType string, data []byte) (Draft, error) {
	img, err := decodeImage(contentType, data)
	if err != nil {
		return Draft{}, err
	}
	if err := ctx.Err(); err != nil {
		return Draft{}, err
	}
	bitmap, err := gozxing.NewBinaryBitmapFromImage(img)
	if err != nil {
		return Draft{}, err
	}
	if err := ctx.Err(); err != nil {
		return Draft{}, err
	}
	results, err := multiqrcode.NewQRCodeMultiReader().DecodeMultiple(bitmap, map[gozxing.DecodeHintType]any{
		gozxing.DecodeHintType_TRY_HARDER: true,
	})
	if err != nil {
		return Draft{}, nil
	}

	var matchedText string
	var matched Draft
	for _, result := range results {
		text := strings.TrimSpace(result.GetText())
		if text == matchedText {
			continue
		}
		draft, err := ParseQR(text)
		if err != nil {
			continue
		}
		if matchedText != "" {
			return Draft{}, nil
		}
		matchedText, matched = text, draft
	}
	return matched, nil
}
