package httpapi

import (
	"net/http"
	"strings"

	"checkin/server/internal/domain"
)

func (a *API) supplies(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).repo.Supplies(r.Context())
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Supply]{items})
}

func (a *API) createSupply(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	if strings.TrimSpace(key) == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ записи.", "Idempotency-Key")
		return
	}
	input := domain.CreateSupplyInput{PurchaseDate: domain.Today()}
	if !decodeJSON(w, r, &input, "amountKopecks") {
		return
	}
	item, created, err := carRequest(r).repo.CreateSupply(r.Context(), input, key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), item)
}
