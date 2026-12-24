package httpapi

import (
	"math/big"
	"net/http"
	"strconv"
	"strings"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type searchResponse struct {
	Query               string              `json:"query"`
	Expenses            []expenseResponse   `json:"expenses"`
	ServiceLogs         []domain.ServiceLog `json:"serviceLogs"`
	TotalExpenseKopecks *big.Int            `json:"totalExpenseKopecks"`
}

func (a *financeAPI) search(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	filter := domain.SearchFilter{
		Query: q.Get("q"),
		From:  strings.TrimSpace(q.Get("from")),
		To:    strings.TrimSpace(q.Get("to")),
		Scope: domain.SearchScope(strings.TrimSpace(q.Get("type"))),
	}

	if filter.Scope == "" {
		filter.Scope = domain.SearchAll
	}
	switch filter.Scope {
	case domain.SearchAll, domain.SearchExpenses, domain.SearchServiceLogs:
	default:
		sendError(w, http.StatusBadRequest, "validation_error", "Недопустимый тип поиска.", "type")
		return
	}

	if catRaw := strings.TrimSpace(q.Get("category")); catRaw != "" {
		cat := domain.Category(catRaw)
		if !cat.Valid() {
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите допустимую категорию.", "category")
			return
		}
		filter.Category = &cat
	}
	if filter.From != "" {
		if err := domain.ValidateDate("from", filter.From); err != nil {
			handleError(w, r, err)
			return
		}
	}
	if filter.To != "" {
		if err := domain.ValidateDate("to", filter.To); err != nil {
			handleError(w, r, err)
			return
		}
	}
	if filter.From != "" && filter.To != "" && filter.To < filter.From {
		sendError(w, http.StatusBadRequest, "validation_error", "Конечная дата не может быть раньше начальной.", "to")
		return
	}
	if limitStr := strings.TrimSpace(q.Get("limit")); limitStr != "" {
		limit, err := strconv.Atoi(limitStr)
		if err != nil || limit < 1 || limit > 500 {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите лимит от 1 до 500.", "limit")
			return
		}
		filter.Limit = limit
	}

	result, err := carRequest(r).finance.Search(r.Context(), filter)
	if err != nil {
		handleError(w, r, err)
		return
	}

	expenses := make([]expenseResponse, 0, len(result.Expenses))
	for _, e := range result.Expenses {
		expenses = append(expenses, expenseJSON(e))
	}
	sendJSON(w, http.StatusOK, searchResponse{
		Query:               result.Query,
		Expenses:            expenses,
		ServiceLogs:         result.ServiceLogs,
		TotalExpenseKopecks: result.TotalExpenseKopecks,
	})
}

func (a *financeAPI) monthlyAnalytics(w http.ResponseWriter, r *http.Request) {
	month, err := domain.ParseMonth(r.URL.Query().Get("month"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	if month.AddDate(0, 1-domain.MonthlyExpenseMonths, 0).Year() < 1 {
		handleError(w, r, &domain.ValidationError{Field: "month", Message: "Укажите месяц не раньше 0001-12."})
		return
	}

	months, err := carRequest(r).finance.MonthlyExpenses(r.Context(), month)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, struct {
		Months []domain.MonthlyExpensePoint `json:"months"`
	}{months})
}

func (a *financeAPI) fuelHistory(w http.ResponseWriter, r *http.Request) {
	month, err := domain.ParseMonth(r.URL.Query().Get("month"))
	if err != nil {
		handleError(w, r, err)
		return
	}
	from, to := store.FuelHistoryRange(month)
	history, err := carRequest(r).finance.FuelHistory(r.Context(), from, to)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, history)
}

func (a *financeAPI) compareAnalytics(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	from := strings.TrimSpace(q.Get("from"))
	to := strings.TrimSpace(q.Get("to"))
	compareFrom := strings.TrimSpace(q.Get("compareFrom"))
	compareTo := strings.TrimSpace(q.Get("compareTo"))

	if from == "" || to == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите начальную и конечную дату периода.", "from")
		return
	}
	if err := domain.ValidateDate("from", from); err != nil {
		handleError(w, r, err)
		return
	}
	if err := domain.ValidateDate("to", to); err != nil {
		handleError(w, r, err)
		return
	}
	if to < from {
		sendError(w, http.StatusBadRequest, "validation_error", "Конечная дата не может быть раньше начальной.", "to")
		return
	}

	if compareFrom == "" && compareTo == "" {
		compareFrom, compareTo = domain.ComputeComparisonPeriod(from, to)
	} else {
		if compareFrom == "" || compareTo == "" {
			sendError(w, http.StatusBadRequest, "validation_error", "Укажите обе даты периода сравнения.", "compareFrom")
			return
		}
		if err := domain.ValidateDate("compareFrom", compareFrom); err != nil {
			handleError(w, r, err)
			return
		}
		if err := domain.ValidateDate("compareTo", compareTo); err != nil {
			handleError(w, r, err)
			return
		}
		if compareTo < compareFrom {
			sendError(w, http.StatusBadRequest, "validation_error", "Конечная дата сравнения не может быть раньше начальной.", "compareTo")
			return
		}
	}

	var categoryFilter *domain.Category
	if catRaw := strings.TrimSpace(q.Get("category")); catRaw != "" {
		cat := domain.Category(catRaw)
		if !cat.Valid() {
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите допустимую категорию.", "category")
			return
		}
		categoryFilter = &cat
	}

	result, err := carRequest(r).finance.CompareExpenses(r.Context(), from, to, compareFrom, compareTo, categoryFilter)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, result)
}
