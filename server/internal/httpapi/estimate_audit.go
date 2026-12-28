package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func (a *financeAPI) auditEstimate(w http.ResponseWriter, r *http.Request) {
	if !a.requireDocumentAI(w, r, false) {
		return
	}
	var request struct {
		Consent      bool   `json:"consent"`
		EstimateText string `json:"estimateText"`
	}
	if !decodeJSON(w, r, &request) {
		return
	}
	text, ok := validateDocumentAIText(w, request.Consent, request.EstimateText, "estimateText", 8000)
	if !ok {
		return
	}
	input, err := ai.LoadEstimateAuditInput(r.Context(), carRequest(r).aiCar, text, domain.Today(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.ai.AuditEstimate(r.Context(), aiScope(r), input)
	if err != nil {
		sendDocumentAIError(w, err, "estimateText")
		return
	}
	car, err := carRequest(r).aiCar.Car(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	logs, err := carRequest(r).aiCar.RecentServiceLogs(r.Context(), 100)
	if err != nil {
		handleError(w, r, err)
		return
	}
	estimate := domain.ParseEstimate(text)
	markupFlags := domain.EstimateMarkupFlags(estimate)
	if markupFlags == nil {
		markupFlags = []domain.EstimateMarkupFlag{}
	}
	duplicateWork := domain.EstimateDuplicateWork(estimate, logs, domain.Today(), car.OdometerKm)
	if duplicateWork == nil {
		duplicateWork = []domain.DuplicateWorkFlag{}
	}
	sendJSON(w, http.StatusOK, struct {
		ai.EstimateAuditResult
		MarkupFlags   []domain.EstimateMarkupFlag `json:"markupFlags"`
		DuplicateWork []domain.DuplicateWorkFlag  `json:"duplicateWork"`
	}{EstimateAuditResult: result, MarkupFlags: markupFlags, DuplicateWork: duplicateWork})
}

func validateDocumentAIText(w http.ResponseWriter, consent bool, text, field string, limit int) (string, bool) {
	text = strings.TrimSpace(text)
	if !consent || text == "" || strings.ContainsRune(text, 0) || utf8.RuneCountInString(text) > limit {
		sendError(w, http.StatusBadRequest, "validation_error", "Проверьте длину текста и подтвердите отправку.", field)
		return "", false
	}
	if ai.ContainsDocumentPII(text) {
		sendDocumentAIError(w, ai.ErrPIIRejected, field)
		return "", false
	}
	return text, true
}

func sendDocumentAIError(w http.ResponseWriter, err error, field string) {
	switch {
	case sendAIQuotaError(w, err):
	case errors.Is(err, ai.ErrPIIRejected):
		sendError(w, http.StatusBadRequest, "validation_error", "Удалите VIN, госномер, контакты и ссылки перед отправкой.", field)
	case errors.Is(err, ai.ErrRateLimited):
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "ai_rate_limit", "Слишком много запросов. Подождите минуту.", "")
	case errors.Is(err, ai.ErrBusy):
		sendError(w, http.StatusTooManyRequests, "ai_busy", "Сервис занят. Повторите позже.", "")
	default:
		sendError(w, http.StatusBadGateway, "ai_unavailable", "ИИ не смог обработать текст. Повторите позже.", "")
	}
}
