package httpapi

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

const adminPageSize = 20

type adminRoutes struct {
	ops   *opsAPI
	store opsStore
}

func (a *opsAPI) adminHandler() http.Handler {
	admin := adminRoutes{ops: a, store: a.store}

	mux := http.NewServeMux()
	register(mux, prefix+"/admin/summary", route{"GET", admin.summary})
	register(mux, prefix+"/admin/analytics", route{"GET", admin.analytics})
	register(mux, prefix+"/admin/ops", route{"GET", admin.opsOverview})
	register(mux, prefix+"/admin/errors", route{"GET", admin.errorIssues})
	register(mux, prefix+"/admin/errors/{id}", route{"PATCH", admin.updateErrorIssue})
	register(mux, prefix+"/admin/users", route{"GET", admin.users})
	register(mux, prefix+"/admin/users/{id}/whitelist", route{"PUT", admin.setWhitelist})
	register(mux, prefix+"/admin/invites", route{"GET", admin.invites})
	register(mux, prefix+"/admin/invites/{id}", route{"DELETE", admin.revokeInvite})
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		session, err := a.auth.Session(r.Context())
		if err != nil {
			handleError(w, r, err)
			return
		}
		if !session.IsAdmin {
			sendError(w, http.StatusForbidden, "admin_required", "Раздел доступен только администратору беты.", "")
			return
		}
		// The system view polls these two endpoints every 30 seconds.
		poll := r.URL.Path == prefix+"/admin/ops" || r.URL.Path == prefix+"/admin/errors"
		remaining := a.auth.AdminRemaining(r.Context(), !poll && r.Method != http.MethodHead)
		if remaining <= 0 {
			sendError(w, http.StatusForbidden, "reauth_required", "Подтвердите вход для доступа к администрированию.", "")
			return
		}
		w.Header().Set("X-Checkin-Admin-Seconds", strconv.Itoa(int(remaining.Seconds())))
		mux.ServeHTTP(w, r)
	})
}

func (a adminRoutes) summary(w http.ResponseWriter, r *http.Request) {
	summary, err := a.store.AdminSummary(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, summary)
}

func adminOffset(w http.ResponseWriter, r *http.Request) (int, bool) {
	raw := r.URL.Query().Get("offset")
	if raw == "" {
		return 0, true
	}
	offset, err := strconv.Atoi(raw)
	if err != nil || offset < 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите неотрицательное смещение.", "offset")
		return 0, false
	}
	return offset, true
}

func (a adminRoutes) users(w http.ResponseWriter, r *http.Request) {
	offset, ok := adminOffset(w, r)
	if !ok {
		return
	}
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(search) > 100 {
		sendError(w, http.StatusBadRequest, "validation_error", "Запрос не должен превышать 100 символов.", "q")
		return
	}
	rows, err := a.store.AdminUsers(r.Context(), search, offset, adminPageSize+1)
	if err != nil {
		handleError(w, r, err)
		return
	}
	type member struct {
		store.AdminUser
		WhitelistLocked bool `json:"whitelistLocked"`
	}
	users := make([]member, min(len(rows), adminPageSize))
	for i := range users {
		users[i] = member{rows[i], a.store.IsWhitelistLocked(rows[i].TelegramID)}
	}
	sendJSON(w, http.StatusOK, struct {
		Users   []member `json:"users"`
		HasMore bool     `json:"hasMore"`
	}{users, len(rows) > adminPageSize})
}

func (a adminRoutes) setWhitelist(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	var input struct {
		Whitelisted *bool   `json:"whitelisted"`
		Note        *string `json:"note"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if input.Whitelisted == nil {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите, нужно ли выдать или убрать постоянный доступ.", "whitelisted")
		return
	}
	if input.Note != nil && utf8.RuneCountInString(strings.TrimSpace(*input.Note)) > 200 {
		sendError(w, http.StatusBadRequest, "validation_error", "Заметка не должна превышать 200 символов.", "note")
		return
	}
	userID := domain.UserID(id)
	if !*input.Whitelisted {
		user, err := a.store.User(r.Context(), userID)
		if err != nil {
			handleError(w, r, err)
			return
		}
		if a.store.IsWhitelistLocked(user.TelegramID) {
			sendError(w, http.StatusConflict, "whitelist_locked", "Этот аккаунт закреплён в настройках сервера.", "")
			return
		}
	}
	if err := a.store.SetWhitelist(r.Context(), userID, *input.Whitelisted, input.Note); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a adminRoutes) invites(w http.ResponseWriter, r *http.Request) {
	offset, ok := adminOffset(w, r)
	if !ok {
		return
	}
	rows, err := a.store.AdminInvites(r.Context(), offset, adminPageSize+1)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Invites []store.AdminInvite `json:"invites"`
		HasMore bool                `json:"hasMore"`
	}{rows[:min(len(rows), adminPageSize)], len(rows) > adminPageSize})
}

func (a adminRoutes) revokeInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	err := a.store.RevokeInvite(r.Context(), id)
	if errors.Is(err, store.ErrInviteRedeemed) {
		sendError(w, http.StatusConflict, "invite_redeemed", "По этому приглашению уже вступили в бету.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
