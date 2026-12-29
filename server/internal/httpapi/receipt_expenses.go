package httpapi

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"net/http"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/receipts"
)

func (a *financeAPI) createReceiptExpenses(w http.ResponseWriter, r *http.Request) {
	key, ok := requestIdempotencyKey(w, r)
	if !ok {
		return
	}
	if strings.TrimSpace(key) == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ записи чека.", "Idempotency-Key")
		return
	}

	var body itemList[json.RawMessage]
	if !decodeJSON(w, r, &body) {
		return
	}
	if len(body.Items) < 1 || len(body.Items) > receipts.MaxReceiptItems {
		sendError(w, http.StatusBadRequest, "validation_error", "Выберите от 1 до 50 позиций чека.", "items")
		return
	}

	today := domain.Today()
	inputs := make([]createExpenseInput, len(body.Items))
	expenses := make([]domain.Expense, len(body.Items))
	for i, raw := range body.Items {
		if !decodeJSONReader(w, bytes.NewReader(raw), &inputs[i], "liters", "odometerKm", "templateId", "ofdFiscalKey") {
			return
		}
		if inputs[i].TemplateID != nil {
			sendError(w, http.StatusBadRequest, "validation_error", "Позиции чека записываются без шаблона.", "templateId")
			return
		}
		if inputs[i].InboundDraftID != nil {
			sendError(w, http.StatusBadRequest, "validation_error", "Черновик можно связать только с одним расходом.", "inboundDraftId")
			return
		}
		e, err := inputs[i].expense(today)
		if err != nil {
			handleError(w, r, err)
			return
		}
		expenses[i] = e
	}

	// Hash the typed inputs before date defaults so a retry over midnight still matches.
	data, err := json.Marshal(inputs)
	if err != nil {
		internalError(w, r, err)
		return
	}
	items, created, err := carRequest(r).finance.CreateReceiptExpenses(r.Context(), key, sha256.Sum256(data), expenses)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), expenseListJSON(items))
}
