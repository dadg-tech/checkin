package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

func (a *financeAPI) bankHistory(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from, to := q.Get("from"), q.Get("to")
	if q.Has("from") || q.Has("to") {
		start, startErr := time.Parse(time.DateOnly, from)
		end, endErr := time.Parse(time.DateOnly, to)
		switch {
		case len(q["from"]) != 1 || startErr != nil || start.Year() < 1:
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите начальную дату в формате ГГГГ-ММ-ДД.", "from")
			return
		case len(q["to"]) != 1 || endErr != nil || end.Year() < 1:
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите конечную дату в формате ГГГГ-ММ-ДД.", "to")
			return
		case end.Before(start) || !end.Before(start.AddDate(2, 0, 0)):
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите период от одного дня до двух лет.", "to")
			return
		}
	}
	history, err := carRequest(r).finance.BankHistory(r.Context(), from, to)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, history)
}

func (a *financeAPI) importBank(w http.ResponseWriter, r *http.Request) {
	key, ok := requiredIdempotencyKey(w, r)
	if !ok {
		return
	}
	var body struct {
		Items          []json.RawMessage          `json:"items"`
		Reconciliation *domain.BankReconciliation `json:"reconciliation"`
	}
	if !decodeJSONReader(w, http.MaxBytesReader(w, r.Body, 1<<20), &body) {
		return
	}
	if body.Items == nil || (len(body.Items) == 0 && body.Reconciliation == nil) || len(body.Items) > domain.MaxBankItems {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите от 1 до 500 операций.", "items")
		return
	}
	items := make([]domain.BankItem, len(body.Items))
	for i, raw := range body.Items {
		if !decodeJSONReader(w, bytes.NewReader(raw), &items[i]) {
			return
		}
	}
	result, err := carRequest(r).finance.ImportBankStatement(r.Context(), strings.TrimSpace(key), items, body.Reconciliation)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, result)
}

func (a *financeAPI) undoBankImport(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	if err := carRequest(r).finance.UndoBank(r.Context(), id); err != nil {
		handleError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
