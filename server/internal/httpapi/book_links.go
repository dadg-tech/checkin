package httpapi

import (
	"errors"
	"net/http"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type bookLink struct {
	Path string `json:"path"`
}

func (a *sharingAPI) bookLinks(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	shared, err := scope.sharing.DossierActive(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	active, legacy, err := a.store.HistoryTransferState(r.Context(), scope.UserID, scope.CarID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		ShareActive    bool `json:"shareActive"`
		TransferActive bool `json:"transferActive"`
		TransferLegacy bool `json:"transferLegacy,omitempty"`
	}{shared, active, legacy})
}

func (a *sharingAPI) shareDossier(w http.ResponseWriter, r *http.Request) {
	input := struct {
		HideAmounts bool `json:"hideAmounts"`
	}{HideAmounts: true}
	if r.ContentLength != 0 && !decodeJSON(w, r, &input) {
		return
	}
	token, err := carRequest(r).sharing.ShareDossierWithAmounts(r.Context(), !input.HideAmounts)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, bookLink{"/v/#" + token})
}

func (a *sharingAPI) revokeDossier(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	if err := scope.sharing.RevokeDossier(r.Context()); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *sharingAPI) createHistoryTransfer(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	var token string
	var err error
	if r.ContentLength == 0 {
		token, err = a.store.CreateHistoryTransfer(r.Context(), scope.UserID, scope.CarID)
	} else {
		var input store.HistorySelectionInput
		if !decodeJSON(w, r, &input) {
			return
		}
		token, err = a.store.CreateSelectiveHistoryTransfer(r.Context(), scope.UserID, scope.CarID, input)
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	// A fragment keeps this single-use secret out of access logs and OIDC redirects.
	sendJSON(w, http.StatusCreated, bookLink{"/#transfer=" + token})
}

func (a *sharingAPI) revokeHistoryTransfer(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	if err := a.store.RevokeHistoryTransfer(r.Context(), scope.UserID, scope.CarID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type transferRequest struct {
	Token string `json:"token"`
}

func (a *sharingAPI) previewHistoryTransfer(w http.ResponseWriter, r *http.Request) {
	var input transferRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	ctx := r.Context()
	if err := a.auth.CheckSession(ctx); err != nil {
		internalError(w, r, err)
		return
	}
	preview, err := a.store.PreviewHistoryTransfer(ctx, input.Token, a.auth.UserID(ctx))
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, preview)
}

func (a *sharingAPI) acceptHistoryTransfer(w http.ResponseWriter, r *http.Request) {
	var input transferRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	ctx := r.Context()
	buyerID := a.auth.UserID(ctx)
	// Refresh the seller’s access before accepting the offer.
	if gate := a.auth.Gate(); gate != nil {
		seller, err := a.store.HistoryTransferOwnerID(ctx, input.Token, buyerID)
		if err == nil {
			err = gate.EnsureFresh(ctx, seller)
		}
		if err != nil {
			handleError(w, r, err)
			return
		}
	}
	var car domain.CarOption
	var err error
	if buyerID > 0 {
		car, err = a.store.AcceptHistoryTransfer(ctx, buyerID, input.Token)
	} else if telegramID, name := a.auth.PendingTransfer(ctx); telegramID > 0 {
		var id domain.UserID
		id, car, err = a.store.AcceptGuestHistoryTransfer(ctx, telegramID, name, input.Token)
		if err == nil {
			err = a.auth.CompleteTransfer(ctx, id)
		}
	} else {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите через Telegram ещё раз.", "")
		return
	}
	if errors.Is(err, store.ErrCarForbidden) {
		sendError(w, http.StatusForbidden, "own_transfer", "Владелец не может принять свою историю. Отправьте ссылку покупателю.", "")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	w.Header().Set("Location", carURL(car.ID))
	sendJSON(w, http.StatusCreated, struct {
		Car domain.CarOption `json:"car"`
	}{car})
}
