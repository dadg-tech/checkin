package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"net/url"
	"time"

	"checkin/server/internal/store"
)

type reviewPayment struct {
	ID       string `json:"id"`
	PriceID  string `json:"price_id"`
	Status   string `json:"status"`
	URL      string `json:"confirmation_url"`
	Currency string `json:"currency"`
	Amount   int64  `json:"amount"`
	Refunded int64  `json:"refunded_amount"`
}

func (payment reviewPayment) matches(order store.ReviewSettlement) bool {
	if payment.ID == "" || (order.PaymentID != "" && order.PaymentID != payment.ID) || payment.PriceID != order.PriceID ||
		payment.Currency != "RUB" || payment.Amount != order.Amount || payment.Amount <= 0 || payment.Refunded < 0 || payment.Refunded > payment.Amount {
		return false
	}
	switch payment.Status {
	case "succeeded":
		return true
	case "pending", "creating", "needs_reconciliation", "canceled":
		return payment.Refunded == 0
	}
	return false
}

func (p *DADGPay) RunReviewSettlement(ctx context.Context, db *store.Store) {
	ticker := time.NewTicker(time.Minute)
	defer ticker.Stop()
	for {
		p.reconcileReviews(ctx, db)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

func (p *DADGPay) reconcileReviews(ctx context.Context, db *store.Store) {
	now := time.Now().Unix()
	items, err := db.DueReviewPayments(ctx, now)
	if err != nil {
		slog.Warn("review settlement queue unavailable")
		return
	}
	for _, item := range items {
		if ctx.Err() != nil {
			return
		}
		claimed, err := db.ClaimSettlement(ctx, item.PaymentID, now)
		if err != nil {
			slog.Warn("review settlement claim failed")
			continue
		}
		if !claimed {
			continue
		}
		var payment reviewPayment
		status, err := p.request(ctx, http.MethodGet, "/internal/v1/orders/"+url.PathEscape(item.PaymentID), "", nil, &payment)
		if err != nil || status != http.StatusOK || !payment.matches(item) {
			slog.Warn("review payment verification unavailable")
			continue
		}
		if err := db.SettleReview(ctx, item, payment.Status, payment.Refunded, now); err != nil {
			slog.Warn("review settlement update failed")
		}
	}
}
