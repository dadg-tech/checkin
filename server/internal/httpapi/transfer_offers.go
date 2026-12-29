package httpapi

import (
	"errors"
	"net/http"
	"strconv"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (a *sharingAPI) createTransferOffer(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	var input store.TransferOfferInput
	if r.ContentLength != 0 && !decodeJSON(w, r, &input) {
		return
	}
	created, err := a.store.CreateTransferOffer(r.Context(), scope.UserID, scope.CarID, input)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, created)
}

func (a *sharingAPI) listTransferOffers(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	offers, err := a.store.TransferOffers(r.Context(), scope.UserID, scope.CarID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if offers == nil {
		offers = []store.TransferOffer{}
	}
	sendJSON(w, http.StatusOK, struct {
		Offers []store.TransferOffer `json:"offers"`
	}{offers})
}

func (a *sharingAPI) revokeTransferOffer(w http.ResponseWriter, r *http.Request) {
	scope := carRequest(r)
	if scope.UserID != scope.ActorID {
		handleError(w, r, store.ErrCarForbidden)
		return
	}
	offerID, err := strconv.ParseInt(r.PathValue("offerId"), 10, 64)
	if err != nil || offerID <= 0 {
		handleError(w, r, store.ErrNotFound)
		return
	}
	if err := a.store.RevokeTransferOffer(r.Context(), scope.UserID, scope.CarID, offerID); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *sharingAPI) publicTransferOfferPreview(w http.ResponseWriter, r *http.Request) {
	// The body keeps this single-use secret out of access logs.
	var input transferRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	preview, err := a.store.TransferOfferPreview(r.Context(), input.Token)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, preview)
}

func (a *sharingAPI) acceptTransferOffer(w http.ResponseWriter, r *http.Request) {
	buyerID := a.auth.UserID(r.Context())
	if buyerID == 0 {
		sendError(w, http.StatusUnauthorized, "unauthorized", "Войдите, чтобы принять машину.", "")
		return
	}
	var input transferRequest
	if !decodeJSON(w, r, &input) {
		return
	}
	car, err := a.store.AcceptTransferOffer(r.Context(), buyerID, input.Token)
	if errors.Is(err, store.ErrCarForbidden) {
		sendError(w, http.StatusForbidden, "own_transfer", "Владелец не может принять свою машину. Отправьте ссылку покупателю.", "")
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
