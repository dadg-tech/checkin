package httpapi

import (
	"net/http"
	"net/url"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *authAPI) familyStatus(w http.ResponseWriter, r *http.Request) {
	status, err := a.store.FamilyStatus(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, status)
}

func (a *authAPI) createFamilyInvite(w http.ResponseWriter, r *http.Request) {
	if !a.familyLinksAvailable() {
		handleError(w, r, store.ErrInvitesUnavailable)
		return
	}
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	scope := carRequest(r)
	invite, status, err := a.store.CreateFamilyInvite(r.Context(), scope.ActorID, scope.CarID, "family:"+key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	type issued struct {
		store.FamilyInvite
		Remaining int `json:"remaining"`
		Limit     int `json:"limit"`
	}
	sendJSON(w, http.StatusCreated, issued{a.linkInvite(invite), status.Remaining, status.Limit})
}

func (a *authAPI) revokeFamilyInvite(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := a.store.RevokeFamilyInvite(r.Context(), a.auth.UserID(r.Context()), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *authAPI) removeFamilyMember(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.ActorID != scope.UserID {
		handleError(w, r, store.ErrFamilyForbidden)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("userId"), 10, 64)
	if err != nil || id <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	if err := a.store.RemoveFamilyMember(r.Context(), scope.ActorID, domain.UserID(id), scope.CarID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *authAPI) redeemFamilyInvite(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Code string `json:"code"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	code := normalizeFamilyInviteCode(input.Code)
	if code == "" {
		handleError(w, r, store.ErrInviteInvalid)
		return
	}
	user, err := a.store.User(r.Context(), a.auth.UserID(r.Context()))
	if err != nil {
		handleError(w, r, err)
		return
	}
	if _, err = a.store.AdmitGarageMember(r.Context(), user.TelegramID, user.DisplayName, code); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func normalizeFamilyInviteCode(raw string) string {
	value := strings.TrimSpace(raw)
	if strings.Contains(value, "://") {
		link, err := url.Parse(value)
		if err != nil || link.Scheme != "https" || !strings.EqualFold(link.Host, "t.me") || link.User != nil {
			return ""
		}
		bot := strings.TrimPrefix(link.Path, "/")
		start := link.Query()["start"]
		if bot == "" || strings.Contains(bot, "/") || len(start) != 1 || !strings.HasPrefix(start[0], "fam_") {
			return ""
		}
		value = start[0]
	} else if len(value) == 22 {
		// A random raw code can itself begin with fam_ or inv_.
		return value
	}
	code, _ := strings.CutPrefix(value, "fam_")
	if len(code) != 22 {
		return ""
	}
	return code
}

func (a *authAPI) familyLinksAvailable() bool {
	return a.invitations != nil && a.invitations.Available()
}

func (a *authAPI) linkInvite(invite store.FamilyInvite) store.FamilyInvite {
	if a.invitations == nil {
		return invite
	}
	return invite.WithLinks(a.invitations.Username())
}
