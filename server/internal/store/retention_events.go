package store

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"fmt"
	"log/slog"
	"strconv"
	"time"

	"checkin/server/internal/domain"
)

const (
	RetentionSessionActive             = "session_active"
	RetentionExpenseStarted            = "expense_started"
	RetentionExpenseDraftShown         = "expense_draft_shown"
	RetentionExpenseDismissed          = "expense_dismissed"
	RetentionExpenseCancelled          = "expense_cancelled"
	RetentionExpenseSaveFailed         = "expense_save_failed"
	RetentionMaintenanceViewed         = "maintenance_viewed"
	RetentionMaintenanceComplete       = "maintenance_completed"
	RetentionMonthlySummary            = "monthly_summary_viewed"
	RetentionMonthlyReconciled         = "monthly_reconciled"
	RetentionEstimateStarted           = "estimate_started"
	RetentionEstimateReviewed          = "estimate_reviewed"
	RetentionEstimateReportShown       = "estimate_report_shown"
	RetentionEstimateSaveConfirmed     = "estimate_save_confirmed"
	RetentionEstimateCheckoutStarted   = "estimate_checkout_started"
	RetentionEstimatePurchaseConfirmed = "estimate_purchase_confirmed"
	RetentionEstimatePaidReportShown   = "estimate_paid_report_shown"

	RetentionMissedFuel    = "missed_fuel"
	RetentionMaintenance   = "maintenance"
	RetentionMonthlyReport = "monthly_report"
)

type retentionFlowKey struct{}
type retentionNotificationKey struct{}

func WithRetentionFlow(ctx context.Context, flow string) context.Context {
	if flow == "" {
		return ctx
	}
	return context.WithValue(ctx, retentionFlowKey{}, retentionHash(flow))
}

func retentionHash(value string) string {
	return fmt.Sprintf("%x", sha256.Sum256([]byte(value)))
}

func retentionFlow(ctx context.Context) string {
	flow, _ := ctx.Value(retentionFlowKey{}).(string)
	return flow
}

func retentionTimestamp(now time.Time) string {
	return now.UTC().Format("2006-01-02T15:04:05.000000000Z")
}

// RecordRetentionInteraction records the first observation of an action per
// flow, or per user/car/surface/day when the action has no draft ID.
func (s *OpsRepo) RecordRetentionInteraction(ctx context.Context, userID domain.UserID, carID domain.CarID, event, flow, target string, now time.Time) {
	surface := analyticsSurface(ctx)
	at := retentionTimestamp(now)
	hash := ""
	if flow != "" {
		hash = retentionHash(flow)
	}
	bucket := hash
	if bucket == "" {
		bucket = at[:len(time.DateOnly)] + ":" + target
	}
	key := fmt.Sprintf("interaction:%d:%d:%s:%s:%s", userID, carID, surface, event, bucket)
	_, err := s.DB.ExecContext(ctx, `INSERT INTO retention_events
		(event_key, user_id, car_id, event, surface, occurred_at, flow_key, target)
		VALUES (?, ?, NULLIF(?, 0), ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''))
		ON CONFLICT(event_key) DO NOTHING`, key, userID, carID, event, surface, at, hash, target)
	if err != nil {
		slog.Warn("record retention interaction", "event", event, "error", err)
	}
}

func recordRetentionWrite(ctx context.Context, tx *sql.Tx, userID domain.UserID, carID domain.CarID, event string, id int64, target, at string) error {
	if parsed, err := time.Parse(time.RFC3339Nano, at); err == nil {
		at = retentionTimestamp(parsed)
	}
	notification, _ := ctx.Value(retentionNotificationKey{}).(string)
	key := fmt.Sprintf("write:%s:%d:%d", event, carID, id)
	_, err := tx.ExecContext(ctx, `INSERT INTO retention_events
		(event_key, user_id, car_id, event, surface, occurred_at, flow_key, target, notification_key)
		VALUES (?, ?, ?, ?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''))
		ON CONFLICT(event_key) DO NOTHING`, key, userID, carID, event, analyticsSurface(ctx), at, retentionFlow(ctx), target, notification)
	return err
}

func (s *carCore) recordRetentionWrite(ctx context.Context, tx *sql.Tx, event string, id int64, target, at string) error {
	if userID, ok := actorID(ctx); ok {
		return recordRetentionWrite(ctx, tx, userID, s.scope.CarID, event, id, target, at)
	}
	return nil
}

func notificationMessageKey(userID domain.UserID, carID domain.CarID, messageID int64) string {
	return retentionHash(fmt.Sprintf("telegram:%d:%d:%d", userID, carID, messageID))
}

// RecordRetentionNotificationSent is called after Telegram acknowledges the existing delivery.
func (s *OpsRepo) RecordRetentionNotificationSent(ctx context.Context, userID domain.UserID, carID domain.CarID, kind, ref, target string, messageID int64, now time.Time) {
	if messageID <= 0 {
		return
	}
	hash := retentionHash(ref)
	_, err := s.DB.ExecContext(ctx, `INSERT INTO retention_events
		(event_key, user_id, car_id, event, surface, occurred_at, target, notification_kind, notification_key, message_key)
		VALUES (?, ?, ?, 'notification_sent', 'telegram', ?, NULLIF(?, ''), ?, ?, ?)
		ON CONFLICT DO NOTHING`, "notification:sent:"+hash, userID, carID, retentionTimestamp(now), target, kind, hash, notificationMessageKey(userID, carID, messageID))
	if err != nil {
		slog.Warn("record retention notification sent", "kind", kind, "error", err)
	}
}

// RecordRetentionNotificationOpened verifies the recipient and car using the
// delivery recorded by the sender. An open counts once per surface.
func (s *OpsRepo) RecordRetentionNotificationOpened(ctx context.Context, userID domain.UserID, carID domain.CarID, ref string, messageID int64, now time.Time) context.Context {
	surface := analyticsSurface(ctx)
	var notification, message string
	if ref != "" {
		notification = retentionHash(ref)
	} else if messageID > 0 {
		message = notificationMessageKey(userID, carID, messageID)
	} else {
		return ctx
	}
	err := s.DB.QueryRowContext(ctx, `SELECT notification_key FROM retention_events
		WHERE event = 'notification_sent' AND user_id = ? AND car_id = ?
		  AND (notification_key = ? OR message_key = ?)`, userID, carID, notification, message).Scan(&notification)
	if err == sql.ErrNoRows {
		return ctx
	}
	if err == nil {
		_, err = s.DB.ExecContext(ctx, `INSERT INTO retention_events
			(event_key, user_id, car_id, event, surface, occurred_at, target, notification_kind, notification_key)
			SELECT ?, user_id, car_id, 'notification_opened', ?, ?, target, notification_kind, notification_key
			FROM retention_events WHERE event = 'notification_sent' AND notification_key = ?
			ON CONFLICT(event_key) DO NOTHING`, "notification:open:"+surface+":"+notification, surface, retentionTimestamp(now), notification)
	}
	if err != nil {
		slog.Warn("record retention notification open", "error", err)
		return ctx
	}
	return context.WithValue(ctx, retentionNotificationKey{}, notification)
}

func retentionRecordTarget(id int64) string {
	return strconv.FormatInt(id, 10)
}
