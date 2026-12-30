package httpapi

import (
	"context"
	"errors"
	"net/http"

	"checkin/server/internal/ai"
	"checkin/server/internal/auth"
	"checkin/server/internal/domain"
)

// aiAccessStore is the persistence port needed to verify club access.
type aiAccessStore interface {
	User(ctx context.Context, id domain.UserID) (domain.User, error)
	HasDevGuestGrant(ctx context.Context, userID domain.UserID) (bool, error)
}

// aiAccess owns admission checks for AI and document recognition features.
// Feature modules embed it instead of carrying auth and AI service couples
// themselves.
type aiAccess struct {
	ai               *ai.Service
	auth             *auth.Service
	store            aiAccessStore
	recognitionSlots chan struct{}
}

func (a *aiAccess) takeRecognitionSlot() bool {
	select {
	case a.recognitionSlots <- struct{}{}:
		return true
	default:
		return false
	}
}

func (a *aiAccess) aiClub(r *http.Request) (bool, error) {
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

func (a *aiAccess) aiAvailable(r *http.Request, ownerOnly bool) bool {
	scope := carRequest(r)
	if !scope.WritesAllowed || (ownerOnly && scope.ActorID != scope.UserID) {
		return false
	}
	allowed, err := a.aiClub(r)
	return err == nil && allowed
}

func (a *aiAccess) requireAIClub(w http.ResponseWriter, r *http.Request) bool {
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
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна по подписке.", "")
	}
	return allowed
}

func (a *aiAccess) documentAIClub(r *http.Request) (bool, error) {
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
	car, err := scope.vehicle.Car(r.Context())
	if err != nil {
		return false, err
	}
	if car.ArchivedAt != nil {
		return false, domain.ErrAccessReadOnly
	}
	return true, nil
}

func (a *aiAccess) requireDocumentAI(w http.ResponseWriter, r *http.Request, ownerOnly bool) bool {
	if !a.requireDocumentAIClub(w, r, ownerOnly) {
		return false
	}
	if !a.ai.HasAssistant() {
		sendError(w, http.StatusServiceUnavailable, "ai_disabled", "ИИ не подключён.", "")
		return false
	}
	return true
}

func (a *aiAccess) requireDocumentAIClub(w http.ResponseWriter, r *http.Request, ownerOnly bool) bool {
	club, err := a.documentAIClub(r)
	scope := carRequest(r)
	switch {
	case err != nil:
		handleError(w, r, err)
	case !club:
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна по подписке.", "")
	case ownerOnly && scope.ActorID != scope.UserID:
		sendError(w, http.StatusForbidden, "club_required", "Эта функция ИИ доступна владельцу автомобиля с подпиской.", "")
	default:
		return true
	}
	return false
}

func handleAIError(w http.ResponseWriter, err error, unavailableCode, unavailableMsg string) {
	if sendAIQuotaError(w, err) {
		return
	}
	switch {
	case errors.Is(err, ai.ErrBusy):
		sendError(w, http.StatusTooManyRequests, "ai_busy", "Сервис занят. Повторите позже.", "")
	case errors.Is(err, ai.ErrRateLimited):
		w.Header().Set("Retry-After", "60")
		sendError(w, http.StatusTooManyRequests, "ai_rate_limit", "Слишком много запросов. Подождите минуту.", "")
	default:
		sendError(w, http.StatusBadGateway, unavailableCode, unavailableMsg, "")
	}
}
