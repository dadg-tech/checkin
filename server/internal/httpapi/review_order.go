package httpapi

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"strconv"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

// The current Pay catalog exposes renewal support exclusively in sandbox mode.
// Never request renewal. Reject missing capabilities or an unknown price.
func (p *DADGPay) sandboxReviewPrice(ctx context.Context) int64 {
	var catalog struct {
		Enabled        bool `json:"checkout_enabled"`
		SandboxRenewal bool `json:"auto_renew_supported"`
		Prices         []struct {
			ID       string `json:"id"`
			Amount   int64  `json:"amount"`
			Currency string `json:"currency"`
		} `json:"prices"`
	}
	status, err := p.request(ctx, http.MethodGet, "/api/v1/catalog", "", nil, &catalog)
	if err != nil || status != http.StatusOK || !catalog.Enabled || !catalog.SandboxRenewal {
		return 0
	}
	for _, price := range catalog.Prices {
		if price.ID == p.reviewPriceID && price.Currency == "RUB" && price.Amount > 0 {
			return price.Amount
		}
	}
	return 0
}

type reviewResponse struct {
	PriceKopecks int64           `json:"priceKopecks,omitempty"`
	Status       string          `json:"status"`
	Provider     string          `json:"provider,omitempty"`
	CheckoutURL  string          `json:"checkoutUrl,omitempty"`
	Report       json.RawMessage `json:"report,omitempty"`
}

func (a *API) reviewOrder(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "private, no-store")
	p, scope, ctx := a.dadgPay, carRequest(r), r.Context()
	disabled := func() { sendJSON(w, 200, reviewResponse{Status: "disabled"}) }
	// The pilot is local only. A production merchant requires refund reconciliation.
	if p == nil || !a.authAPI.auth.DevEnabled() || !net.ParseIP(p.api.Hostname()).IsLoopback() ||
		p.reviewPriceID == "" || p.reviewPriceID == p.priceID || a.authAPI.auth.IsMiniAppSession(ctx) ||
		scope.ActorID != scope.UserID || !scope.WritesAllowed {
		disabled()
		return
	}
	var input struct {
		EstimateID int64  `json:"estimateId"`
		Action     string `json:"action"`
		Consent    bool   `json:"consent"`
	}
	if r.Method == http.MethodPost {
		r.Body = http.MaxBytesReader(w, r.Body, 1024)
		if !decodeJSON(w, r, &input) {
			return
		}
		if !input.Consent || (input.Action != "checkout" && input.Action != "generate") {
			sendError(w, 400, "validation_error", "Подтвердите действие.", "action")
			return
		}
	} else {
		input.EstimateID, _ = strconv.ParseInt(r.URL.Query().Get("estimateId"), 10, 64)
	}
	if input.EstimateID <= 0 {
		sendError(w, 400, "validation_error", "Выберите сохранённую смету.", "estimateId")
		return
	}
	car, err := scope.vehicle.Car(ctx)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if car.ArchivedAt != nil {
		disabled()
		return
	}
	repo := scope.maintenance
	order, err := repo.ReviewOrder(ctx, input.EstimateID)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if order.ReportJSON != "" {
		sendJSON(w, 200, reviewResponse{Status: "ready", Report: json.RawMessage(order.ReportJSON)})
		return
	}
	svc := a.aiAPI.ai
	if !svc.HasAssistant() {
		disabled()
		return
	}
	response := reviewResponse{Status: order.Status, Provider: svc.AssistantHost()}
	if order.Status == "succeeded" {
		if input.Action == "generate" {
			a.generateReview(w, r, order, input.EstimateID)
			return
		}
		sendJSON(w, 200, response)
		return
	}
	if input.Action == "generate" {
		sendError(w, 409, "review_payment_required", "Сначала подтвердите оплату.", "")
		return
	}
	link, err := a.billingStore.DADGPayLink(ctx, scope.ActorID, p.issuer)
	if err != nil {
		internalError(w, r, err)
		return
	}
	if link.ID == "" {
		disabled()
		return
	}
	if order.Key == "" || order.Status == "canceled" {
		club, err := a.aiAPI.documentAIClub(r)
		if err != nil {
			handleError(w, r, err)
			return
		}
		if club {
			disabled()
			return
		}
		if order.Key == "" {
			response.Status = "available"
		}
	} else {
		response.Status = "pending"
	}
	response.PriceKopecks = p.sandboxReviewPrice(ctx)
	if response.PriceKopecks == 0 {
		disabled()
		return
	}
	if input.Action != "checkout" {
		sendJSON(w, 200, response)
		return
	}
	if _, ok := validateDocumentAIText(w, input.Consent, order.EstimateText, "estimateText", 8000); !ok {
		return
	}
	order, err = repo.BeginReviewOrder(ctx, input.EstimateID, p.reviewPriceID, link.ID, link.Generation)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if order.LinkID != link.ID || order.Generation != link.Generation || order.PriceID != p.reviewPriceID {
		sendError(w, 409, "billing_checkout_scope_changed", "Параметры оплаты изменились.", "")
		return
	}
	a.checkoutReview(w, r, order, response)
}

func (a *API) checkoutReview(w http.ResponseWriter, r *http.Request, order store.ReviewOrder, response reviewResponse) {
	var payment struct {
		ID      string `json:"id"`
		PriceID string `json:"price_id"`
		Status  string `json:"status"`
		URL     string `json:"confirmation_url"`
	}
	body := map[string]any{"price_id": order.PriceID, "link_id": order.LinkID, "link_generation": order.Generation}
	status, err := a.dadgPay.request(r.Context(), http.MethodPost, "/internal/v1/checkouts", order.Key, body, &payment)
	if err != nil || status != 200 || payment.ID == "" || payment.PriceID != order.PriceID || (order.PaymentID != "" && order.PaymentID != payment.ID) {
		billingUnavailable(w)
		return
	}
	switch payment.Status {
	case "succeeded", "canceled":
		response.Status = payment.Status
	case "creating", "pending", "needs_reconciliation":
		response.Status = "pending"
		if payment.Status == "pending" && payment.URL != "" {
			u := publicHTTPSURL(payment.URL)
			if u == nil {
				billingUnavailable(w)
				return
			}
			response.CheckoutURL = u.String()
		}
	default:
		billingUnavailable(w)
		return
	}
	if err := carRequest(r).maintenance.SaveReviewPayment(r.Context(), order.Key, payment.ID, payment.Status); err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, 200, response)
}

func (a *API) generateReview(w http.ResponseWriter, r *http.Request, order store.ReviewOrder, id int64) {
	ctx, scope := r.Context(), carRequest(r)
	if _, busy := a.reviewInProgress.LoadOrStore(order.Key, struct{}{}); busy {
		sendError(w, http.StatusConflict, "review_processing", "Отчёт уже готовится. Проверьте статус позже.", "")
		return
	}
	defer a.reviewInProgress.Delete(order.Key)
	current, err := scope.maintenance.ReviewOrder(ctx, id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if current.ReportJSON != "" {
		sendJSON(w, 200, reviewResponse{Status: "ready", Report: json.RawMessage(current.ReportJSON)})
		return
	}
	text, ok := validateDocumentAIText(w, true, order.EstimateText, "estimateText", 8000)
	if !ok {
		return
	}
	input, err := ai.LoadEstimateAuditInput(ctx, scope.aiCar, text, domain.Today(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.aiAPI.ai.AuditEstimate(ctx, aiScope(r), input)
	if err != nil {
		sendDocumentAIError(w, err, "estimateText")
		return
	}
	data, err := json.Marshal(result)
	if err != nil {
		internalError(w, r, err)
		return
	}
	if err := scope.maintenance.SaveReviewReport(ctx, order.Key, string(data)); err != nil {
		handleError(w, r, err)
		return
	}
	saved, err := scope.maintenance.ReviewOrder(ctx, id)
	if err != nil {
		handleError(w, r, err)
		return
	}
	sendJSON(w, 200, reviewResponse{Status: "ready", Report: json.RawMessage(saved.ReportJSON)})
}
