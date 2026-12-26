package httpapi

import "net/http"

// Receipt and statement parsers currently return ruble amounts without a rate.
func requireRUBSource(w http.ResponseWriter, r *http.Request) bool {
	code, err := carRequest(r).finance.Currency(r.Context())
	if err != nil {
		handleError(w, r, err)
		return false
	}
	if code != "RUB" {
		sendError(w, http.StatusBadRequest, "validation_error", "Этот источник поддерживает только рубли.", "ledgerCurrency")
		return false
	}
	return true
}
