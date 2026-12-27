package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"checkin/server/internal/domain"
)

type ReviewOrder struct {
	Sandbox                                                           bool
	EstimateText, PriceID, LinkID, Key, PaymentID, Status, ReportJSON string
	Generation, Amount, Refunded                                      int64
}

func (s *MaintenanceRepo) reviewOwner(ctx context.Context) bool {
	actor, ok := actorID(ctx)
	return ok && actor == s.scope.UserID && (s.scope.ActorID == 0 || actor == s.scope.ActorID) && s.scope.Role != string(domain.RoleEditor)
}

func (s *MaintenanceRepo) ReviewOrder(ctx context.Context, estimateID int64) (ReviewOrder, error) {
	if !s.reviewOwner(ctx) {
		return ReviewOrder{}, ErrNotFound
	}
	var order ReviewOrder
	err := s.DB.QueryRowContext(ctx, `
        SELECT e.text, COALESCE(o.price_id,''), COALESCE(o.link_id,''), COALESCE(o.generation,0),
            COALESCE(o.order_key,''), COALESCE(o.payment_id,''), COALESCE(o.status,''), COALESCE(o.report_json,''),COALESCE(o.amount_kopecks,0),COALESCE(o.refunded_kopecks,0), COALESCE(o.sandbox,1)=1
        FROM agreed_estimates e JOIN cars c ON c.id=e.car_id
        LEFT JOIN review_orders o ON o.car_id=e.car_id AND o.estimate_id=e.id AND o.user_id=c.user_id
        WHERE e.car_id=? AND e.id=? AND c.user_id=? ORDER BY o.id DESC LIMIT 1`,
		s.scope.CarID, estimateID, s.scope.UserID).Scan(&order.EstimateText, &order.PriceID, &order.LinkID,
		&order.Generation, &order.Key, &order.PaymentID, &order.Status, &order.ReportJSON, &order.Amount, &order.Refunded, &order.Sandbox)
	if errors.Is(err, sql.ErrNoRows) {
		return ReviewOrder{}, ErrNotFound
	}
	return order, err
}

func (s *MaintenanceRepo) BeginReviewOrder(ctx context.Context, estimateID int64, priceID, linkID string, generation, amount int64, sandbox bool) (ReviewOrder, error) {
	if !s.reviewOwner(ctx) {
		return ReviewOrder{}, ErrNotFound
	}
	sandboxValue := 0
	if sandbox {
		sandboxValue = 1
	}
	_, err := s.DB.ExecContext(ctx, `
        INSERT INTO review_orders (car_id, estimate_id, user_id, order_key, price_id, link_id, generation, status, created_at, amount_kopecks,sandbox)
        SELECT e.car_id, e.id, c.user_id, ?, ?, ?, ?, 'creating', ?, ?, ?
        FROM agreed_estimates e JOIN cars c ON c.id=e.car_id
        WHERE e.car_id=? AND e.id=? AND c.user_id=? AND c.archived_at IS NULL
        ON CONFLICT (car_id, estimate_id, user_id) WHERE status <> 'canceled' DO NOTHING`,
		newRecordUUID(), priceID, linkID, generation, domain.Timestamp(), amount, sandboxValue, s.scope.CarID, estimateID, s.scope.UserID)
	if err != nil {
		return ReviewOrder{}, err
	}
	order, err := s.ReviewOrder(ctx, estimateID)
	if err == nil && order.Key == "" {
		return ReviewOrder{}, ErrNotFound
	}
	return order, err
}

func (s *MaintenanceRepo) SaveReviewPayment(ctx context.Context, key, paymentID, status string) error {
	if !s.reviewOwner(ctx) || strings.TrimSpace(paymentID) == "" {
		return ErrNotFound
	}
	res, err := s.DB.ExecContext(ctx, `
        UPDATE review_orders SET payment_id=?, status=CASE
            WHEN status IN ('succeeded','canceled') THEN status
            WHEN status <> 'creating' AND ?='creating' THEN status
            ELSE ? END
        WHERE car_id=? AND user_id=? AND order_key=? AND (payment_id IS NULL OR payment_id=?)`,
		paymentID, status, status, s.scope.CarID, s.scope.UserID, key, paymentID)
	return reviewOrderUpdated(res, err)
}

func (s *MaintenanceRepo) SaveReviewReport(ctx context.Context, key, reportJSON string, claim int64) error {
	if !s.reviewOwner(ctx) || !strings.HasPrefix(strings.TrimSpace(reportJSON), "{") || !json.Valid([]byte(reportJSON)) {
		return ErrNotFound
	}
	res, err := s.DB.ExecContext(ctx, `
        UPDATE review_orders SET report_json=COALESCE(report_json, ?)
        WHERE car_id=? AND user_id=? AND order_key=? AND status='succeeded' AND claim_until=? AND (amount_kopecks=0 OR refunded_kopecks<amount_kopecks)`,
		reportJSON, s.scope.CarID, s.scope.UserID, key, claim)
	return reviewOrderUpdated(res, err)
}

func reviewOrderUpdated(res sql.Result, err error) error {
	if err != nil {
		return err
	}
	n, err := res.RowsAffected()
	if err == nil && n == 0 {
		return ErrNotFound
	}
	return err
}

// ClaimReview leases a paid order across API processes. A crashed process cannot
// strand a purchase. The lease exceeds the assistant's 25-second timeout.
func (s *MaintenanceRepo) ClaimReview(ctx context.Context, key string) (int64, error) {
	if !s.reviewOwner(ctx) {
		return 0, ErrNotFound
	}
	now := time.Now()
	claim := now.Add(2 * time.Minute).UnixNano()
	res, err := s.DB.ExecContext(ctx, `UPDATE review_orders SET claim_until=?
 WHERE order_key=? AND car_id=? AND user_id=? AND status='succeeded'
 AND report_json IS NULL AND claim_until<=? AND (amount_kopecks=0 OR refunded_kopecks<amount_kopecks)`, claim, key, s.scope.CarID, s.scope.UserID, now.UnixNano())
	if err != nil {
		return 0, err
	}
	n, err := res.RowsAffected()
	if err != nil || n == 0 {
		return 0, err
	}
	return claim, nil
}

func (s *MaintenanceRepo) ReleaseReview(ctx context.Context, key string, claim int64) error {
	if !s.reviewOwner(ctx) {
		return ErrNotFound
	}
	_, err := s.DB.ExecContext(ctx, `UPDATE review_orders SET claim_until=0 WHERE order_key=? AND car_id=? AND user_id=? AND claim_until=?`, key, s.scope.CarID, s.scope.UserID, claim)
	return err
}

type ReviewSettlement struct {
	PaymentID, PriceID string
	Amount             int64
}

func (s *AccountRepo) DueReviewPayments(ctx context.Context, now int64) ([]ReviewSettlement, error) {
	return queryItems(ctx, s.DB, func(row scanner) (ReviewSettlement, error) {
		var item ReviewSettlement
		err := row.Scan(&item.PaymentID, &item.PriceID, &item.Amount)
		return item, err
	}, `SELECT payment_id,price_id,amount_kopecks FROM review_orders
 WHERE payment_id IS NOT NULL AND status<>'canceled' AND reconcile_after<=?
 AND amount_kopecks>refunded_kopecks ORDER BY reconcile_after,id LIMIT 50`, now)
}

// Schedule before fetching so a missing upstream order cannot starve later ones.
func (s *AccountRepo) ClaimSettlement(ctx context.Context, id string, now int64) (bool, error) {
	res, err := s.DB.ExecContext(ctx, `UPDATE review_orders SET reconcile_after=? WHERE payment_id=? AND reconcile_after<=?`, now+120, id, now)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n == 1, err
}

func (s *AccountRepo) SettleReview(ctx context.Context, item ReviewSettlement, status string, refunded, now int64) error {
	next := now + 120
	if status == "succeeded" {
		next = now + 86400
	}
	res, err := s.DB.ExecContext(ctx, `UPDATE review_orders SET
 status=CASE WHEN status IN ('succeeded','canceled') THEN status ELSE ? END,
 refunded_kopecks=CASE WHEN refunded_kopecks<? THEN ? ELSE refunded_kopecks END,
 reconcile_after=? WHERE payment_id=? AND price_id=? AND amount_kopecks=?`,
		status, refunded, refunded, next, item.PaymentID, item.PriceID, item.Amount)
	return reviewOrderUpdated(res, err)
}
