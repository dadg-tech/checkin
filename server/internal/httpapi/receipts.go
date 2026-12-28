package httpapi

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
)

// Hold admission through recognition so buffered uploads stay bounded. PDF
// recognition can acquire subprocess slots while an upload holds this slot.
const maxDocumentRecognitions = 2

var errBankStatement = errors.New("bank statement in receipt upload")

func (a *financeAPI) readReceipt(ctx context.Context, filename string, data []byte) (receipts.Draft, error) {
	if http.DetectContentType(data) == "application/pdf" {
		if banknotice.IsStatement(filename) {
			return receipts.Draft{}, errBankStatement
		}
		// Read the text layer only. Scans can still be attached and entered by hand.
		if a.metrics != nil {
			a.metrics.IncPDFInFlight()
			defer a.metrics.DecPDFInFlight()
		}
		ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
		defer cancel()
		text, err := intake.PDFText(ctx, data)
		if err != nil {
			return receipts.Draft{}, err
		}
		if banknotice.IsStatement(text) {
			return receipts.Draft{}, errBankStatement
		}
		return receipts.ExtractText(text, time.Now()), nil
	}
	if a.receipts == nil {
		return receipts.Draft{}, receipts.ErrOCRUnavailable
	}
	return a.receipts.Recognize(ctx, data)
}

func readDocumentUpload(w http.ResponseWriter, r *http.Request) (string, []byte, bool) {
	r.Body = http.MaxBytesReader(w, r.Body, domain.MaxAttachmentBytes+(64<<10))
	if err := r.ParseMultipartForm(1 << 20); err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			attachmentTooLarge(w)
		} else {
			sendError(w, http.StatusBadRequest, "invalid_attachment", "Передайте фото в поле file.", "file")
		}
		return "", nil, false
	}
	defer r.MultipartForm.RemoveAll()

	file, header, err := r.FormFile("file")
	if err != nil {
		sendError(w, http.StatusBadRequest, "invalid_attachment", "Добавьте фото чека или сметы.", "file")
		return "", nil, false
	}
	defer file.Close()
	if header.Size > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return "", nil, false
	}
	data, err := io.ReadAll(file)
	if err != nil {
		internalError(w, r, err)
		return "", nil, false
	}

	return header.Filename, data, true
}

func (a *financeAPI) recognizeReceipt(w http.ResponseWriter, r *http.Request) {
	if !a.takeRecognitionSlot() {
		receiptRecognitionBusy(w)
		return
	}
	defer func() { <-a.recognitionSlots }()
	if !requireRUBSource(w, r) {
		return
	}

	filename, data, ok := readDocumentUpload(w, r)
	if !ok {
		return
	}
	draft, err := a.readReceipt(r.Context(), filename, data)
	switch {
	case err == nil:
		var text string
		if r.PostForm.Get("includeOcrText") == "true" && a.ai.HasAssistant() &&
			draft.Source != domain.QR && !draft.Rejected && draft.OCRText != "" {
			if club, _ := a.documentAIClub(r); club {
				runes := []rune(strings.TrimSpace(ai.RedactPII(draft.OCRText)))
				text = string(runes[:min(len(runes), 6000)])
			}
		}
		sendJSON(w, http.StatusOK, struct {
			receipts.Draft
			OCRText string `json:"ocrText,omitempty"`
		}{draft, text})
	case errors.Is(err, errBankStatement):
		sendError(w, http.StatusUnprocessableEntity, "bank_statement", "Это банковская выписка. Загрузите её в разделе «Расходы» → «Выписка из банка».", "file")
	case errors.Is(err, receipts.ErrInvalidImage):
		sendError(w, http.StatusUnprocessableEntity, "invalid_image", "Не удалось прочитать фото. Выберите JPEG, PNG или WebP меньшего разрешения.", "file")
	case errors.Is(err, receipts.ErrBusy), errors.Is(err, intake.ErrPDFBusy):
		receiptRecognitionBusy(w)
	case errors.Is(err, receipts.ErrOCRUnavailable):
		sendError(w, http.StatusServiceUnavailable, "receipt_ocr_unavailable", "Распознавание фото недоступно.", "")
	default:
		if r.Context().Err() != nil {
			return
		}
		slog.Warn("recognize receipt", "error", err)
		sendError(w, http.StatusServiceUnavailable, "receipt_ocr_failed", "Не удалось распознать чек. Попробуйте ещё раз.", "")
	}
}

func (a *financeAPI) parseReceiptQR(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	var input struct {
		Text string `json:"text"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}

	draft, err := receipts.ParseQR(input.Text)
	if err != nil {
		sendError(w, http.StatusUnprocessableEntity, "invalid_receipt_qr", "Не удалось прочитать QR-код чека.", "text")
		return
	}
	var duplicateID *int64
	if draft.OFDFiscalKey != "" {
		id, found, err := carRequest(r).finance.ExpenseIDByOFDFiscalKey(r.Context(), draft.OFDFiscalKey)
		if err != nil {
			handleError(w, r, err)
			return
		}
		if found {
			duplicateID = &id
		}
	}
	sendJSON(w, http.StatusOK, struct {
		receipts.Draft
		DuplicateExpenseID *int64 `json:"duplicateExpenseId,omitempty"`
	}{draft, duplicateID})
}

func receiptRecognitionBusy(w http.ResponseWriter) {
	sendError(w, http.StatusServiceUnavailable, "receipt_ocr_busy", "Распознаётся другой файл. Попробуйте ещё раз.", "")
}
