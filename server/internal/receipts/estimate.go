package receipts

import "context"

// RecognizeText skips QR decoding and receipt classification. A quote needs
// the original work names and prices, even when it also carries a fiscal QR.
func (s *Scanner) RecognizeText(ctx context.Context, data []byte) (string, error) {
	ocr, ok := s.ocr.(interface {
		RecognizeText(context.Context, []byte) (string, error)
	})
	if !ok {
		return "", ErrOCRUnavailable
	}
	return ocr.RecognizeText(ctx, data)
}
