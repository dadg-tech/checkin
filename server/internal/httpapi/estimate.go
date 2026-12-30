package httpapi

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/ai"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/intake"
	"checkin/server/internal/receipts"
	"checkin/server/internal/store"
)

type recognizeEstimateRequest struct {
	ExpenseID    int64   `json:"expenseId"`
	AttachmentID int64   `json:"attachmentId"`
	Text         *string `json:"text"`
	UseAI        bool    `json:"useAi"`
}

type estimateDraft struct {
	ScannedPages   int                     `json:"scannedPages,omitempty"`
	Text           string                  `json:"text"`
	Parser         string                  `json:"parser,omitempty"`
	AIItems        []ai.EstimateParsedLine `json:"aiItems,omitempty"`
	AITotalKopecks *int64                  `json:"aiTotalKopecks,omitempty"`
	AIOdometerKm   *int64                  `json:"aiOdometerKm,omitempty"`
	AIDate         string                  `json:"aiDate,omitempty"`
	AIWarnings     []string                `json:"aiWarnings,omitempty"`
	AIMetricID     int64                   `json:"aiMetricId,omitempty"`
}

// Use the scoped attachment ID so a saved document can be reviewed again.
func (a *financeAPI) readSavedEstimateDocument(w http.ResponseWriter, r *http.Request, input recognizeEstimateRequest) (string, []byte, bool) {
	if input.ExpenseID <= 0 || input.AttachmentID <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите платёж и файл заказ-наряда.", "attachmentId")
		return "", nil, false
	}
	scope := carRequest(r)
	expense, err := scope.finance.ExpenseByID(r.Context(), input.ExpenseID)
	if err != nil {
		handleError(w, r, err)
		return "", nil, false
	}
	if scope.Role == string(domain.RoleEditor) && (expense.CreatedBy == nil || expense.CreatedBy.ID != scope.ActorID) {
		handleError(w, r, store.ErrRecordForbidden)
		return "", nil, false
	}
	att, err := scope.finance.Attachment(r.Context(), input.AttachmentID)
	if err != nil {
		handleError(w, r, err)
		return "", nil, false
	}
	if att.ExpenseID == nil || *att.ExpenseID != expense.ID {
		handleError(w, r, store.ErrNotFound)
		return "", nil, false
	}
	file, err := a.media.openAttachment(scope.CarScope, att.FilePath)
	if err != nil {
		handleError(w, r, store.ErrNotFound)
		return "", nil, false
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, domain.MaxAttachmentBytes+1))
	if err != nil {
		internalError(w, r, err)
		return "", nil, false
	}
	if len(data) > domain.MaxAttachmentBytes {
		attachmentTooLarge(w)
		return "", nil, false
	}
	return att.OriginalName, data, true
}

func (a *financeAPI) recognizeEstimate(w http.ResponseWriter, r *http.Request) {
	if !a.takeRecognitionSlot() {
		estimateRecognitionBusy(w)
		return
	}
	defer func() { <-a.recognitionSlots }()

	var input recognizeEstimateRequest
	mediaType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if mediaType == "application/json" {
		if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 256<<10), &input) {
			return
		}
		if input.UseAI && !a.requireEstimateAI(w, r) {
			return
		}
		if input.Text != nil {
			if !input.UseAI || input.ExpenseID != 0 || input.AttachmentID != 0 {
				sendError(w, 400, "validation_error", "Передайте текст для разбора через ИИ или укажите сохранённый файл.", "text")
				return
			}
			a.sendEstimateDraft(w, r, *input.Text, true, "text", 0)
			return
		}
	}
	var filename string
	var data []byte
	var ok bool
	if mediaType == "application/json" {
		filename, data, ok = a.readSavedEstimateDocument(w, r, input)
	} else {
		filename, data, ok = readDocumentUpload(w, r)
		if ok {
			value := r.PostForm.Get("useAi")
			input.UseAI = value == "1" || value == "true"
			if input.UseAI && !a.requireEstimateAI(w, r) {
				return
			}
		}
	}
	if !ok {
		return
	}
	if banknotice.IsStatement(filename) {
		sendError(w, 422, "bank_statement", "Это банковская выписка. Загрузите её в разделе «Расходы» → «Выписка из банка».", "file")
		return
	}
	contentType := http.DetectContentType(data)
	switch contentType {
	case "application/pdf":
		if a.metrics != nil {
			a.metrics.IncPDFInFlight()
			defer a.metrics.DecPDFInFlight()
		}
	case "image/jpeg", "image/png", "image/webp":
	default:
		sendError(w, 422, "invalid_attachment", "Выберите JPEG, PNG, WebP или PDF.", "file")
		return
	}

	ocr, _ := a.receipts.(intake.TextRecognizer)
	ocrTimeout := 38 * time.Second
	if input.UseAI {
		ocrTimeout = 22 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), ocrTimeout)
	defer cancel()
	text, pages, err := intake.NewEngine(ocr, nil, nil).DocumentTextWithCoverage(ctx, data, contentType)
	switch {
	case r.Context().Err() != nil:
		return
	case errors.Is(err, receipts.ErrBusy), errors.Is(err, intake.ErrPDFBusy):
		estimateRecognitionBusy(w)
	case errors.Is(err, receipts.ErrOCRUnavailable):
		sendError(w, 503, "estimate_ocr_unavailable", "Распознавание фото недоступно. Вставьте текст сметы.", "file")
	case err != nil:
		sendError(w, 422, "estimate_no_text", "Не удалось прочитать смету. Вставьте текст вручную.", "file")
	default:
		a.sendEstimateDraft(w, r, text, input.UseAI, "file", pages)
	}
}

func (a *financeAPI) requireEstimateAI(w http.ResponseWriter, r *http.Request) bool {
	scope := carRequest(r)
	if !scope.WritesAllowed {
		handleError(w, r, domain.ErrAccessReadOnly)
		return false
	}
	user, err := a.store.User(r.Context(), scope.ActorID)
	if err != nil {
		handleError(w, r, err)
		return false
	}
	if scope.ActorID != scope.UserID || user.Access.Tier != domain.TierClub {
		sendError(w, 403, "club_required", "Разбор через ИИ доступен владельцам машины с активной подпиской.", "")
		return false
	}
	return true
}

func (a *financeAPI) sendEstimateDraft(w http.ResponseWriter, r *http.Request, text string, useAI bool, field string, pages int) {
	text = strings.TrimSpace(text)
	switch {
	case text == "" || !utf8.ValidString(text):
		sendError(w, 422, "estimate_no_text", "Не удалось прочитать смету. Вставьте текст вручную.", field)
		return
	case banknotice.IsStatement(text):
		sendError(w, 422, "bank_statement", "Это банковская выписка. Загрузите её в разделе «Расходы» → «Выписка из банка».", field)
		return
	case utf8.RuneCountInString(text) > 20000:
		sendError(w, 422, "estimate_too_long", "Смета длиннее 20 000 символов. Вставьте нужные строки вручную.", field)
		return
	}

	draft := estimateDraft{Text: text, ScannedPages: pages}
	if useAI {
		car, err := carRequest(r).finance.Car(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		parsed, id, err := a.ai.ParseEstimateText(r.Context(), aiScope(r), ai.EstimateParseInput{
			CarLabel: car.BodyCode, OCRText: text, Operations: domain.Operations(),
		})
		if r.Context().Err() != nil || sendAIQuotaError(w, err) {
			return
		}
		if err != nil {
			draft.Parser = "local"
			draft.AIWarnings = []string{"ИИ не смог разобрать смету. Проверьте строки по исходному тексту."}
		} else {
			draft.Parser, draft.AIMetricID = "ai", id
			draft.AIItems, draft.AIWarnings = parsed.Items, parsed.Warnings
			draft.AITotalKopecks, draft.AIOdometerKm, draft.AIDate = parsed.TotalKopecks, parsed.OdometerKm, parsed.Date
		}
	}
	sendJSON(w, http.StatusOK, draft)
}

func estimateRecognitionBusy(w http.ResponseWriter) {
	sendError(w, 503, "estimate_busy", "Сейчас распознаётся другой файл. Попробуйте ещё раз.", "")
}
