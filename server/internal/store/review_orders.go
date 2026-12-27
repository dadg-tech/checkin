package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"checkin/server/internal/domain"
)

type ReviewOrder struct {
	EstimateText, PriceID, LinkID, Key, PaymentID, Status, ReportJSON string
	Generation                                                        int64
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
            COALESCE(o.order_key,''), COALESCE(o.payment_id,''), COALESCE(o.status,''), COALESCE(o.report_json,'')
        FROM agreed_estimates e JOIN cars c ON c.id=e.car_id
        LEFT JOIN review_orders o ON o.car_id=e.car_id AND o.estimate_id=e.id AND o.user_id=c.user_id
        WHERE e.car_id=? AND e.id=? AND c.user_id=? ORDER BY o.id DESC LIMIT 1`,
		s.scope.CarID, estimateID, s.scope.UserID).Scan(&order.EstimateText, &order.PriceID, &order.LinkID,
		&order.Generation, &order.Key, &order.PaymentID, &order.Status, &order.ReportJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return ReviewOrder{}, ErrNotFound
	}
	return order, err
}

func (s *MaintenanceRepo) BeginReviewOrder(ctx context.Context, estimateID int64, priceID, linkID string, generation int64) (ReviewOrder, error) {
	if !s.reviewOwner(ctx) {
		return ReviewOrder{}, ErrNotFound
	}
	_, err := s.DB.ExecContext(ctx, `
        INSERT INTO review_orders (car_id, estimate_id, user_id, order_key, price_id, link_id, generation, status, created_at)
        SELECT e.car_id, e.id, c.user_id, ?, ?, ?, ?, 'creating', ?
        FROM agreed_estimates e JOIN cars c ON c.id=e.car_id
        WHERE e.car_id=? AND e.id=? AND c.user_id=? AND c.archived_at IS NULL
        ON CONFLICT (car_id, estimate_id, user_id) WHERE status <> 'canceled' DO NOTHING`,
		newRecordUUID(), priceID, linkID, generation, domain.Timestamp(), s.scope.CarID, estimateID, s.scope.UserID)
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

func (s *MaintenanceRepo) SaveReviewReport(ctx context.Context, key, reportJSON string) error {
	if !s.reviewOwner(ctx) || !strings.HasPrefix(strings.TrimSpace(reportJSON), "{") || !json.Valid([]byte(reportJSON)) {
		return ErrNotFound
	}
	res, err := s.DB.ExecContext(ctx, `
        UPDATE review_orders SET report_json=COALESCE(report_json, ?)
        WHERE car_id=? AND user_id=? AND order_key=? AND status='succeeded'`,
		reportJSON, s.scope.CarID, s.scope.UserID, key)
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
