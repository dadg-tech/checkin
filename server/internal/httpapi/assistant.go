package httpapi

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
)

func (a *API) registerAssistant(registerCar func(string, ...route)) {
	registerCar("/assistant", route{"GET", a.assistantStatus}, route{"POST", a.askAssistant})
}

func (a *API) assistantStatus(w http.ResponseWriter, r *http.Request) {
	var status struct {
		VisionAvailable        bool   `json:"visionAvailable,omitempty"`
		Available              bool   `json:"available"`
		Provider               string `json:"provider,omitempty"`
		ReceiptAIAvailable     bool   `json:"receiptAIAvailable,omitempty"`
		SymptomDraftAvailable  bool   `json:"symptomDraftAvailable,omitempty"`
		OwnerDraftsAvailable   bool   `json:"ownerDraftsAvailable,omitempty"`
		EstimateAuditAvailable bool   `json:"estimateAuditAvailable,omitempty"`
	}
	if a.ai.HasAssistant() || a.ai.HasVision() {
		club, _ := a.documentAIClub(r)
		scope := carRequest(r)
		owner := scope.ActorID == scope.UserID
		status.VisionAvailable = a.ai.HasVision() && club
		if a.ai.HasAssistant() {
			status.Available = a.aiAvailable(r, true)
			status.ReceiptAIAvailable = club
			status.EstimateAuditAvailable = club && owner
			status.SymptomDraftAvailable = club
			status.OwnerDraftsAvailable = status.EstimateAuditAvailable
		}
		if status.Available || status.ReceiptAIAvailable || status.VisionAvailable {
			status.Provider = a.ai.AssistantHost()
		}
	}
	sendJSON(w, http.StatusOK, status)
}

func (a *API) askAssistant(w http.ResponseWriter, r *http.Request) {
	if !a.requireAIClub(w, r) {
		return
	}
	if !a.ai.HasAssistant() {
		sendError(w, 503, "assistant_disabled", "ИИ не подключён. Доступны ответы по данным гаража.", "")
		return
	}
	var input ai.AssistantRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	input.Question = strings.TrimSpace(input.Question)
	if !input.Consent || input.Question == "" || utf8.RuneCountInString(input.Question) > 1200 || utf8.RuneCountInString(input.Facts) > 3200 {
		sendError(w, 400, "validation_error", "Проверьте длину вопроса и подтвердите отправку.", "")
		return
	}
	answer, err := a.ai.AskAssistant(r.Context(), aiScope(r), input)
	switch {
	case err == nil:
		sendJSON(w, 200, answer)
	case sendAIQuotaError(w, err):
	case errors.Is(err, ai.ErrAssistantHistory):
		sendError(w, 400, "validation_error", "В истории можно передать до четырёх пар вопроса и ответа, до 1200 символов в каждом поле.", "history")
	case errors.Is(err, ai.ErrPIIRejected):
		sendError(w, 400, "validation_error", "Удалите VIN, госномер, контакты и ссылки перед отправкой.", "")
	case errors.Is(err, ai.ErrBusy):
		sendError(w, 429, "assistant_busy", "Сервис занят. Повторите позже.", "")
	case errors.Is(err, ai.ErrRateLimited):
		w.Header().Set("Retry-After", "60")
		sendError(w, 429, "assistant_limit", "Слишком много вопросов. Подождите минуту.", "")
	default:
		sendError(w, 502, "assistant_unavailable", "ИИ не ответил. Сводка гаража доступна.", "")
	}
}

func aiScope(r *http.Request) ai.Scope {
	scope := carRequest(r)
	return ai.Scope{UserID: scope.ActorID, CarID: scope.CarID}
}

func (a *API) aiClub(r *http.Request) (bool, error) {
	user, err := a.store.User(r.Context(), carRequest(r).ActorID)
	if err != nil {
		return false, err
	}
	if user.Access.Tier == domain.TierClub {
		return true, nil
	}
	if a.auth.DevEnabled() && user.Access.AllowsWrite() {
		return a.store.HasDevGuestGrant(r.Context(), user.ID)
	}
	return false, nil
}

func (a *API) aiAvailable(r *http.Request, ownerOnly bool) bool {
	scope := carRequest(r)
	if !scope.WritesAllowed || (ownerOnly && scope.ActorID != scope.UserID) {
		return false
	}
	allowed, err := a.aiClub(r)
	return err == nil && allowed
}

func (a *API) requireAIClub(w http.ResponseWriter, r *http.Request) bool {
	if !carRequest(r).WritesAllowed {
		handleError(w, r, domain.ErrAccessReadOnly)
		return false
	}
	allowed, err := a.aiClub(r)
	if err != nil {
		handleError(w, r, err)
		return false
	}
	if !allowed {
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна участникам клуба.", "")
	}
	return allowed
}

func sendAIQuotaError(w http.ResponseWriter, err error) bool {
	if !errors.Is(err, ai.ErrQuotaExceeded) {
		return false
	}
	sendError(w, http.StatusTooManyRequests, "ai_quota_exceeded", "Месячный лимит запросов к ИИ исчерпан.", "")
	return true
}
