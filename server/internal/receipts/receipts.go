package receipts

import (
	"context"
	"errors"

	"checkin/server/internal/domain"
)

type DocumentKind string

const (
	DocumentGeneric     DocumentKind = ""
	DocumentBankReceipt DocumentKind = "bank_receipt"
	DocumentOFDReceipt  DocumentKind = "ofd_receipt"
)

// Draft holds fields confidently extracted from a receipt or estimate photo.
// Missing or ambiguous fields are left nil. Category, LitersML, Comment and
// Kind are internal hints for local intake parsing and are not part of the
// receipt upload HTTP contract.
type Draft struct {
	AmountKopecks *domain.Kopecks      `json:"amountKopecks"`
	Date          *string              `json:"date"`
	Source        domain.EntrySource   `json:"source,omitempty"`
	Items         []domain.ReceiptItem `json:"items,omitempty"`
	NeedsReview   bool                 `json:"needsReview,omitempty"`
	Category      domain.Category      `json:"-"`
	LitersML      *int64               `json:"-"`
	Comment       string               `json:"-"`
	OCRText       string               `json:"-"`
	OFDFiscalKey  string               `json:"ofdFiscalKey,omitempty"`
	Kind          DocumentKind         `json:"-"`
	// Rejected marks refunds, foreign-currency documents and negative bank
	// amounts. Free-text intake must not recover an amount from these.
	Rejected bool `json:"-"`
}

// Recognizer extracts a receipt draft from raw image bytes.
type Recognizer interface {
	Recognize(context.Context, []byte) (Draft, error)
}

var (
	// ErrInvalidImage indicates unsupported, empty, oversize, or corrupt image input.
	ErrInvalidImage = errors.New("invalid receipt image")
	// ErrBusy indicates the recognizer wait line is full or the wait for a free slot expired.
	ErrBusy = errors.New("receipt recognizer busy")
	// ErrOCRUnavailable indicates OCR fallback is not configured or unavailable.
	ErrOCRUnavailable = errors.New("receipt ocr unavailable")
	// ErrInvalidQR indicates QR payload text is not a valid FNS purchase receipt QR.
	ErrInvalidQR = errors.New("invalid receipt qr")
)
