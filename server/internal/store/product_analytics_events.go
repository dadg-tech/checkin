package store

import (
	"context"
	"database/sql"
	"fmt"
	"time"

	"checkin/server/internal/domain"
)

type analyticsSourceKey struct{}

// WithAnalyticsSource sets a trusted server entry-point channel, never a client
// claim. web is the browser, miniapp is a signed Telegram Mini App session,
// telegram is the bot, and mcp is an MCP client. all is a report filter only.
func WithAnalyticsSource(ctx context.Context, source string) context.Context {
	if !ValidAnalyticsSource(source) || source == "all" {
		source = "unknown"
	}
	return context.WithValue(ctx, analyticsSourceKey{}, source)
}

func ValidAnalyticsSource(source string) bool {
	switch source {
	case "all", "web", "miniapp", "telegram", "mcp", "automation", "unknown":
		return true
	}
	return false
}

func analyticsSource(ctx context.Context) string {
	return analyticsSurface(ctx)
}

func analyticsSurface(ctx context.Context) string {
	if source, ok := ctx.Value(analyticsSourceKey{}).(string); ok {
		return source
	}
	return "unknown"
}

// RecordAnalyticsActivity records one observed activity per account/channel/UTC
// day. Useful events also imply activity, so recording a page read is optional.
func (s *Store) RecordAnalyticsActivity(ctx context.Context, userID domain.UserID, now time.Time) error {
	if userID <= 0 {
		return nil
	}
	source := analyticsSource(ctx)
	now = now.UTC()
	_, err := s.DB.ExecContext(ctx, `INSERT INTO product_analytics_events
		(event_key, user_id, kind, source, occurred_at) VALUES (?, ?, 'activity', ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		fmt.Sprintf("activity:%d:%s:%s", userID, source, now.Format(time.DateOnly)), userID, source, now.Format(time.RFC3339))
	return err
}

// recordUsefulAction runs in the business transaction: retries, rolled-back
// imports and derived odometer rows cannot inflate the action count.
func recordUsefulAction(ctx context.Context, tx *sql.Tx, carID domain.CarID, kind string, id int64, occurredAt string) error {
	// Legacy-schema rollback tests exercise store methods against older versions.
	var supported bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='product_analytics_events')`).Scan(&supported); err != nil {
		return err
	}
	if !supported {
		return nil
	}
	userID, ok := actorID(ctx)
	if !ok {
		// Internal jobs without a verified actor are not human activity.
		return nil
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO product_analytics_events
		(event_key, user_id, kind, source, occurred_at) VALUES (?, ?, 'useful', ?, ?)
		ON CONFLICT(event_key) DO NOTHING`, fmt.Sprintf("%s:%d:%d", kind, carID, id), userID, analyticsSource(ctx), occurredAt)
	if err != nil {
		return err
	}
	return recordRetentionWrite(ctx, tx, userID, carID, kind+"_saved", id, retentionRecordTarget(id), occurredAt)
}

func (s *Store) RecordOnboardingEvent(ctx context.Context, userID domain.UserID, input domain.OnboardingEventInput, now time.Time) error {
	if err := input.Validate(); err != nil {
		return err
	}
	if userID <= 0 {
		return nil
	}
	var supported bool
	if err := s.DB.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='onboarding_events')`).Scan(&supported); err != nil {
		return err
	}
	if !supported {
		return nil
	}
	eventKey := fmt.Sprintf("%d:%s:%s:%s", userID, input.Step, input.Outcome, input.Detail)
	_, err := s.DB.ExecContext(ctx, `INSERT INTO onboarding_events
		(event_key, user_id, step, outcome, detail, source, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		eventKey, userID, input.Step, input.Outcome, input.Detail, analyticsSource(ctx), now.UTC().Format(time.RFC3339))
	return err
}

func recordOnboardingEventTx(ctx context.Context, tx *sql.Tx, userID domain.UserID, step, outcome, detail, occurredAt string) error {
	if userID <= 0 {
		return nil
	}
	var supported bool
	if err := tx.QueryRowContext(ctx, `SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='onboarding_events')`).Scan(&supported); err != nil {
		return err
	}
	if !supported {
		return nil
	}
	eventKey := fmt.Sprintf("%d:%s:%s:%s", userID, step, outcome, detail)
	_, err := tx.ExecContext(ctx, `INSERT INTO onboarding_events
		(event_key, user_id, step, outcome, detail, source, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(event_key) DO NOTHING`,
		eventKey, userID, step, outcome, detail, analyticsSource(ctx), occurredAt)
	return err
}
