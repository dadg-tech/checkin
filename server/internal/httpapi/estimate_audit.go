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

func (a *API) auditEstimate(w http.ResponseWriter, r *http.Request) {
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
	input, err := ai.LoadEstimateAuditInput(r.Context(), carRequest(r).repo, text, domain.Today(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.ai.AuditEstimate(r.Context(), aiScope(r), input)
	if err != nil {
		sendDocumentAIError(w, err, "estimateText")
		return
	}
	sendJSON(w, http.StatusOK, result)
}

func (a *API) documentAIClub(r *http.Request) (bool, error) {
	scope := carRequest(r)
	if !scope.WritesAllowed {
		return false, domain.ErrAccessReadOnly
	}
	user, err := a.store.User(r.Context(), scope.ActorID)
	if err != nil {
		return false, err
	}
	if !user.Access.AllowsWrite() {
		return false, domain.ErrAccessReadOnly
	}
	if user.Access.Tier != domain.TierClub {
		return false, nil
	}
	car, err := scope.repo.Car(r.Context())
	if err != nil {
		return false, err
	}
	if car.ArchivedAt != nil {
		return false, domain.ErrAccessReadOnly
	}
	return true, nil
}

func (a *API) requireDocumentAI(w http.ResponseWriter, r *http.Request, ownerOnly bool) bool {
	if !a.requireDocumentAIClub(w, r, ownerOnly) {
		return false
	}
	if !a.ai.HasAssistant() {
		sendError(w, http.StatusServiceUnavailable, "ai_disabled", "ИИ не подключён.", "")
		return false
	}
	return true
}

func (a *API) requireDocumentAIClub(w http.ResponseWriter, r *http.Request, ownerOnly bool) bool {
	club, err := a.documentAIClub(r)
	scope := carRequest(r)
	switch {
	case err != nil:
		handleError(w, r, err)
	case !club:
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна участникам клуба.", "")
	case ownerOnly && scope.ActorID != scope.UserID:
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна владельцу автомобиля с доступом в клуб.", "")
	default:
		return true
	}
	return false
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
