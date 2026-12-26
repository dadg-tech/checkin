package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/app/invitations"
	"checkin/server/internal/auth"
	"checkin/server/internal/store"
)

type inviteRoutes struct {
	auth        *auth.Service
	invitations interface {
		invitations.Issuer
		invitations.HistoryReader
	}
}

func (a inviteRoutes) status(w http.ResponseWriter, r *http.Request) {
	history, err := invitations.FriendHistory(r.Context(), a.invitations, a.auth.UserID(r.Context()))
	if err != nil {
		inviteError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, history)
}

func (a inviteRoutes) create(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	invite, err := invitations.IssueFriend(r.Context(), a.invitations, a.auth.UserID(r.Context()), "http", key)
	if err != nil {
		inviteError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, invite)
}

func inviteError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, invitations.ErrMissingKey):
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ создания приглашения.", "Idempotency-Key")
	case errors.Is(err, store.ErrInvitesUnavailable):
		sendError(w, http.StatusServiceUnavailable, "invites_unavailable", "Приглашения через бота недоступны.", "")
	case errors.Is(err, store.ErrInviteQuota):
		sendError(w, http.StatusConflict, "invite_quota", "Все приглашения уже выданы.", "")
	case errors.Is(err, store.ErrInviteRevoked):
		sendError(w, http.StatusConflict, "invite_revoked", "Это приглашение отозвано.", "")
	default:
		internalError(w, r, err)
	}
}
