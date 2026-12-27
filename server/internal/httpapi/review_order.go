package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"time"

	"checkin/server/internal/ai"
	"checkin/server/internal/domain"
	"checkin/server/internal/store"
)

func (p *DADGPay) reviewPrice(ctx context.Context, priceID string) (int64, bool, error) {
	catalog, err := p.payCatalog(ctx)
	if err != nil || !catalog.Enabled {
		return 0, false, err
	}
	for _, price := range catalog.Prices {
		if price.ID != priceID || price.Duration.Kind != "one_time" || price.Currency != "RUB" || price.Amount <= 0 || price.Amount > 9007199254740991 {
			continue
		}
		for _, plan := range catalog.Plans {
			if plan.ID == price.PlanID && plan.AppID == "checkin" && string(plan.Features["checkin.premium"]) != "true" {
				return price.Amount, catalog.SandboxRenewal, nil
			}
		}
	}
	return 0, false, nil
}

type reviewResponse struct {
	PriceID      string          `json:"priceId,omitempty"`
	Sandbox      bool            `json:"sandbox,omitempty"`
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
	if a.authAPI.auth.IsMiniAppSession(ctx) ||
		scope.ActorID != scope.UserID || !scope.WritesAllowed {
		disabled()
		return
	}
	var input struct {
		Sandbox    bool   `json:"sandbox"`
		PriceID    string `json:"priceId"`
		Amount     int64  `json:"priceKopecks"`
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
	if order.Amount > 0 && order.Refunded >= order.Amount {
		sendJSON(w, 200, reviewResponse{Status: "refunded"})
		return
	}
	if order.ReportJSON != "" {
		sendJSON(w, 200, reviewResponse{Status: "ready", Report: json.RawMessage(order.ReportJSON)})
		return
	}
	svc := a.aiAPI.ai
	if !svc.HasAssistant() && order.Status == "succeeded" {
		if input.Action == "generate" {
			sendError(w, 503, "ai_unavailable", "ИИ временно недоступен. Повторите позже.", "")
			return
		}
		sendJSON(w, 200, reviewResponse{Status: "succeeded", Sandbox: order.Sandbox})
		return
	}
	if !svc.HasAssistant() {
		disabled()
		return
	}
	response := reviewResponse{Status: order.Status, Sandbox: order.Sandbox, Provider: svc.AssistantHost()}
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
	if p == nil || p.reviewPriceID == "" || p.reviewPriceID == p.priceID {
		disabled()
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
	response.PriceID = p.reviewPriceID
	if response.Status == "pending" {
		response.PriceID = order.PriceID
	}
	response.PriceKopecks, response.Sandbox, err = p.reviewPrice(ctx, response.PriceID)
	if err != nil {
		billingUnavailable(w)
		return
	}
	if order.Amount > 0 && response.Status == "pending" && (response.PriceKopecks != order.Amount || order.Sandbox != response.Sandbox) {
		billingUnavailable(w)
		return
	}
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
	if input.PriceID != response.PriceID || input.Amount != response.PriceKopecks || input.Sandbox != response.Sandbox {
		sendError(w, 409, "billing_checkout_scope_changed", "Цена изменилась. Обновите предложение.", "")
		return
	}
	order, err = repo.BeginReviewOrder(ctx, input.EstimateID, response.PriceID, link.ID, link.Generation, response.PriceKopecks, response.Sandbox)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if order.LinkID != link.ID || order.Generation != link.Generation || order.PriceID != response.PriceID || order.Amount != response.PriceKopecks || order.Sandbox != response.Sandbox {
		sendError(w, 409, "billing_checkout_scope_changed", "Параметры оплаты изменились.", "")
		return
	}
	a.checkoutReview(w, r, order, response)
}

func (a *API) checkoutReview(w http.ResponseWriter, r *http.Request, order store.ReviewOrder, response reviewResponse) {
	var payment reviewPayment
	body := map[string]any{"price_id": order.PriceID, "link_id": order.LinkID, "link_generation": order.Generation}
	status, err := a.dadgPay.request(r.Context(), http.MethodPost, "/internal/v1/checkouts", order.Key, body, &payment)
	if err != nil || status != 200 || !payment.matches(store.ReviewSettlement{PaymentID: order.PaymentID, PriceID: order.PriceID, Amount: order.Amount}) || payment.Refunded > 0 {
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
	claim, err := scope.maintenance.ClaimReview(ctx, order.Key)
	if err != nil {
		handleError(w, r, err)
		return
	}
	if claim == 0 {
		sendError(w, http.StatusConflict, "review_processing", "Отчёт уже готовится. Проверьте статус позже.", "")
		return
	}
	defer func() {
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		if err := scope.maintenance.ReleaseReview(cleanup, order.Key, claim); err != nil {
			slog.Warn("review claim release failed")
		}
	}()
	text, ok := validateDocumentAIText(w, true, order.EstimateText, "estimateText", 8000)
	if !ok {
		return
	}
	input, err := ai.LoadEstimateAuditInput(ctx, scope.aiCar, text, domain.Today(), time.Now())
	if err != nil {
		handleError(w, r, err)
		return
	}
	result, _, err := a.aiAPI.ai.AuditPurchasedEstimate(ctx, aiScope(r), input)
	if err != nil {
		sendDocumentAIError(w, err, "estimateText")
		return
	}
	data, err := json.Marshal(result)
	if err != nil {
		internalError(w, r, err)
		return
	}
	saveCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
	defer cancel()
	if err := scope.maintenance.SaveReviewReport(saveCtx, order.Key, string(data), claim); err != nil {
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
