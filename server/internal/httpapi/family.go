package httpapi

import (
	"context"
	"net/http"
	"strconv"

	"checkin/server/internal/app/invitations"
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
	var input struct {
		Role string `json:"role"`
	}
	if !decodeOptionalJSON(w, r, &input) {
		return
	}
	role := input.Role
	if role == "" {
		role = string(domain.RoleEditor)
	}
	scope := carRequest(r)
	write := func(ctx context.Context, ownerID domain.UserID, carID domain.CarID, key string) (store.FamilyInvite, store.FamilyStatus, error) {
		return a.store.CreateFamilyInviteRole(ctx, ownerID, carID, key, role)
	}
	invite, status, err := invitations.IssueFamily(r.Context(), scope.CarScope, a.invitations.Username(), key, write)
	if err != nil {
		handleError(w, r, err)
		return
	}
	type issued struct {
		store.FamilyInvite
		Remaining int `json:"remaining"`
		Limit     int `json:"limit"`
	}
	sendJSON(w, http.StatusCreated, issued{invite, status.Remaining, status.Limit})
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
	if err := invitations.RequireOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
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

func (a *authAPI) updateFamilyMemberRole(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if err := invitations.RequireOwner(scope.CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	id, err := strconv.ParseInt(r.PathValue("userId"), 10, 64)
	if err != nil || id <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	var input struct {
		Role string `json:"role"`
	}
	if !decodeJSON(w, r, &input) {
		return
	}
	if err := a.store.UpdateFamilyMemberRole(r.Context(), scope.ActorID, domain.UserID(id), scope.CarID, input.Role); err != nil {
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
	if err := invitations.RedeemFamily(r.Context(), a.store, a.auth.UserID(r.Context()), input.Code); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *authAPI) familyBudget(w http.ResponseWriter, r *http.Request) {
	budget, err := carRequest(r).family.FamilyBudget(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, budget)
}

func (a *authAPI) saveFamilyBudget(w http.ResponseWriter, r *http.Request) {
	if err := invitations.RequireOwner(carRequest(r).CarScope); err != nil {
		handleError(w, r, err)
		return
	}
	var input domain.FamilyBudgetInput
	if !decodeJSON(w, r, &input) {
		return
	}
	budget, err := carRequest(r).family.SaveFamilyBudget(r.Context(), input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, budget)
}

func (a *authAPI) familySettlement(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	settlement, err := carRequest(r).family.FamilySettlement(r.Context(), query.Get("from"), query.Get("to"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, settlement)
}

func (a *authAPI) familyLinksAvailable() bool {
	return a.invitations != nil && a.invitations.Available()
}
