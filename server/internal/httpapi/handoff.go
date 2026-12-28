package httpapi

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// handoffRepo is the narrow car-scoped persistence port for workshop
// handoffs. The concrete *store.CarStore satisfies it through its shared core.
type handoffRepo interface {
	Handoffs(ctx context.Context) ([]domain.Handoff, error)
	CreateHandoff(ctx context.Context, input domain.CreateHandoffInput, now time.Time) (domain.Handoff, error)
	SubmitHandoffEstimate(ctx context.Context, id int64, lines []domain.HandoffLine, now time.Time) (domain.Handoff, error)
	ApproveHandoff(ctx context.Context, id int64, decisions map[string]domain.HandoffLineDecision, expectedDigest string, now time.Time) (domain.Handoff, error)
	SubmitHandoffInvoice(ctx context.Context, id int64, invoiceRef string, lines []domain.HandoffLine, now time.Time) (domain.Handoff, error)
	ConfirmHandoff(ctx context.Context, id int64, idempotencyKey string, acceptUnapproved []string, expectedInvoiceDigest string, now time.Time) (store.HandoffConfirmation, bool, error)
	RevokeHandoff(ctx context.Context, id int64, now time.Time) (domain.Handoff, error)
}

type handoffAPI struct {
	forCar func(domain.CarScope) handoffRepo
}

func (a *handoffAPI) repo(r *http.Request) handoffRepo {
	return a.forCar(carRequest(r).CarScope)
}

func (a *handoffAPI) fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, domain.ErrHandoffRevoked):
		sendError(w, http.StatusConflict, "consent_revoked", "Согласие мастерской отозвано. Подтверждение недоступно.", "")
	case errors.Is(err, domain.ErrHandoffReapprovalRequired):
		sendError(w, http.StatusConflict, "reapproval_required", "В счёте есть новые или изменённые позиции. Подтвердите их явно.", "acceptUnapprovedLineIds")
	case errors.Is(err, domain.ErrHandoffIdempotencyConflict):
		sendError(w, http.StatusConflict, "idempotency_conflict", "Ключ уже использован для другого подтверждения.", "Idempotency-Key")
	case errors.Is(err, domain.ErrHandoffSnapshotChanged):
		sendError(w, http.StatusConflict, "snapshot_changed", "Позиции изменились после проверки. Обновите данные и согласуйте актуальную версию.", "expectedDigest")
	case errors.Is(err, domain.ErrHandoffInvoiceChanged):
		sendError(w, http.StatusConflict, "invoice_changed", "Счёт изменился после проверки. Обновите данные и подтвердите актуальные позиции.", "expectedInvoiceDigest")
	case errors.Is(err, domain.ErrHandoffAlreadyConfirmed):
		sendError(w, http.StatusConflict, "order_already_confirmed", "Заказ уже подтверждён с другим ключом.", "")
	case errors.Is(err, domain.ErrHandoffConflict):
		sendError(w, http.StatusConflict, "handoff_conflict", "Состояние передачи мастерской изменилось. Обновите данные.", "")
	default:
		handleError(w, r, err)
	}
}

func (a *handoffAPI) handoffs(w http.ResponseWriter, r *http.Request) {
	items, err := a.repo(r).Handoffs(r.Context())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, itemList[domain.Handoff]{items})
}

func (a *handoffAPI) createHandoff(w http.ResponseWriter, r *http.Request) {
	var input domain.CreateHandoffInput
	if !decodeJSON(w, r, &input) {
		return
	}
	handoff, err := a.repo(r).CreateHandoff(r.Context(), input, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusCreated, handoff)
}

func (a *handoffAPI) submitHandoffEstimate(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		Lines         []domain.HandoffLine `json:"lines"`
		EstimateLines []domain.HandoffLine `json:"estimateLines"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	lines := input.Lines
	if lines == nil {
		lines = input.EstimateLines
	}
	handoff, err := a.repo(r).SubmitHandoffEstimate(r.Context(), id, lines, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, handoff)
}

func (a *handoffAPI) approveHandoff(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		Decisions       map[string]domain.HandoffLineDecision `json:"decisions"`
		ApprovedLineIDs []string                              `json:"approvedLineIds"`
		DeferredLineIDs []string                              `json:"deferredLineIds"`
		RejectedLineIDs []string                              `json:"rejectedLineIds"`
		ExpectedDigest  string                                `json:"expectedDigest"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	decisions := input.Decisions
	if len(decisions) == 0 && (len(input.ApprovedLineIDs) > 0 || len(input.DeferredLineIDs) > 0 || len(input.RejectedLineIDs) > 0) {
		decisions = make(map[string]domain.HandoffLineDecision)
		for _, lineID := range input.ApprovedLineIDs {
			decisions[strings.TrimSpace(lineID)] = domain.HandoffApprove
		}
		for _, lineID := range input.DeferredLineIDs {
			decisions[strings.TrimSpace(lineID)] = domain.HandoffDefer
		}
		for _, lineID := range input.RejectedLineIDs {
			decisions[strings.TrimSpace(lineID)] = domain.HandoffReject
		}
	}
	if decisions == nil {
		decisions = map[string]domain.HandoffLineDecision{}
	}
	handoff, err := a.repo(r).ApproveHandoff(r.Context(), id, decisions, input.ExpectedDigest, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, handoff)
}

func (a *handoffAPI) submitHandoffInvoice(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		InvoiceRef   string               `json:"invoiceRef"`
		Lines        []domain.HandoffLine `json:"lines"`
		InvoiceLines []domain.HandoffLine `json:"invoiceLines"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	lines := input.Lines
	if lines == nil {
		lines = input.InvoiceLines
	}
	handoff, err := a.repo(r).SubmitHandoffInvoice(r.Context(), id, input.InvoiceRef, lines, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, handoff)
}

func (a *handoffAPI) confirmHandoff(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	var input struct {
		AcceptUnapprovedLineIDs   []string `json:"acceptUnapprovedLineIds"`
		AcceptedUnapprovedLineIDs []string `json:"acceptedUnapprovedLineIds"`
		ExpectedInvoiceDigest     string   `json:"expectedInvoiceDigest"`
		IdempotencyKey            string   `json:"idempotencyKey"`
	}
	if !ok || !decodeJSON(w, r, &input) {
		return
	}
	key := strings.TrimSpace(r.Header.Get("Idempotency-Key"))
	if key == "" {
		key = strings.TrimSpace(input.IdempotencyKey)
	}
	accept := input.AcceptUnapprovedLineIDs
	if len(accept) == 0 {
		accept = input.AcceptedUnapprovedLineIDs
	}
	confirmation, created, err := a.repo(r).ConfirmHandoff(r.Context(), id, key, accept, input.ExpectedInvoiceDigest, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, creationStatus(created), struct {
		Handoff    domain.Handoff     `json:"handoff"`
		ServiceLog *domain.ServiceLog `json:"serviceLog"`
		Expense    *domain.Expense    `json:"expense"`
		Replayed   bool               `json:"replayed"`
	}{Handoff: confirmation.Handoff, ServiceLog: confirmation.ServiceLog, Expense: confirmation.Expense, Replayed: !created})
}

func (a *handoffAPI) revokeHandoff(w http.ResponseWriter, r *http.Request) {
	id, ok := recordID(w, r)
	if !ok {
		return
	}
	handoff, err := a.repo(r).RevokeHandoff(r.Context(), id, time.Now())
	if err != nil {
		a.fail(w, r, err)
		return
	}
	sendJSON(w, http.StatusOK, handoff)
}
