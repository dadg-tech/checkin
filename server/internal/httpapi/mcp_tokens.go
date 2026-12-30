package httpapi

import (
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/garagemcp"
	"checkin/server/internal/store"
)

func (a *integrationsAPI) mcpTokens(w http.ResponseWriter, r *http.Request) {
	items, err := a.store.MCPTokens(r.Context(), a.auth.UserID(r.Context()), time.Now())
	if err != nil {
		internalError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[store.MCPToken]{items})
}

func (a *integrationsAPI) issueMCPToken(w http.ResponseWriter, r *http.Request) {
	var input struct {
		Name   string   `json:"name"`
		Scopes []string `json:"scopes"`
	}
	input.Scopes = []string{"write"} // Clients released before scope selection.
	if !decodeJSON(w, r, &input) {
		return
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Введите название клиента.", "name")
		return
	}
	if err := domain.ValidateLength("name", name, 80); err != nil {
		handleError(w, r, err)
		return
	}
	scopes, err := store.ParseMCPScopes(input.Scopes)
	if err != nil {
		handleError(w, r, err)
		return
	}
	token, digest := garagemcp.GenerateToken()
	item, err := a.store.IssueMCPToken(r.Context(), a.auth.UserID(r.Context()), name, digest[:], time.Now(), scopes)
	if err != nil {
		internalError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, struct {
		Token string         `json:"token"`
		Item  store.MCPToken `json:"item"`
	}{token, item})
}

func (a *integrationsAPI) revokeMCPToken(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := a.store.RevokeMCPToken(r.Context(), a.auth.UserID(r.Context()), id); err != nil {
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *integrationsAPI) revokeAllMCP(w http.ResponseWriter, r *http.Request) {
	if err := a.store.RevokeAllMCP(r.Context(), a.auth.UserID(r.Context())); err != nil {
		internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
