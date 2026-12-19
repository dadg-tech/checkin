package httpapi

import (
	"errors"
	"net/http"
	"strings"

	"checkin/server/internal/auth"
	"checkin/server/internal/store"
)

type inviteRoutes struct {
	auth        *auth.Service
	invitations *store.Invitations
}

func (a inviteRoutes) status(w http.ResponseWriter, r *http.Request) {
	status, err := a.invitations.Status(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		inviteError(w, r, err)
		return
	}
	items, err := a.invitations.List(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		inviteError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		store.InviteStatus
		Invites []store.FriendInvite `json:"invites"`
	}{status, items})
}

func (a inviteRoutes) create(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	if strings.TrimSpace(key) == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ создания приглашения.", "Idempotency-Key")
		return
	}
	invite, err := a.invitations.Create(r.Context(), a.auth.UserID(r.Context()), "http:"+key)
	if err != nil {
		inviteError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, invite)
}

func inviteError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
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
