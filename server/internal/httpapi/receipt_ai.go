package httpapi

import (
	"net/http"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/banknotice"
	"checkin/server/internal/domain"
	"checkin/server/internal/receipts"
)

type receiptAIResponse struct {
	ai.ReceiptAIResult
	Parser     string `json:"parser"`
	AIMetricID int64  `json:"aiMetricId"`
}

func (a *financeAPI) recognizeReceiptAI(w http.ResponseWriter, r *http.Request) {
	if !requireRUBSource(w, r) {
		return
	}
	if !a.requireDocumentAI(w, r, false) {
		return
	}
	var request struct {
		Consent bool   `json:"consent"`
		Text    string `json:"text"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	text, ok := validateDocumentAIText(w, request.Consent, request.Text, "text", 6000)
	if !ok {
		return
	}
	if banknotice.IsStatement(text) || receipts.ExtractText(text, time.Now()).Rejected {
		sendError(w, http.StatusUnprocessableEntity, "invalid_receipt", "Нужен чек покупки в рублях.", "text")
		return
	}
	result, metricID, err := a.ai.ParseReceiptText(r.Context(), aiScope(r), ai.ReceiptAIInput{
		Text: text, Today: domain.Today(),
	})
	if err != nil {
		sendDocumentAIError(w, err, "text")
		return
	}
	sendJSON(w, http.StatusOK, receiptAIResponse{ReceiptAIResult: result, Parser: "ai", AIMetricID: metricID})
}
