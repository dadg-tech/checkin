package httpapi

import (
	"cmp"
	"context"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"checkin/server/internal/app/expenses"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

type expenseResponse struct {
	domain.Expense
	Liters *float64 `json:"liters"`
}

func expenseJSON(e domain.Expense) expenseResponse {
	return expenseResponse{Expense: e, Liters: domain.Liters(e.LitersML)}
}

func expenseListJSON(items []domain.Expense) itemList[expenseResponse] {
	response := make([]expenseResponse, len(items))
	for i, item := range items {
		response[i] = expenseJSON(item)
	}
	return itemList[expenseResponse]{response}
}

type expensePatch struct {
	LedgerCurrency        string                                  `json:"ledgerCurrency"`
	Exchange              nullableField[domain.ExpenseExchange]   `json:"exchange"`
	Category              *domain.Category                        `json:"category"`
	Subcategory           *string                                 `json:"subcategory"`
	Amount                *domain.Kopecks                         `json:"amountKopecks"`
	Date                  *string                                 `json:"date"`
	TripID                *int64                                  `json:"tripId,omitempty"`
	DatePrecision         *domain.DatePrecision                   `json:"datePrecision"`
	Liters                nullableField[float64]                  `json:"liters"`
	OdometerKm            nullableField[int64]                    `json:"odometerKm"`
	Comment               *string                                 `json:"comment"`
	IsFullTank            *bool                                   `json:"isFullTank"`
	TankStatus            *domain.TankStatus                      `json:"tankStatus"`
	MissedPrevious        *bool                                   `json:"missedPrevious"`
	Source                *domain.EntrySource                     `json:"source"`
	ExternalTransactionID nullableField[string]                   `json:"externalTransactionId"`
	EnergyWh              nullableField[int64]                    `json:"energyWh"`
	ChargingType          nullableField[domain.ChargingType]      `json:"chargingType"`
	BatterySoHPct         nullableField[float64]                  `json:"batterySohPct"`
	LineItems             nullableField[[]domain.ExpenseLineItem] `json:"lineItems"`
	RefundOfExpenseID     nullableField[int64]                    `json:"refundOfExpenseId"`
	RefundReason          nullableField[string]                   `json:"refundReason"`
	Links                 nullableField[[]domain.ExpenseLink]     `json:"links"`
}

type createExpenseInput struct {
	expensePatch
	InboundDraftID          *int64  `json:"inboundDraftId,omitempty"`
	OFDFiscalKey            *string `json:"ofdFiscalKey,omitempty"`
	TemplateID              *int64  `json:"templateId"`
	ExpectedServicePayments *int    `json:"expectedServicePayments"`
}

func (input createExpenseInput) expense(today string) (domain.Expense, error) {
	return expenses.Draft{DefaultDate: today, Apply: input.applyCreate}.Prepare()
}

func (input createExpenseInput) applyCreate(e *domain.Expense) error {
	if err := input.expensePatch.apply(e); err != nil {
		return err
	}
	if input.OFDFiscalKey != nil {
		e.OFDFiscalKey = *input.OFDFiscalKey
	}
	return nil
}

func (p expensePatch) apply(e *domain.Expense) error {
	e.LedgerCurrency = domain.LedgerCurrency(p.LedgerCurrency)
	if p.Exchange.Set {
		e.Exchange = p.Exchange.Value
	}
	patch := domain.ExpensePatch{
		Category: p.Category, Subcategory: p.Subcategory, Amount: p.Amount,
		Date: p.Date, TripID: p.TripID, DatePrecision: p.DatePrecision, Comment: p.Comment, Source: p.Source,
		IsFullTank: p.IsFullTank, TankStatus: p.TankStatus, MissedPrevious: p.MissedPrevious,
		OdometerKm:            domain.ExpenseField[int64](p.OdometerKm),
		ExternalTransactionID: domain.ExpenseField[string](p.ExternalTransactionID),
		EnergyWh:              domain.ExpenseField[int64](p.EnergyWh),
		ChargingType:          domain.ExpenseField[domain.ChargingType](p.ChargingType),
		BatterySoHPct:         domain.ExpenseField[float64](p.BatterySoHPct),
		LineItems:             domain.ExpenseField[[]domain.ExpenseLineItem](p.LineItems),
		RefundOfExpenseID:     domain.ExpenseField[int64](p.RefundOfExpenseID),
		RefundReason:          domain.ExpenseField[string](p.RefundReason),
		Links:                 domain.ExpenseField[[]domain.ExpenseLink](p.Links),
	}
	// Keep tank conflicts ahead of volume and refund errors.
	if patch.TargetCategory(e.Category) == domain.Fuel {
		if err := domain.ValidateTankChange(p.IsFullTank, p.TankStatus); err != nil {
			return err
		}
	} else {
		// HTTP resets refueling flags even for older non-fuel records.
		patch.MissedPrevious = new(false)
		if patch.TankStatus == nil {
			patch.TankStatus = new(domain.TankFull)
		}
	}
	if p.Liters.Set {
		ml, err := domain.Milliliters(p.Liters.Value)
		if err != nil {
			return err
		}
		patch.LitersML = domain.ExpenseField[int64]{Set: true, Value: ml}
	}
	if id := p.RefundOfExpenseID.Value; p.RefundOfExpenseID.Set && id != nil && *id <= 0 {
		return &domain.ValidationError{Field: "refundOfExpenseId", Message: "Укажите исходный расход для возврата."}
	}
	return patch.Apply(e)
}

func (a *financeAPI) expenses(w http.ResponseWriter, r *http.Request) {
	month, ok := requestMonth(w, r)
	if !ok {
		return
	}
	items, err := carRequest(r).finance.Expenses(r.Context(), month)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, expenseListJSON(items))
}

func (a *financeAPI) exportExpenses(w http.ResponseWriter, r *http.Request) {
	items, err := carRequest(r).finance.ExpensesForExport(r.Context(), "", "", "", nil)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, expenseListJSON(items))
}

func (a *financeAPI) expense(w http.ResponseWriter, r *http.Request) {
	id, ok := expenseID(w, r)
	if !ok {
		return
	}
	expense, err := carRequest(r).finance.ExpenseByID(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, expenseJSON(expense))
}

func (a *financeAPI) expenseByKey(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	key := r.Header.Get("Idempotency-Key")
	if strings.TrimSpace(key) == "" {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите ключ записи.", "Idempotency-Key")
		return
	}
	if err := domain.ValidateIdempotencyKey(key); err != nil {
		handleError(w, r, err)
		return
	}
	scope := carRequest(r)
	expense, err := scope.finance.ExpenseByKey(r.Context(), key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if expense.CreatedBy == nil || expense.CreatedBy.ID != scope.ActorID {
		handleError(w, r, store.ErrNotFound)
		return
	}
	sendJSON(w, http.StatusOK, expenseJSON(expense))
}

func (a *financeAPI) createExpense(w http.ResponseWriter, r *http.Request) {
	key := r.Header.Get("Idempotency-Key")
	if utf8.RuneCountInString(key) > 128 {
		sendError(w, http.StatusBadRequest, "validation_error", "Ключ записи должен содержать до 128 символов.", "Idempotency-Key")
		return
	}

	var input createExpenseInput
	staged, ok := a.decodeWithAttachment(w, r, &input, "liters", "odometerKm", "templateId", "inboundDraftId", "externalTransactionId", "ofdFiscalKey", "energyWh", "chargingType", "batterySohPct", "lineItems", "refundOfExpenseId", "refundReason", "links", "exchange")
	if !ok {
		return
	}
	keepFile := false
	if staged != nil {
		defer func() {
			if !keepFile {
				a.media.removeFiles(carRequest(r).CarScope, []string{staged.FilePath})
			}
		}()
	}
	cmd := expenses.Command{
		Draft: expenses.Draft{DefaultDate: domain.Today(), Apply: input.applyCreate},
		Key:   key, TemplateID: input.TemplateID, Attachment: staged,
		ExpectedServicePayments: input.ExpectedServicePayments,
	}
	e, created, err := expenses.CreateExpense(r.Context(), cmd, func(ctx context.Context, e domain.Expense) (domain.Expense, bool, error) {
		digest := expenseRequestDigest(input, e, staged)
		return carRequest(r).finance.CreateExpenseWithReceipt(ctx, e, cmd.Key, cmd.TemplateID, cmd.Attachment, cmd.ExpectedServicePayments, digest, input.InboundDraftID)
	})
	if errors.Is(err, store.ErrInboundDraftClosed) {
		sendError(w, http.StatusConflict, "inbound_draft_closed", "Этот черновик уже обработан.", "inboundDraftId")
		return
	}
	if errors.Is(err, expenses.ErrServicePaymentsChanged) {
		sendError(w, http.StatusConflict, "service_payments_changed", "Платежи за этот день изменились. Проверьте совпадения ещё раз.", "expectedServicePayments")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	keepFile = created
	sendJSON(w, creationStatus(created), expenseJSON(e))
}

type expenseRequestFingerprint struct {
	LedgerCurrency        string                   `json:"ledgerCurrency,omitempty"`
	Exchange              *domain.ExpenseExchange  `json:"exchange,omitempty"`
	DatePrecision         domain.DatePrecision     `json:"datePrecision"`
	Subcategory           string                   `json:"subcategory"`
	TankStatus            domain.TankStatus        `json:"tankStatus"`
	ExternalTransactionID *string                  `json:"externalTransactionId"`
	OFDFiscalKey          string                   `json:"ofdFiscalKey,omitempty"`
	EnergyWh              *int64                   `json:"energyWh,omitempty"`
	ChargingType          *domain.ChargingType     `json:"chargingType,omitempty"`
	BatterySoHPct         *float64                 `json:"batterySohPct,omitempty"`
	LineItems             []domain.ExpenseLineItem `json:"lineItems"`
	RefundOfExpenseID     *int64                   `json:"refundOfExpenseId"`
	RefundReason          string                   `json:"refundReason"`
	Links                 []domain.ExpenseLink     `json:"links"`

	Category                domain.Category    `json:"category"`
	Amount                  domain.Kopecks     `json:"amountKopecks"`
	Date                    *string            `json:"date"`
	LitersML                *int64             `json:"litersMl"`
	OdometerKm              *int64             `json:"odometerKm"`
	IsFullTank              bool               `json:"isFullTank"`
	MissedPrevious          bool               `json:"missedPrevious"`
	Comment                 string             `json:"comment"`
	Source                  domain.EntrySource `json:"source"`
	TemplateID              *int64             `json:"templateId"`
	ExpectedServicePayments *int               `json:"expectedServicePayments"`
	FileDigest              []byte             `json:"fileDigest"`
	TripID                  *int64             `json:"tripId,omitempty"`
	InboundDraftID          *int64             `json:"inboundDraftId,omitempty"`
}

func expenseRequestDigest(input createExpenseInput, normalized domain.Expense, staged *domain.Attachment) [32]byte {
	// Links form a set. Keep the original order of line items and do not
	// mutate the expense that will be stored.
	links := slices.Clone(normalized.Links)
	slices.SortFunc(links, func(a, b domain.ExpenseLink) int {
		return cmp.Or(cmp.Compare(a.Type, b.Type), cmp.Compare(a.TargetType, b.TargetType),
			cmp.Compare(a.TargetID, b.TargetID), cmp.Compare(a.TargetKey, b.TargetKey))
	})
	fingerprint := expenseRequestFingerprint{
		Exchange:              normalized.Exchange,
		Links:                 links,
		DatePrecision:         normalized.DatePrecision,
		Subcategory:           normalized.Subcategory,
		TankStatus:            normalized.TankStatus,
		ExternalTransactionID: normalized.ExternalTransactionID,
		OFDFiscalKey:          normalized.OFDFiscalKey,
		EnergyWh:              normalized.EnergyWh,
		ChargingType:          normalized.ChargingType,
		BatterySoHPct:         normalized.BatterySoHPct,
		LineItems:             normalized.LineItems,
		RefundOfExpenseID:     normalized.RefundOfExpenseID,
		RefundReason:          normalized.RefundReason,

		Category:                normalized.Category,
		Amount:                  normalized.Amount,
		LitersML:                normalized.LitersML,
		OdometerKm:              normalized.OdometerKm,
		IsFullTank:              normalized.IsFullTank,
		MissedPrevious:          normalized.MissedPrevious,
		Comment:                 normalized.Comment,
		Source:                  normalized.Source,
		TemplateID:              input.TemplateID,
		ExpectedServicePayments: input.ExpectedServicePayments,
		TripID:                  normalized.TripID,
		InboundDraftID:          input.InboundDraftID,
	}
	// Omitted dates must replay even after midnight.
	if input.Date != nil {
		fingerprint.Date = &normalized.Date
	}
	if staged != nil {
		fingerprint.FileDigest = staged.FileDigest
	}
	if normalized.LedgerCurrency != "RUB" {
		fingerprint.LedgerCurrency = normalized.LedgerCurrency
	}
	return requestDigest(fingerprint)
}

func (a *financeAPI) updateExpense(w http.ResponseWriter, r *http.Request) {
	id, ok := expenseID(w, r)
	if !ok {
		return
	}
	var input struct {
		expensePatch
		FuelCompletion *domain.FuelCompletionCheck `json:"fuelCompletion"`
	}
	if !decodeJSON(w, r, &input, "liters", "odometerKm", "externalTransactionId", "energyWh", "chargingType", "batterySohPct", "lineItems", "refundOfExpenseId", "refundReason", "links", "exchange") {
		return
	}
	e, err := carRequest(r).finance.UpdateExpenseChecked(r.Context(), id, input.FuelCompletion, input.apply)
	if errors.Is(err, store.ErrFuelCompletionChanged) {
		sendError(w, http.StatusConflict, "fuel_completion_changed", "Данные заправки или сверка изменились. Закройте редактор и проверьте динамику топлива.", "fuelCompletion")
		return
	}
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, expenseJSON(e))
}

func (a *financeAPI) deleteExpense(w http.ResponseWriter, r *http.Request) {
	id, ok := expenseID(w, r)
	if !ok {
		return
	}
	paths, err := carRequest(r).finance.DeleteExpenseWithAttachments(r.Context(), id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	a.media.removeFiles(carRequest(r).CarScope, paths)
	w.WriteHeader(http.StatusNoContent)
}

func expenseID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		sendError(w, http.StatusBadRequest, "validation_error", "Укажите допустимый ID расхода.", "id")
		return 0, false
	}
	return id, true
}

func requestMonth(w http.ResponseWriter, r *http.Request) (string, bool) {
	month := r.URL.Query().Get("month")
	if month != "" {
		if _, err := domain.ParseMonth(month); err != nil {
			handleError(w, r, err)
			return "", false
		}
	}
	return month, true
}

func (a *financeAPI) summary(w http.ResponseWriter, r *http.Request) {
	month, ok := requestMonth(w, r)
	if !ok {
		return
	}
	if month == "" {
		month = domain.CurrentMonth()
	}
	period := domain.SummaryMonth
	if query := r.URL.Query(); query.Has("period") {
		period = domain.SummaryPeriod(query.Get("period"))
		switch period {
		case domain.SummaryMonth, domain.SummaryYear, domain.SummaryAll:
		default:
			sendError(w, http.StatusBadRequest, "validation_error", "Выберите допустимый период сводки.", "period")
			return
		}
	}
	if period == domain.SummaryMonth {
		summary, recent, err := carRequest(r).finance.MonthlyOverview(r.Context(), month)
		if err != nil {
			handleError(w, r, err)
			return
		}
		sendJSON(w, http.StatusOK, struct {
			domain.Summary
			RecentExpenses []expenseResponse `json:"recentExpenses"`
		}{summary, expenseListJSON(recent).Items})
		return
	}
	summary, err := carRequest(r).finance.SummaryForPeriod(r.Context(), month, period)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, summary)
}
